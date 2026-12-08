//! The security keys of the owner's own machine, for the sites in a bot's computer's browser. Nothing can be plugged
//! into the computer, so when a site there asks for a security key (WebAuthn), the browser's extension hands the request
//! to `orb-key-host`, which reaches the server through `orb-pipe key`; the server passes it to the owner's app over the
//! keys WebSocket, and the app asks the owner, runs it on the key and sends the answer back the same way.
//!
//! The server keeps the pipe open only while an app of the owner is connected, so a request with nobody to answer it
//! is refused at once in the computer. It checks that the origin the browser gave and the relying party belong
//! together before the app ever shows them, and passes nothing the app did not ask for.

use super::pipe::{Part, Pipe};
use super::screen::own_computer;
use super::container_name;
use crate::access::Caller;
use crate::api::{Failure, bad};
use crate::App;
use axum::extract::ws::{Message as WsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use i18n::Key;
use protocol::computer::{KeyAnswer, KeyAsk, KeyCeremony, KeyRequest};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

type AppState = Arc<App>;

/// How often a line goes to `orb-key-host` when nothing else does: it takes a connection silent for thirty seconds for
/// dead.
const HEARTBEAT: Duration = Duration::from_secs(10);
/// The most requests waiting for the owner at once; more are refused, so a page cannot pile them up.
const OPEN_MAX: usize = 4;
/// The longest line taken from either side: WebAuthn options and credentials are a few kilobytes.
const LINE_MAX: usize = 64 * 1024;
/// The errors a page may be given, as WebAuthn names them; any other becomes `NotAllowedError`.
const ERRORS: &[&str] =
    &["NotAllowedError", "InvalidStateError", "SecurityError", "NotSupportedError", "AbortError", "ConstraintError", "UnknownError"];

/// Which link of each bot's computer is the one asked. A link opened again (the app's machine woke from sleep, its
/// network came back) takes over at once: the older one ends, so its `orb-pipe key` goes and `orb-key-host`, which
/// was still connected to it, connects to the new one. Left alone, the older link would hold the host until the
/// server noticed its connection was dead, minutes later, and the requests meanwhile would go nowhere.
pub struct Links {
    latest: StdMutex<HashMap<String, u64>>,
    changed: tokio::sync::watch::Sender<u64>,
}

impl Default for Links {
    fn default() -> Self {
        Links { latest: StdMutex::default(), changed: tokio::sync::watch::Sender::new(0) }
    }
}

impl Links {
    /// Makes a new link the bot's one; its number.
    fn claim(&self, bot: &str) -> u64 {
        let mut number = 0;
        self.changed.send_modify(|n| {
            *n += 1;
            number = *n;
        });
        self.latest.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(bot.to_owned(), number);
        number
    }

    fn is_latest(&self, bot: &str, number: u64) -> bool {
        self.latest.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(bot) == Some(&number)
    }

    fn release(&self, bot: &str, number: u64) {
        let mut latest = self.latest.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if latest.get(bot) == Some(&number) {
            latest.remove(bot);
        }
    }
}

/// `GET /api/bots/{bot}/computer/keys`: the owner's app answers the computer's security-key requests, as a WebSocket.
pub async fn keys(
    State(app): State<AppState>,
    axum::Extension(caller): axum::Extension<Caller>,
    Path(bot): Path<String>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, Failure> {
    own_computer(&app, &caller, &bot).await?;
    if !app.computers.is_running(&bot) {
        return Err(bad(Key::ComputerAsleep));
    }
    if app.computers.with_desk(&bot, |d| d.desktop == Some(false)) {
        return Err(bad(Key::ComputerNoScreen));
    }
    let bin = app.computers.bin()?;
    let pipe = Pipe::open(&bin, &container_name(&bot)?, Part::Key)?;
    Ok(upgrade
        .on_upgrade(move |socket| async move {
            let number = app.computers.key_links.claim(&bot);
            if let Err(e) = relay(&app, &caller, &bot, number, socket, pipe).await {
                tracing::debug!(bot, "a computer's security-key link closed: {e:#}");
            }
            app.computers.key_links.release(&bot, number);
        })
        .into_response())
}

/// What `orb-key-host` sends: a request of the extension, or word that the page stopped waiting for one.
#[derive(serde::Deserialize)]
struct FromBox {
    id: i64,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    options: Option<String>,
    #[serde(default)]
    cancel: bool,
}

/// Carries requests and answers until either end closes, the computer stops, the server stops, a newer link of the
/// bot takes over, or the caller may no longer stay. Requests still open then are refused by `orb-key-host` itself,
/// which sees its connection end.
async fn relay(app: &App, caller: &Caller, bot: &str, number: u64, mut socket: WebSocket, pipe: Pipe) -> anyhow::Result<()> {
    let (read, mut write) = tokio::io::split(pipe);
    let mut lines = BufReader::new(read);
    let mut line = Vec::new();
    let mut open: HashSet<i64> = HashSet::new();
    let mut stopping = app.stopping.subscribe();
    let mut access = app.access_changed.subscribe();
    let mut changed = app.computers.changed.subscribe();
    let mut links = app.computers.key_links.changed.subscribe();
    let lease = caller.expires_at.map(|at| Duration::from_millis((at - crate::now_ms()).max(0) as u64));
    let lease_end = tokio::time::sleep(lease.unwrap_or(Duration::from_secs(86_400 * 365)));
    tokio::pin!(lease_end);
    let mut heartbeat = tokio::time::interval(HEARTBEAT);
    let mut ping = tokio::time::interval(Duration::from_secs(25));
    ping.tick().await;
    loop {
        tokio::select! {
            _ = async { stopping.wait_for(|s| *s).await.map(|_| ()) } => break,
            () = &mut lease_end, if lease.is_some() => break,
            Ok(()) = access.changed() => {
                if !crate::access::still_valid(app, caller).await? {
                    break;
                }
            }
            Ok(()) = changed.changed() => {
                if !app.computers.is_running(bot) {
                    break;
                }
            }
            Ok(()) = links.changed() => {
                if !app.computers.key_links.is_latest(bot, number) {
                    break;
                }
            }
            read = next_line(&mut lines, &mut line) => {
                if read? == 0 {
                    break;
                }
                if line.len() > LINE_MAX {
                    anyhow::bail!("a line from the computer was too long");
                }
                let taken = std::mem::take(&mut line);
                let Ok(message) = serde_json::from_slice::<FromBox>(&taken) else { continue };
                if message.cancel {
                    if open.remove(&message.id) {
                        send(&mut socket, &KeyAsk::Cancel { id: message.id }).await?;
                    }
                    continue;
                }
                let request = if open.len() >= OPEN_MAX {
                    Err("Too many security-key requests are waiting.".to_owned())
                } else {
                    check(message.id, message.kind.as_deref(), message.options.as_deref())
                };
                match request {
                    Ok(request) => {
                        open.insert(request.id);
                        send(&mut socket, &KeyAsk::Request(request)).await?;
                    }
                    Err(why) => {
                        let refused = json!({"id": message.id, "error": {"name": "SecurityError", "message": why}});
                        to_box(&mut write, &refused).await?;
                    }
                }
            }
            incoming = socket.recv() => match incoming {
                Some(Ok(WsMessage::Text(text))) => {
                    if text.len() > LINE_MAX {
                        continue;
                    }
                    let Ok(answer) = serde_json::from_str::<KeyAnswer>(&text) else { continue };
                    if !open.remove(&answer.id) {
                        continue;
                    }
                    to_box(&mut write, &for_box(answer)).await?;
                }
                Some(Ok(WsMessage::Close(_))) | None => break,
                Some(Err(e)) => return Err(e.into()),
                Some(Ok(_)) => {}
            },
            _ = heartbeat.tick() => to_box(&mut write, &json!({})).await?,
            _ = ping.tick() => socket.send(WsMessage::Ping(Vec::new().into())).await?,
        }
    }
    let _ = socket.send(WsMessage::Close(None)).await;
    Ok(())
}

/// Reads on to the end of the next line, taking at most a little past `LINE_MAX`; partly read bytes stay in `line` when
/// another branch of the loop wins, and the next call goes on from them.
async fn next_line(lines: &mut BufReader<tokio::io::ReadHalf<Pipe>>, line: &mut Vec<u8>) -> std::io::Result<usize> {
    AsyncReadExt::take(lines, LINE_MAX as u64 + 1).read_until(b'\n', line).await
}

async fn send(socket: &mut WebSocket, ask: &KeyAsk) -> anyhow::Result<()> {
    socket.send(WsMessage::Text(serde_json::to_string(ask)?.into())).await?;
    Ok(())
}

async fn to_box(write: &mut (impl AsyncWriteExt + Unpin), message: &Value) -> anyhow::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    write.write_all(&line).await?;
    write.flush().await?;
    Ok(())
}

/// The app's answer as `orb-key-host` passes it to the extension: the credential, or an error WebAuthn knows.
fn for_box(answer: KeyAnswer) -> Value {
    match (answer.response, answer.error) {
        (Some(response), _) if serde_json::from_str::<Value>(&response).is_ok_and(|v| v.is_object()) => {
            json!({"id": answer.id, "response": response})
        }
        (_, error) => {
            let (name, message) = error.map(|e| (e.name, e.message)).unwrap_or_default();
            let name = if ERRORS.contains(&name.as_str()) { name } else { "NotAllowedError".to_owned() };
            let message: String = message.chars().take(300).collect();
            json!({"id": answer.id, "error": {"name": name, "message": message}})
        }
    }
}

/// A request of the extension as the app is shown it, once its origin (filled in by the browser) and relying party are
/// found to belong together: the relying party is the origin's host or a domain above it that is not a public suffix
/// (`evil.co.uk` may not claim `co.uk`, which every `.co.uk` site shares), and the origin is https (or http on
/// `localhost`, as browsers allow).
fn check(id: i64, kind: Option<&str>, options: Option<&str>) -> Result<KeyRequest, String> {
    let kind = match kind {
        Some("create") => KeyCeremony::Create,
        Some("get") => KeyCeremony::Get,
        _ => return Err("Unknown security-key request.".into()),
    };
    let options = options.ok_or("The request has no options.")?;
    let v: Value = serde_json::from_str(options).map_err(|_| "The request's options are not JSON.")?;
    let origin = v
        .pointer("/extensions/remoteDesktopClientOverride/origin")
        .and_then(Value::as_str)
        .ok_or("The browser gave no origin.")?;
    let url = url::Url::parse(origin).map_err(|_| "The origin is not an address.")?;
    let host = url.host_str().ok_or("The origin has no host.")?.to_ascii_lowercase();
    let secure = url.scheme() == "https" || (url.scheme() == "http" && (host == "localhost" || host.ends_with(".localhost")));
    if !secure || url.path() != "/" || url.query().is_some() || !url.username().is_empty() {
        return Err("Security keys are used only by https pages.".into());
    }
    let rp = match kind {
        KeyCeremony::Create => v.pointer("/rp/id"),
        KeyCeremony::Get => v.get("rpId"),
    };
    let rp_id = rp.and_then(Value::as_str).map(str::to_ascii_lowercase).unwrap_or_else(|| host.clone());
    let shared = psl::suffix(rp_id.as_bytes()).is_some_and(|s| s.is_known() && s.as_bytes() == rp_id.as_bytes());
    let belongs = rp_id == host || (host.ends_with(&format!(".{rp_id}")) && rp_id.contains('.') && !shared);
    if !belongs {
        return Err(format!("{rp_id} is not the site's own domain."));
    }
    Ok(KeyRequest { id, kind, origin: url.origin().ascii_serialization(), rp_id, options: options.to_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create(origin: &str, rp: &str) -> String {
        json!({"rp": {"id": rp, "name": "x"}, "challenge": "AA",
               "extensions": {"remoteDesktopClientOverride": {"origin": origin, "sameOriginWithAncestors": true}}})
        .to_string()
    }

    #[test]
    fn a_site_may_name_itself_or_a_domain_above_it() {
        let ok = check(1, Some("create"), Some(&create("https://login.example.com", "example.com"))).unwrap();
        assert_eq!((ok.origin.as_str(), ok.rp_id.as_str()), ("https://login.example.com", "example.com"));
        assert!(check(1, Some("create"), Some(&create("https://example.com", "example.com"))).is_ok());
        assert!(check(1, Some("create"), Some(&create("http://localhost:8080", "localhost"))).is_ok());
    }

    #[test]
    fn a_site_may_not_name_another_or_a_bare_suffix() {
        assert!(check(1, Some("create"), Some(&create("https://evil.com", "example.com"))).is_err());
        assert!(check(1, Some("create"), Some(&create("https://notexample.com", "example.com"))).is_err());
        assert!(check(1, Some("create"), Some(&create("https://example.com", "com"))).is_err());
        assert!(check(1, Some("create"), Some(&create("https://evil.co.uk", "co.uk"))).is_err());
        assert!(check(1, Some("create"), Some(&create("https://evil.github.io", "github.io"))).is_err());
        assert!(check(1, Some("create"), Some(&create("https://login.example.co.uk", "example.co.uk"))).is_ok());
        assert!(check(1, Some("create"), Some(&create("http://example.com", "example.com"))).is_err());
    }

    #[test]
    fn a_request_without_the_browsers_origin_is_refused() {
        let bare = json!({"rpId": "example.com", "challenge": "AA"}).to_string();
        assert!(check(1, Some("get"), Some(&bare)).is_err());
        assert!(check(1, Some("sign"), Some(&create("https://example.com", "example.com"))).is_err());
    }

    #[test]
    fn a_get_without_rp_id_takes_the_origins_host() {
        let get = json!({"challenge": "AA",
                         "extensions": {"remoteDesktopClientOverride": {"origin": "https://example.com"}}})
        .to_string();
        assert_eq!(check(7, Some("get"), Some(&get)).unwrap().rp_id, "example.com");
    }

    #[test]
    fn only_known_errors_and_whole_credentials_reach_the_page() {
        let odd = for_box(KeyAnswer { id: 1, response: None, error: Some(protocol::computer::KeyError { name: "Boom".into(), message: "m".into() }) });
        assert_eq!(odd["error"]["name"], "NotAllowedError");
        let junk = for_box(KeyAnswer { id: 1, response: Some("not json".into()), error: None });
        assert_eq!(junk["error"]["name"], "NotAllowedError");
        let good = for_box(KeyAnswer { id: 1, response: Some("{\"id\":\"x\"}".into()), error: None });
        assert_eq!(good["response"], "{\"id\":\"x\"}");
    }
}
