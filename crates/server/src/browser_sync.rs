//! Keeps the sign-ins of the bots on one browser profile in step (see `browser_profiles`). Each bot has a browser of its
//! own; what they share is the profile's jar of cookies, kept on the server. A browser is brought into step before and
//! after each of the bot's steps, and when the person hands its computer back: what changed in it since it was last
//! seen goes into the jar (a cookie set, changed or gone), then what the jar holds that the browser does not goes into
//! the browser. So a sign-in on one bot's computer reaches the others at their next step, a sign-out does too, and a
//! browser that was away cannot put old cookies back over newer ones.
//!
//! Only cookies are shared: a site that keeps its sign-in in the page's own storage keeps it per bot. The jar is a
//! secret of the person's: it is written only to the server's data folder, readable by the server alone, and never
//! logged nor sent to an app.

use crate::App;
use crate::browser::Session;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::Mutex;

/// One profile's cookies, by [`key`], as [`normal`] writes them.
type Cookies = BTreeMap<String, Value>;

#[derive(Default)]
struct Jar {
    loaded: bool,
    cookies: Cookies,
    /// What each bot's browser held when it was last brought into step, by bot, with the session it was seen in. A
    /// browser not seen in its session yet (started again, or since the server started) only adds what the jar does
    /// not hold: what it lacks may be what it lost, not what was signed out of.
    seen: HashMap<String, (u64, Cookies)>,
}

/// The jars of the profiles in use, loaded when first needed.
#[derive(Default)]
pub struct Jars {
    jars: Mutex<HashMap<String, Arc<Mutex<Jar>>>>,
}

impl Jars {
    async fn jar(&self, name: &str) -> Arc<Mutex<Jar>> {
        self.jars.lock().await.entry(name.to_owned()).or_default().clone()
    }
}

/// Where jar `name` is kept; none for a name that is no jar's.
fn file(app: &App, name: &str) -> Option<PathBuf> {
    let fits = !name.is_empty() && name.len() <= 80 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    fits.then(|| app.config.data_dir.join("cookie-jars").join(format!("{name}.json")))
}

