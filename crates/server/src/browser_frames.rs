//! Frames inside a page: parts of it that are documents of their own, often of another site, such as a payment
//! provider's card fields, an embedded sign-in box or a form a site puts in. The page reader reads each frame a person
//! can see after the page's own document and numbers its elements on from the page's; a step on one of them runs in
//! its frame, and a press lands at its place in the tab's window. The browser runs a frame of another site apart from
//! the page; once asked (`Target.setAutoAttach`) it opens a session for each such frame over the tab's connection,
//! which is how the server reaches into it.
//!
//! A frame is read only where its element in the document around it is in sight, so a hidden frame cannot slip the
//! bot words the person never sees. A frame that asks whether a person is there is left out: passing it is the
//! browser's own work (`browser_check`) or the person's, never the bot's.

use crate::browser::Session;
use serde_json::{Value, json};
use std::time::Duration;

/// Frames read with a page at most, how deep inside frames, and elements numbered in each.
const FRAMES_MAX: usize = 12;
const DEPTH_MAX: usize = 3;
pub(crate) const ELEMENTS_MAX: usize = 80;

/// A frame of the page, as the server reaches it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Frame {
    /// The DevTools session of the frame the browser runs apart; none when it runs with the tab.
    pub session: Option<String>,
    pub id: String,
    /// Where its document is, as the browser said when the page was read.
    pub url: String,
    /// Where its top left corner is in the tab's window, so what is inside is pressed at its place there.
    pub offset: (f64, f64),
}

/// The session of a frame the browser runs apart, and whether the frames inside it are asked for too.
#[derive(Clone, Debug)]
pub(crate) struct Child {
    pub session: String,
    pub watched: bool,
}

