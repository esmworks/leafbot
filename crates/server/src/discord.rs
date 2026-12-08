//! Discord through the Gateway: the bot token identifies a WebSocket session that sends the bot's events; a heartbeat
//! keeps it alive, and a dropped one is resumed from the last event seen. Direct messages arrive as `MESSAGE_CREATE`
//! (the privileged MESSAGE CONTENT intent gives their words) and go out through the REST API.

use crate::App;
use crate::chatapp::{Account, CallError, Dm, Kind, Link, handle, load, nap, plain, set_error};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

/// DIRECT_MESSAGES (1 << 12) and MESSAGE_CONTENT (1 << 15).
const INTENTS: u64 = (1 << 12) | (1 << 15);
/// Discord closes a session whose heartbeats stop; this long without any frame at all is a dead socket.
const IDLE: Duration = Duration::from_secs(120);

/// One REST call; the token goes in the header, and no error keeps an address.
async fn rest(http: &reqwest::Client, base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, CallError> {
    let mut request = http
        .request(method, format!("{base}{path}"))
        .header("Authorization", format!("Bot {token}"))
        .header("User-Agent", "DiscordBot (https://openrustbot.app, 0.1)")
        .timeout(Duration::from_secs(20));
    request = match body {
        Some(b) => request.json(&b),
        None => request.header("Content-Length", "0"),
    };
    let response = request.send().await.map_err(plain)?;
    let status = response.status().as_u16();
    let text = response.text().await.map_err(plain)?;
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        return Ok(v);
    }
    let why = v.get("message").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("HTTP {status}"));
    Err(match status {
        401 => CallError::Gone(why),
        429 => CallError::Wait(v.get("retry_after").and_then(Value::as_f64).unwrap_or(5.0).ceil().clamp(1.0, 60.0) as u64),
        _ => CallError::Other(why),
    })
}

/// Checks the token and names the bot it belongs to.
pub(crate) async fn probe(app: &App, token: &str) -> Result<Account, CallError> {
    let me = rest(&app.http, &app.chatapps.base(Kind::Discord), token, reqwest::Method::GET, "/users/@me", None).await?;
    let id = me.get("id").and_then(Value::as_str).ok_or_else(|| CallError::Other("Discord named no bot".into()))?;
    Ok(Account { id: id.to_owned(), name: me.get("username").and_then(Value::as_str).unwrap_or(id).to_owned() })
}

pub(crate) async fn say(app: &App, token: &str, channel: &str, text: &str) -> Result<(), CallError> {
    // No mention in the bot's words calls anyone.
    let body = json!({ "content": text, "allowed_mentions": { "parse": [] } });
    rest(&app.http, &app.chatapps.base(Kind::Discord), token, reqwest::Method::POST, &format!("/channels/{channel}/messages"), Some(body)).await.map(|_| ())
}

/// The "typing" sign, which lasts ten seconds.
pub(crate) async fn typing(http: &reqwest::Client, base: &str, token: &str, channel: &str) -> Result<(), CallError> {
    rest(http, base, token, reqwest::Method::POST, &format!("/channels/{channel}/typing"), None).await.map(|_| ())
}

/// What a dropped session needs to be resumed.
#[derive(Default)]
struct Resume {
    session: Option<String>,
    url: Option<String>,
    seq: Option<i64>,
}

/// A socket that stayed open this long counts as healthy.
const HEALTHY: std::time::Duration = std::time::Duration::from_secs(60);
/// The longest wait, in seconds, between sockets that keep closing soon after they open.
const SHORT_LIVED_MAX: u64 = 300;