fn load(app: &App, name: &str) -> Cookies {
    file(app, name).and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(app: &App, name: &str, cookies: &Cookies) -> anyhow::Result<()> {
    let Some(path) = file(app, name) else { return Ok(()) };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    {
        use std::io::Write;
        let mut open = std::fs::OpenOptions::new();
        open.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            open.mode(0o600);
        }
        let mut f = open.open(&tmp)?;
        f.write_all(&serde_json::to_vec(cookies)?)?;
    }
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

/// Forgets jar `name`: a profile deleted.
pub async fn forget(app: &App, name: &str) {
    app.jars.jars.lock().await.remove(name);
    if let Some(path) = file(app, name) {
        let _ = std::fs::remove_file(path);
    }
}

/// What tells two cookies apart: a browser keeps one per name, domain, path and partition.
fn key(c: &Value) -> String {
    let partition = c.get("partitionKey").map(Value::to_string).unwrap_or_default();
    format!("{}\u{1}{}\u{1}{}\u{1}{partition}", c.get("name").and_then(Value::as_str).unwrap_or(""), c.get("domain").and_then(Value::as_str).unwrap_or(""), c.get("path").and_then(Value::as_str).unwrap_or(""))
}

/// A cookie as the browser gives it, cut to what makes it the same cookie in another browser; none for one that has
/// run out (or is not one). The expiry is kept to the second, which is what browsers round it to.
fn normal(c: &Value, now: f64) -> Option<(String, Value)> {
    let name = c.get("name")?.as_str()?;
    let domain = c.get("domain")?.as_str()?;
    let path = c.get("path")?.as_str()?;
    let mut out = Map::new();
    out.insert("name".into(), json!(name));
    out.insert("value".into(), json!(c.get("value")?.as_str()?));
    out.insert("domain".into(), json!(domain));
    out.insert("path".into(), json!(path));
    let expires = c.get("expires").and_then(Value::as_f64).filter(|e| *e > 0.0 && c.get("session") != Some(&Value::Bool(true)));
    if let Some(e) = expires {
        if e <= now {
            return None;
        }
        out.insert("expires".into(), json!(e.floor() as i64));
    }
    out.insert("httpOnly".into(), json!(c.get("httpOnly").and_then(Value::as_bool).unwrap_or(false)));
    out.insert("secure".into(), json!(c.get("secure").and_then(Value::as_bool).unwrap_or(false)));
    if let Some(same) = c.get("sameSite").and_then(Value::as_str) {
        out.insert("sameSite".into(), json!(same));
    }
    if let Some(partition) = c.get("partitionKey").filter(|p| !p.is_null()) {
        out.insert("partitionKey".into(), partition.clone());
    }
    let c = Value::Object(out);
    Some((key(&c), c))
}

/// How a cookie is given to a browser: one for a whole domain names it (`.example.com`), one for its host alone
/// (`example.com`, as `__Host-` cookies are) is given by its address, or the browser would make it a domain's.
fn param(c: &Value) -> Value {
    let mut p = c.clone();
    let domain = c.get("domain").and_then(Value::as_str).unwrap_or("").to_owned();
    if let Some(o) = p.as_object_mut()
        && !domain.starts_with('.')
    {
        o.remove("domain");
        let scheme = if c.get("secure").and_then(Value::as_bool) == Some(true) { "https" } else { "http" };
        o.insert("url".into(), json!(format!("{scheme}://{domain}{}", c.get("path").and_then(Value::as_str).unwrap_or("/"))));
    }
    p
}

/// What the browser holds now, as [`normal`] writes it.
async fn held(s: &mut Session, now: f64) -> anyhow::Result<Cookies> {
    let got = s.call("Storage.getCookies", json!({})).await?;
    Ok(got.get("cookies").and_then(Value::as_array).map(|all| all.iter().filter_map(|c| normal(c, now)).collect()).unwrap_or_default())
}

/// What a browser that held `before` when last seen and `now` holds now changes in a jar holding `jar`: the cookies set
/// or changed, and the ones gone. A browser not seen before only adds what the jar does not hold.
fn changes(jar: &Cookies, before: Option<&Cookies>, now: &Cookies) -> (Vec<(String, Value)>, Vec<String>) {
    match before {
        Some(before) => {
            let set = now.iter().filter(|(k, v)| before.get(*k) != Some(*v)).map(|(k, v)| (k.clone(), v.clone())).collect();
            let gone = before.keys().filter(|k| !now.contains_key(*k)).cloned().collect();
            (set, gone)
        }
        None => (now.iter().filter(|(k, _)| !jar.contains_key(*k)).map(|(k, v)| (k.clone(), v.clone())).collect(), vec![]),
    }
}

/// Brings the browser of `bot` into step with its profile's other bots; nothing for a bot on a profile of its own.
pub async fn sync(app: &App, bot: &str, s: &mut Session) -> anyhow::Result<()> {
    let Some(name) = crate::browser_profiles::place_of(app, bot).await.jar else { return Ok(()) };
    let jar = app.jars.jar(&name).await;
    let mut jar = jar.lock().await;
    if !jar.loaded {
        jar.cookies = load(app, &name);
        jar.loaded = true;
    }
    let now = crate::now_ms() as f64 / 1000.0;
    let held = held(s, now).await?;
    let before = jar.seen.get(bot).filter(|(id, _)| *id == s.id).map(|(_, c)| c);
    let (set, gone) = changes(&jar.cookies, before, &held);
    let mut changed = !set.is_empty() || !gone.is_empty();
    for (k, v) in set {
        jar.cookies.insert(k, v);
    }
    for k in gone {
        jar.cookies.remove(&k);
    }
    let before = jar.cookies.len();
    jar.cookies.retain(|_, c| c.get("expires").and_then(Value::as_f64).is_none_or(|e| e > now));
    changed |= jar.cookies.len() != before;

    // The browser takes what the jar holds that it does not, and lets go of what the jar no longer holds.
    let give: Vec<Value> = jar.cookies.iter().filter(|(k, v)| held.get(*k) != Some(*v)).map(|(_, v)| param(v)).collect();
    if !give.is_empty() && s.call("Storage.setCookies", json!({ "cookies": give })).await.is_err() {
        // One the browser refuses would leave out the rest; given one by one, only it is left out.
        for c in give {
            let _ = s.call("Storage.setCookies", json!({ "cookies": [c] })).await;
        }
    }
    for c in held.iter().filter(|(k, _)| !jar.cookies.contains_key(*k)).map(|(_, c)| c) {
        let mut which = json!({ "name": c.get("name"), "domain": c.get("domain"), "path": c.get("path") });
        if let (Some(o), Some(partition)) = (which.as_object_mut(), c.get("partitionKey")) {
            o.insert("partitionKey".into(), partition.clone());
        }
        let _ = s.call("Network.deleteCookies", which).await;
    }
    let after = jar.cookies.clone();
    jar.seen.insert(bot.to_owned(), (s.id, after));
    if changed {
        save(app, &name, &jar.cookies)?;
    }
    Ok(())
}

/// Brings a computer's browser into step once the person hands the computer back, so what they signed in to by hand
/// reaches the bot's other profile mates without waiting for its next step.
pub fn spawn_hand_back(app: Arc<App>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut changes = app.computers.changes();
        let mut stopping = app.stopping.subscribe();
        let mut held: std::collections::HashSet<String> = Default::default();
        loop {
            tokio::select! {
                changed = changes.changed() => if changed.is_err() { return },
                _ = stopping.wait_for(|s| *s) => return,
            }
            let now: std::collections::HashSet<String> = app.computers.controlled().into_iter().collect();
            let back: Vec<String> = held.difference(&now).cloned().collect();
            held = now;
            for bot in back {
                let app = app.clone();
                tokio::spawn(async move { after_hand_back(&app, &bot).await });
            }
        }
    })
}