/// Asks the browser for a session for each frame of another site in `session`'s document (none: the tab's), without
/// holding the frame back until it is answered.
pub(crate) async fn watch(s: &mut Session, session: Option<&str>) {
    let ask = json!({ "autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true, "filter": [{ "type": "iframe" }] });
    if let Err(e) = s.call_in(session, "Target.setAutoAttach", ask).await {
        tracing::debug!("the browser keeps the page's frames to itself: {e:#}");
    }
}

/// Keeps the sessions of frames as they come and go. True when the event is not the tab's own: a frame's loads,
/// navigations and requests say nothing of the tab's document.
pub(crate) fn note(s: &mut Session, event: &Value) -> bool {
    let session = |e: &Value| e.pointer("/params/sessionId").and_then(Value::as_str).map(str::to_owned);
    match event["method"].as_str() {
        Some("Target.attachedToTarget") => {
            if event.pointer("/params/targetInfo/type").and_then(Value::as_str) == Some("iframe")
                && let Some(id) = session(event)
                && !s.children.iter().any(|c| c.session == id)
            {
                s.children.push(Child { session: id, watched: false });
            }
            true
        }
        Some("Target.detachedFromTarget") => {
            if let Some(id) = session(event) {
                s.children.retain(|c| c.session != id);
                s.objects.retain(|_, f| f.session.as_deref() != Some(id.as_str()));
            }
            true
        }
        _ => event.get("sessionId").is_some(),
    }
}

/// Where element `n` of the last read is in the tab's window, against where its own document has it.
pub(crate) fn offset(s: &Session, n: u64) -> (f64, f64) {
    s.placed.get(&n).map(|f| f.offset).unwrap_or((0.0, 0.0))
}

/// The frames whose elements the last read numbered, each once.
pub(crate) fn read(s: &Session) -> Vec<Frame> {
    let mut out: Vec<Frame> = vec![];
    for f in s.placed.values() {
        if !out.iter().any(|o| o.session == f.session && o.id == f.id) {
            out.push(f.clone());
        }
    }
    out
}

/// Where `frame`'s document is now, as the browser says, not as its script does; empty when it is gone.
pub(crate) async fn url_now(s: &mut Session, frame: &Frame) -> String {
    let Ok(tree) = s.call_in(frame.session.as_deref(), "Page.getFrameTree", json!({})).await else { return String::new() };
    let mut all = vec![];
    walk(tree.get("frameTree").unwrap_or(&Value::Null), &frame.session, &mut all);
    all.into_iter().find(|f| f.id == frame.id).map(|f| f.url).unwrap_or_default()
}

/// A frame as the browser lists it.
struct Listed {
    session: Option<String>,
    id: String,
    parent: Option<String>,
    url: String,
}

fn walk(tree: &Value, session: &Option<String>, out: &mut Vec<Listed>) {
    let frame = &tree["frame"];
    if let Some(id) = frame["id"].as_str() {
        let listed = Listed {
            session: session.clone(),
            id: id.to_owned(),
            parent: frame["parentId"].as_str().map(str::to_owned),
            url: frame["url"].as_str().unwrap_or_default().to_owned(),
        };
        // The frame a session runs apart is listed by the tab as well when the browser runs it there after all; the
        // session that runs it is where it is reached.
        match out.iter_mut().find(|f| f.id == listed.id) {
            Some(known) if known.session.is_none() => *known = listed,
            Some(_) => {}
            None => out.push(listed),
        }
    }
    for child in tree["childFrames"].as_array().into_iter().flatten() {
        walk(child, session, out);
    }
}

/// The frames of the page a person can see, each after the frame around it, outermost first.
pub(crate) async fn shown(s: &mut Session) -> Vec<Frame> {
    // A frame of another site found since is asked for the frames inside it, and they are given a moment to come.
    let new: Vec<String> = s.children.iter().filter(|c| !c.watched).map(|c| c.session.clone()).collect();
    for id in &new {
        watch(s, Some(id)).await;
        if let Some(c) = s.children.iter_mut().find(|c| &c.session == id) {
            c.watched = true;
        }
    }
    if !new.is_empty() {
        let _ = s.pump(Duration::from_millis(50)).await;
    }
    let sessions: Vec<Option<String>> = std::iter::once(None).chain(s.children.iter().map(|c| Some(c.session.clone()))).collect();
    let mut all = vec![];
    let mut top = None;
    for session in sessions {
        let Ok(tree) = s.call_in(session.as_deref(), "Page.getFrameTree", json!({})).await else { continue };
        if session.is_none() {
            top = tree.pointer("/frameTree/frame/id").and_then(Value::as_str).map(str::to_owned);
        }
        walk(tree.get("frameTree").unwrap_or(&Value::Null), &session, &mut all);
    }
    let Some(top) = top else { return vec![] };
    let mut out: Vec<Frame> = vec![];
    let mut around: Vec<(String, Option<String>, (f64, f64))> = vec![(top, None, (0.0, 0.0))];
    for _ in 0..DEPTH_MAX {
        let mut inner = vec![];
        for (parent, parent_session, at) in &around {
            let children: Vec<(Option<String>, String, String)> =
                all.iter().filter(|f| f.parent.as_deref() == Some(parent.as_str())).map(|f| (f.session.clone(), f.id.clone(), f.url.clone())).collect();
            for (session, id, url) in children {
                if out.len() >= FRAMES_MAX {
                    return out;
                }
                if !readable(&url) {
                    continue;
                }
                let Some((x, y)) = in_sight(s, parent_session.as_deref(), parent, &id).await else { continue };
                let frame = Frame { session, id, url, offset: (at.0 + x, at.1 + y) };
                inner.push((frame.id.clone(), frame.session.clone(), frame.offset));
                out.push(frame);
            }
        }
        around = inner;
    }
    out
}

/// Where the inside of frame `id`'s element begins in the document around it (`parent`, run in `session`); none
/// when a person cannot see it: hidden, see-through, or with no room.
async fn in_sight(s: &mut Session, session: Option<&str>, parent: &str, id: &str) -> Option<(f64, f64)> {
    let owner = s.call_in(session, "DOM.getFrameOwner", json!({ "frameId": id })).await.ok()?;
    let node = owner.get("backendNodeId")?.as_i64()?;
    let made = s.call_in(session, "Page.createIsolatedWorld", json!({ "frameId": parent, "worldName": "orb" })).await.ok()?;
    let world = made.get("executionContextId")?.as_i64()?;
    let resolved = s.call_in(session, "DOM.resolveNode", json!({ "backendNodeId": node, "executionContextId": world })).await.ok()?;
    let object = resolved.pointer("/object/objectId")?.as_str()?.to_owned();
    let r = s.call_in(session, "Runtime.callFunctionOn", json!({ "objectId": object, "returnByValue": true, "functionDeclaration": IN_SIGHT })).await;
    let _ = s.call_in(session, "Runtime.releaseObject", json!({ "objectId": object })).await;
    let v = r.ok()?.pointer("/result/value").cloned()?;
    Some((v.get(0)?.as_f64()?, v.get(1)?.as_f64()?))
}

/// A frame's element in sight gives where its inside begins (past its border and padding); one hidden gives null.
const IN_SIGHT: &str = "function () {
    const r = this.getBoundingClientRect();
    if (!this.isConnected || r.width < 2 || r.height < 2) return null;
    for (let e = this; e && e.nodeType === 1; e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null) {
        if (e.hidden || e.inert || e.getAttribute('aria-hidden') === 'true') return null;
        const s = getComputedStyle(e);
        if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || s.opacity === '0' || s.contentVisibility === 'hidden') return null;
    }
    const s = getComputedStyle(this);
    return [r.left + this.clientLeft + (parseFloat(s.paddingLeft) || 0), r.top + this.clientTop + (parseFloat(s.paddingTop) || 0)];
}";