pub(crate) async fn run(app: Arc<App>, bot: String) {
    let mut stopping = app.stopping.subscribe();
    let mut backoff = 1;
    let mut resume = Resume::default();
    loop {
        if *stopping.borrow() {
            return;
        }
        let link = match load(&app, &bot, Kind::Discord).await {
            Ok(Some(link)) => link,
            // Disconnected, or the bot deleted.
            Ok(None) => return,
            Err(e) => {
                tracing::warn!(bot, "cannot read the Discord link: {e:#}");
                set_error(&app, &bot, Kind::Discord, Some(&format!("{e:#}"))).await;
                return;
            }
        };
        let began = std::time::Instant::now();
        let wait = match session(&app, &link, &mut resume, &mut stopping).await {
            // A socket that held for a while was healthy; one that closed soon after opening keeps being refused for
            // a reason that will not pass in a second (another instance on the same app, sending too fast), so the
            // waits grow instead of opening a socket every second.
            Ok(()) if began.elapsed() >= HEALTHY => {
                backoff = 1;
                1
            }
            Ok(()) => {
                let wait = backoff;
                backoff = (backoff * 2).min(SHORT_LIVED_MAX);
                wait
            }
            Err(CallError::Gone(why)) => {
                tracing::warn!(bot, "Discord refused the bot: {why}");
                set_error(&app, &bot, Kind::Discord, Some(&format!("Discord refused the bot: {why}"))).await;
                return;
            }
            Err(CallError::Wait(s)) => s,
            Err(CallError::Other(why)) => {
                tracing::debug!(bot, "cannot reach Discord: {why}");
                // A session that cannot be resumed starts again.
                resume = Resume::default();
                backoff = (backoff * 2).min(60);
                backoff
            }
        };
        if nap(&mut stopping, wait).await {
            return;
        }
    }
}

async fn frame<S>(ws: &mut S, stopping: &mut tokio::sync::watch::Receiver<bool>) -> Option<Result<Value, ()>>
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        let got = tokio::select! {
            got = tokio::time::timeout(IDLE, ws.next()) => got,
            _ = crate::stopped(stopping) => return None,
        };
        match got {
            Ok(Some(Ok(Message::Text(t)))) => return Some(serde_json::from_str(&t).map_err(|_| ())),
            Ok(Some(Ok(Message::Close(c)))) => return Some(Ok(json!({ "op": -1, "code": c.map(|c| u16::from(c.code)) }))),
            Ok(Some(Ok(_))) => continue,
            _ => return None,
        }
    }
}

/// One session, until Discord closes it or the server stops; what it needs to be resumed stays in `resume`.
async fn session(app: &Arc<App>, link: &Link, resume: &mut Resume, stopping: &mut tokio::sync::watch::Receiver<bool>) -> Result<(), CallError> {
    let base = app.chatapps.base(Kind::Discord);
    let url = match &resume.url {
        Some(url) => url.clone(),
        None => {
            let g = rest(&app.http, &base, &link.token, reqwest::Method::GET, "/gateway/bot", None).await?;
            g.get("url").and_then(Value::as_str).ok_or_else(|| CallError::Other("Discord gave no gateway address".into()))?.to_owned()
        }
    };
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("{}/?v=10&encoding=json", url.trim_end_matches('/'))).await.map_err(|e| CallError::Other(e.to_string()))?;
    let Some(Ok(hello)) = frame(&mut ws, stopping).await else { return Ok(()) };
    if hello.get("op").and_then(Value::as_i64) != Some(10) {
        return Err(CallError::Other("Discord did not say hello".into()));
    }
    let every = Duration::from_millis(hello.pointer("/d/heartbeat_interval").and_then(Value::as_u64).unwrap_or(41_250).max(100));
    let first = every.mul_f64(rand::random::<f64>());
    let send = |v: Value| Message::text(v.to_string());
    let hand = match (&resume.session, resume.seq) {
        (Some(session), Some(seq)) => json!({ "op": 6, "d": { "token": link.token, "session_id": session, "seq": seq } }),
        _ => json!({ "op": 2, "d": {
            "token": link.token,
            "intents": INTENTS,
            "properties": { "os": std::env::consts::OS, "browser": "openrustbot", "device": "openrustbot" },
        } }),
    };
    if ws.send(send(hand)).await.is_err() {
        return Ok(());
    }
    let mut beat = tokio::time::interval_at(tokio::time::Instant::now() + first, every);
    let mut acked = true;
    let mut had_error = link.error.is_some();
    loop {
        let v = tokio::select! {
            _ = beat.tick() => {
                // No answer to the last heartbeat: the connection is a zombie; resume on a new one.
                if !acked || ws.send(send(json!({ "op": 1, "d": resume.seq }))).await.is_err() {
                    return Ok(());
                }
                acked = false;
                continue;
            }
            got = frame(&mut ws, stopping) => match got {
                Some(Ok(v)) => v,
                Some(Err(())) => continue,
                None => return Ok(()),
            },
        };
        if let Some(s) = v.get("s").and_then(Value::as_i64) {
            resume.seq = Some(s);
        }
        match v.get("op").and_then(Value::as_i64) {
            Some(0) => match v.get("t").and_then(Value::as_str) {
                Some("READY") => {
                    resume.session = v.pointer("/d/session_id").and_then(Value::as_str).map(str::to_owned);
                    resume.url = v.pointer("/d/resume_gateway_url").and_then(Value::as_str).map(str::to_owned);
                    if had_error {
                        had_error = false;
                        set_error(app, &link.bot, Kind::Discord, None).await;
                    }
                }
                Some("MESSAGE_CREATE") => {
                    if let Some(dm) = direct_message(v.get("d").unwrap_or(&Value::Null))
                        && let Err(e) = handle(app, &link.bot, Kind::Discord, &dm).await
                    {
                        tracing::warn!(bot = link.bot, "cannot take a Discord message: {e:#}");
                    }
                }
                _ => {}
            },
            Some(1) => {
                if ws.send(send(json!({ "op": 1, "d": resume.seq }))).await.is_err() {
                    return Ok(());
                }
            }
            Some(7) => return Ok(()),
            Some(9) => {
                if v.get("d").and_then(Value::as_bool) != Some(true) {
                    *resume = Resume::default();
                }
                // Discord asks for a pause of one to five seconds before the next identify.
                return Err(CallError::Wait(1 + (rand::random::<u8>() % 5) as u64));
            }
            Some(11) => acked = true,
            Some(-1) => return closed(resume, v.get("code").and_then(Value::as_u64)),
            _ => {}
        }
    }
}