async fn after_hand_back(app: &App, bot: &str) {
    if crate::browser_profiles::place_of(app, bot).await.jar.is_none()
        || !app.computers.is_running(bot)
        || !crate::computer::browser_link::on_desktop(app, bot).await
        || !crate::computer::browser_link::running(app, bot).await
    {
        return;
    }
    // A session brings the browser into step as it is made and once more as it is left.
    if let Err(e) = crate::browser::with_page(app, bot, async |_| Ok(())).await {
        tracing::warn!(bot, "the browser's sign-ins could not be brought into step after the person's turn: {e:#}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(name: &str, value: &str) -> (String, Value) {
        normal(&json!({ "name": name, "value": value, "domain": ".example.com", "path": "/", "expires": -1, "session": true }), 0.0).unwrap()
    }

    fn jar(of: &[(String, Value)]) -> Cookies {
        of.iter().cloned().collect()
    }

    #[test]
    fn a_browser_seen_before_gives_what_it_set_changed_or_dropped_and_nothing_more() {
        let (a, b, b2, c) = (cookie("a", "1"), cookie("b", "1"), cookie("b", "2"), cookie("c", "1"));
        let shared = jar(&[a.clone(), b.clone(), c.clone()]);
        // It signed in to b anew and signed out of c; a it holds as the jar does, and d, another bot's, it never had.
        let before = jar(&[a.clone(), b.clone(), c.clone()]);
        let now = jar(&[a.clone(), b2.clone()]);
        let (set, gone) = changes(&shared, Some(&before), &now);
        assert_eq!(set, vec![b2]);
        assert_eq!(gone, vec![c.0]);
    }

    #[test]
    fn a_browser_not_seen_before_only_adds_what_the_jar_lacks() {
        let (a_old, a_new, z) = (cookie("a", "old"), cookie("a", "new"), cookie("z", "1"));
        let shared = jar(&[a_new]);
        let (set, gone) = changes(&shared, None, &jar(&[a_old, z.clone()]));
        assert_eq!(set, vec![z]);
        assert!(gone.is_empty());
    }

    #[test]
    fn a_cookie_is_the_same_in_another_browser_whatever_it_carries_besides() {
        let raw = json!({ "name": "sid", "value": "v", "domain": "example.com", "path": "/", "expires": 2000000000.75, "size": 4,
            "httpOnly": true, "secure": true, "session": false, "priority": "Medium", "sourceScheme": "Secure", "sourcePort": 443 });
        let (k, c) = normal(&raw, 0.0).unwrap();
        let again = json!({ "name": "sid", "value": "v", "domain": "example.com", "path": "/", "expires": 2000000000.25, "size": 4,
            "httpOnly": true, "secure": true, "session": false, "priority": "Low", "sourceScheme": "NonSecure", "sourcePort": -1 });
        assert_eq!(normal(&again, 0.0), Some((k, c.clone())));
        // A host's own cookie goes back by its address, so it stays the host's.
        assert_eq!(param(&c).get("url"), Some(&json!("https://example.com/")));
        assert!(param(&c).get("domain").is_none());
        // One run out is not taken.
        assert!(normal(&raw, 2_000_000_001.0).is_none());
    }
}