/// Whether a frame at `url` is read: a web page or a document the page wrote itself, and not a check whether a
/// person is there.
fn readable(url: &str) -> bool {
    if url == "about:srcdoc" || url == "about:blank" {
        return true;
    }
    let Ok(u) = url::Url::parse(url) else { return false };
    if !matches!(u.scheme(), "http" | "https") {
        return false;
    }
    let host = u.host_str().unwrap_or_default().to_ascii_lowercase();
    let check = ["challenges.cloudflare.com", "hcaptcha.com", "recaptcha.net", "captcha-delivery.com", "arkoselabs.com", "funcaptcha.com"];
    let checks = check.iter().any(|c| host == *c || host.ends_with(&format!(".{c}")));
    !(checks || u.path().contains("/recaptcha/") || u.path().contains("_Incapsula_Resource"))
}

/// The site a frame is told by: its host, or the page itself for a document the page wrote.
pub(crate) fn site(url: &str) -> String {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_else(|| "the page itself".to_owned())
}

/// Reads each frame a person can see into `read`, the page's own read: its elements numbered on from the page's and
/// marked with the frame's site, and its words after the page's under the site's name.
pub(crate) async fn read_into(s: &mut Session, read: &mut Value) {
    s.placed.clear();
    for frame in shown(s).await {
        let script = crate::browser::reader(s.next_n, ELEMENTS_MAX);
        let Ok(raw) = s.eval_in(Some(&frame), &script).await else { continue };
        let Ok(got) = serde_json::from_str::<Value>(&raw) else { continue };
        if let Some(next) = got.get("next").and_then(Value::as_u64) {
            s.next_n = s.next_n.max(next);
        }
        let site = site(&frame.url);
        let mut elements = got.get("elements").and_then(Value::as_array).cloned().unwrap_or_default();
        for e in &mut elements {
            if let Some(n) = e.get("n").and_then(Value::as_u64) {
                s.placed.insert(n, frame.clone());
            }
            if let Some(o) = e.as_object_mut() {
                o.insert("frame".to_owned(), json!(site));
            }
        }
        if let Some(list) = read.get_mut("elements").and_then(Value::as_array_mut) {
            list.extend(elements);
        }
        let words = got.get("text").and_then(Value::as_str).unwrap_or_default().trim();
        if !words.is_empty() {
            let before = read.get("text").and_then(Value::as_str).unwrap_or_default().to_owned();
            read["text"] = json!(format!("{before}\n\n[In a frame of {site}]\n{words}"));
        }
    }
}

/// Runs `expression` in the tab's own document and in each frame a person can see; what each gave, the tab's first.
pub(crate) async fn eval_everywhere(s: &mut Session, expression: &str) -> anyhow::Result<Vec<String>> {
    let mut out = vec![s.eval(expression).await?];
    for frame in shown(s).await {
        if let Ok(v) = s.eval_in(Some(&frame), expression).await {
            out.push(v);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_that_asks_whether_a_person_is_there_is_not_read() {
        assert!(readable("https://js.stripe.com/v3/elements-inner-card.html"));
        assert!(readable("about:srcdoc"));
        assert!(!readable("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2"));
        assert!(!readable("https://www.google.com/recaptcha/api2/anchor?k=x"));
        assert!(!readable("https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html"));
        assert!(!readable("chrome-extension://abc/page.html"));
        assert!(!readable("javascript:alert(1)"));
    }

    #[test]
    fn a_frame_the_session_runs_apart_is_reached_there_though_the_tab_lists_it_too() {
        let tab = json!({ "frame": { "id": "top", "url": "https://shop.test/" }, "childFrames": [{ "frame": { "id": "pay", "parentId": "top", "url": "https://pay.test/" } }] });
        let apart = json!({ "frame": { "id": "pay", "parentId": "top", "url": "https://pay.test/" } });
        let mut all = vec![];
        walk(&tab, &None, &mut all);
        walk(&apart, &Some("s1".to_owned()), &mut all);
        let pay: Vec<&Listed> = all.iter().filter(|f| f.id == "pay").collect();
        assert_eq!(pay.len(), 1);
        assert_eq!(pay[0].session.as_deref(), Some("s1"));
        assert_eq!(pay[0].parent.as_deref(), Some("top"));
    }
}
