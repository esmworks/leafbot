//! Slack through Socket Mode: the app-level token (`xapp-`) asks `apps.connections.open` for a WebSocket, Slack sends
//! the app's events over it, and each one is acknowledged by its `envelope_id`. The bot token (`xoxb-`) writes
//! messages. Slack closes the socket now and then (`disconnect`); the listener opens a new one.

use crate::App;
use crate::chatapp::{Account, CallError, Dm, Kind, Link, handle, load, nap, plain, set_error};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

/// Slack pings about every 30 seconds; a socket silent for much longer is gone.
const IDLE: Duration = Duration::from_secs(150);

/// One Web API method; the token goes in the header, and no error keeps an address.
async fn call(app: &App, method: &str, token: &str, form: &[(&str, &str)]) -> Result<Value, CallError> {
    let response = app
        .http
        .post(format!("{}/{method}", app.chatapps.base(Kind::Slack)))
        .bearer_auth(token)
        .timeout(Duration::from_secs(20))
        .form(form)
        .send()
        .await
        .map_err(plain)?;
    if response.status().as_u16() == 429 {
        let after = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).unwrap_or(5);
        return Err(CallError::Wait(after.clamp(1, 60)));
    }
    let v: Value = response.json().await.map_err(plain)?;
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(v);
    }
    let why = v.get("error").and_then(Value::as_str).unwrap_or("Slack gave no reason").to_owned();
    Err(match why.as_str() {
        "invalid_auth" | "not_authed" | "account_inactive" | "token_revoked" | "token_expired" | "invalid_token" => CallError::Gone(why),
        "ratelimited" => CallError::Wait(5),
        _ => CallError::Other(why),
    })
}

/// Checks both tokens and names the bot user they belong to.
pub(crate) async fn probe(app: &App, token: &str, app_token: &str) -> Result<Account, CallError> {
    let who = call(app, "auth.test", token, &[]).await?;
    call(app, "apps.connections.open", app_token, &[]).await.map_err(|e| match e {
        CallError::Gone(why) => CallError::Gone(format!("the app-level token: {why}")),
        other => other,
    })?;
    let user = who.get("user_id").and_then(Value::as_str).ok_or_else(|| CallError::Other("Slack named no bot user".into()))?;
    let team = who.get("team_id").and_then(Value::as_str).unwrap_or_default();
    let user_name = who.get("user").and_then(Value::as_str).unwrap_or(user);
    let name = match who.get("team").and_then(Value::as_str) {
        Some(t) => format!("{user_name} ({t})"),
        None => user_name.to_owned(),
    };
    Ok(Account { id: format!("{team}/{user}"), name })
}

/// Slack reads `&`, `<` and `>` in a text as markup (`<!channel>` calls everyone); they are sent as their entities.
fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn unescaped(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

pub(crate) async fn say(app: &App, token: &str, channel: &str, text: &str) -> Result<(), CallError> {
    call(app, "chat.postMessage", token, &[("channel", channel), ("text", &escaped(text)), ("unfurl_links", "false"), ("unfurl_media", "false")]).await.map(|_| ())
}

/// A person's name, when the app may read it (`users:read`); their id otherwise.
pub(crate) async fn user_name(app: &App, token: &str, user: &str) -> String {
    let named = match call(app, "users.info", token, &[("user", user)]).await {
        Ok(v) => ["display_name", "real_name"].iter().filter_map(|k| v.pointer("/user/profile")?.get(*k)?.as_str()).find(|s| !s.is_empty()).map(str::to_owned),
        Err(_) => None,
    };
    named.unwrap_or_else(|| user.to_owned())
}

/// A socket that stayed open this long counts as healthy.
const HEALTHY: std::time::Duration = std::time::Duration::from_secs(60);
/// The longest wait, in seconds, between sockets that keep closing soon after they open.
const SHORT_LIVED_MAX: u64 = 300;

pub(crate) async fn run(app: Arc<App>, bot: String) {
    let mut stopping = app.stopping.subscribe();
    let mut backoff = 1;
    loop {
        if *stopping.borrow() {
            return;
        }
        let link = match load(&app, &bot, Kind::Slack).await {
            Ok(Some(link)) => link,
            // Disconnected, or the bot deleted.
            Ok(None) => return,
            Err(e) => {
                tracing::warn!(bot, "cannot read the Slack link: {e:#}");
                set_error(&app, &bot, Kind::Slack, Some(&format!("{e:#}"))).await;
                return;
            }
        };
        let began = std::time::Instant::now();
        let wait = match session(&app, &link, &mut stopping).await {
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
                tracing::warn!(bot, "Slack refused the app's token: {why}");
                set_error(&app, &bot, Kind::Slack, Some(&format!("Slack refused the token: {why}"))).await;
                return;
            }
            Err(CallError::Wait(s)) => s,
            Err(CallError::Other(why)) => {
                tracing::debug!(bot, "cannot reach Slack: {why}");
                backoff = (backoff * 2).min(60);
                backoff
            }
        };
        if nap(&mut stopping, wait).await {
            return;
        }
    }
}