/// What a close code means: the ones that say the bot or its setup is wrong stop the listener.
fn closed(resume: &mut Resume, code: Option<u64>) -> Result<(), CallError> {
    match code {
        Some(4004) => Err(CallError::Gone("the token is wrong or was reset".into())),
        Some(4014) => Err(CallError::Gone("turn on MESSAGE CONTENT INTENT on the bot's page in the Developer Portal".into())),
        Some(c @ (4010 | 4011 | 4012 | 4013)) => Err(CallError::Gone(format!("Discord closed the connection with code {c}"))),
        Some(4007 | 4009) => {
            *resume = Resume::default();
            Ok(())
        }
        _ => Ok(()),
    }
}

/// A person's direct message to the bot; nothing for a bot's messages, those of a server, and system messages.
fn direct_message(d: &Value) -> Option<Dm> {
    if !d.get("guild_id").is_none_or(Value::is_null) || d.pointer("/author/bot").and_then(Value::as_bool) == Some(true) || !matches!(d.get("type").and_then(Value::as_i64).unwrap_or(0), 0 | 19) {
        return None;
    }
    let author = d.get("author").unwrap_or(&Value::Null);
    Some(Dm {
        user: author.get("id").and_then(Value::as_str)?.to_owned(),
        user_name: author.get("global_name").and_then(Value::as_str).or_else(|| author.get("username").and_then(Value::as_str)).map(str::to_owned),
        channel: d.get("channel_id").and_then(Value::as_str)?.to_owned(),
        id: d.get("id").and_then(Value::as_str)?.to_owned(),
        text: d.get("content").and_then(Value::as_str).unwrap_or_default().to_owned(),
        has_media: d.get("attachments").and_then(Value::as_array).is_some_and(|a| !a.is_empty()),
        service_url: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_persons_direct_words_are_read() {
        let dm = json!({ "id": "9", "channel_id": "5", "content": "hi", "author": { "id": "7", "username": "ada" }, "attachments": [] });
        assert_eq!(direct_message(&dm).unwrap().user_name.as_deref(), Some("ada"));
        assert!(direct_message(&json!({ "id": "9", "channel_id": "5", "guild_id": "1", "content": "hi", "author": { "id": "7" } })).is_none());
        assert!(direct_message(&json!({ "id": "9", "channel_id": "5", "content": "hi", "author": { "id": "7", "bot": true } })).is_none());
        assert!(direct_message(&json!({ "id": "9", "channel_id": "5", "type": 7, "content": "", "author": { "id": "7" } })).is_none());
    }

    #[test]
    fn a_close_code_tells_whether_to_go_on() {
        let mut resume = Resume { session: Some("s".into()), url: None, seq: Some(3) };
        assert!(closed(&mut resume, Some(4004)).is_err());
        assert!(closed(&mut resume, Some(4014)).is_err());
        assert!(closed(&mut resume, Some(1000)).is_ok() && resume.session.is_some());
        assert!(closed(&mut resume, Some(4009)).is_ok() && resume.session.is_none());
    }
}