/// One socket, until Slack closes it or the server stops.
async fn session(app: &Arc<App>, link: &Link, stopping: &mut tokio::sync::watch::Receiver<bool>) -> Result<(), CallError> {
    let opened = call(app, "apps.connections.open", link.app_token.as_deref().unwrap_or_default(), &[]).await?;
    let url = opened.get("url").and_then(Value::as_str).ok_or_else(|| CallError::Other("Slack gave no socket address".into()))?;
    let (mut ws, _) = tokio_tungstenite::connect_async(url).await.map_err(|e| CallError::Other(e.to_string()))?;
    let mut had_error = link.error.is_some();
    loop {
        let frame = tokio::select! {
            frame = tokio::time::timeout(IDLE, ws.next()) => frame,
            _ = crate::stopped(stopping) => return Ok(()),
        };
        let Ok(Some(Ok(frame))) = frame else { return Ok(()) };
        let text = match frame {
            Message::Text(t) => t,
            Message::Close(_) => return Ok(()),
            _ => continue,
        };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        match v.get("type").and_then(Value::as_str) {
            Some("hello") => {
                if had_error {
                    had_error = false;
                    set_error(app, &link.bot, Kind::Slack, None).await;
                }
            }
            Some("disconnect") => return Ok(()),
            kind => {
                if kind == Some("events_api")
                    && let Some(dm) = direct_message(v.pointer("/payload/event").unwrap_or(&Value::Null))
                    && let Err(e) = handle(app, &link.bot, Kind::Slack, &dm).await
                {
                    tracing::warn!(bot = link.bot, "cannot take a Slack message: {e:#}");
                }
                // Acknowledged once taken: an event cut short by a stop is sent again, and its nonce keeps it from
                // starting a second turn.
                if let Some(id) = v.get("envelope_id").and_then(Value::as_str) {
                    let ack = serde_json::json!({ "envelope_id": id }).to_string();
                    if ws.send(Message::text(ack)).await.is_err() {
                        return Ok(());
                    }
                }
            }
        }
    }
}

/// A person's direct message to the app; nothing for the app's own messages, edits and everything else.
fn direct_message(event: &Value) -> Option<Dm> {
    if event["type"].as_str()? != "message" || event["channel_type"].as_str()? != "im" || !event["bot_id"].is_null() {
        return None;
    }
    let shared = match event["subtype"].as_str() {
        None => false,
        Some("file_share") => true,
        Some(_) => return None,
    };
    Some(Dm {
        user: event["user"].as_str()?.to_owned(),
        user_name: None,
        channel: event["channel"].as_str()?.to_owned(),
        id: event["ts"].as_str()?.to_owned(),
        text: unescaped(event["text"].as_str().unwrap_or_default()),
        has_media: shared || event["files"].as_array().is_some_and(|f| !f.is_empty()),
        service_url: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_persons_direct_words_are_read() {
        let e = json!({ "type": "message", "channel_type": "im", "user": "U1", "channel": "D1", "ts": "1.2", "text": "a &lt; b" });
        let dm = direct_message(&e).unwrap();
        assert_eq!((dm.text.as_str(), dm.channel.as_str(), dm.has_media), ("a < b", "D1", false));
        assert!(direct_message(&json!({ "type": "message", "channel_type": "channel", "user": "U1", "channel": "C1", "ts": "1", "text": "x" })).is_none());
        assert!(direct_message(&json!({ "type": "message", "channel_type": "im", "bot_id": "B1", "user": "U1", "channel": "D1", "ts": "1", "text": "x" })).is_none());
        assert!(direct_message(&json!({ "type": "message", "subtype": "message_changed", "channel_type": "im", "channel": "D1", "ts": "1" })).is_none());
        assert_eq!(escaped("<!channel> & co"), "&lt;!channel&gt; &amp; co");
    }
}
