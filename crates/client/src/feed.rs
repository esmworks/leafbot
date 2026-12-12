//! The live feed: one WebSocket to the server, opened again whenever it drops or goes silent, that hands every event
//! on to the app.

use crate::Endpoint;
use futures_util::{SinkExt, StreamExt};
use protocol::{ClientMsg, ServerMsg};
use std::future::Future;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest};

/// What the live feed reports to the app.
// Almost every update is an event, moved once from the socket to the store; boxing it would only add an allocation.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq)]
pub enum Update {
    Connected,
    Event(ServerMsg),
    /// The connection dropped; the feed tries again by itself.
    Disconnected(String),
    /// The server is found at another address now (it was started again and took another port); the feed goes
    /// on there, and the app should send its requests there too.
    Moved(Endpoint),
}

/// Keeps a WebSocket open and sends every event to the returned channel. `since` starts as the last `rev`
/// the app has; the feed then follows the `rev`s it sees, so a reconnect brings only what was missed.
/// Dropping the receiver ends the feed.
pub fn connect(endpoint: Endpoint, since: Option<u64>) -> mpsc::UnboundedReceiver<Update> {
    connect_following(endpoint, since, || std::future::ready(None))
}

/// [`connect`], asking `find` where the server is after each lost connection. A server started again may
/// listen on another port, where retrying the old address would never reach it; when `find` names another
/// endpoint the feed goes on there and reports [`Update::Moved`]. `None` keeps the address it has.
pub fn connect_following<F, Fut>(endpoint: Endpoint, since: Option<u64>, find: F) -> mpsc::UnboundedReceiver<Update>
where
    F: Fn() -> Fut + Send + 'static,
    Fut: Future<Output = Option<Endpoint>> + Send,
{
    following(endpoint, since, find, FEED_SILENCE)
}

/// How long the feed waits for anything from the server before it takes the connection for lost.
pub const FEED_SILENCE: Duration = Duration::from_secs(60);

fn following<F, Fut>(endpoint: Endpoint, since: Option<u64>, find: F, silence: Duration) -> mpsc::UnboundedReceiver<Update>
where
    F: Fn() -> Fut + Send + 'static,
    Fut: Future<Output = Option<Endpoint>> + Send,
{
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut endpoint = endpoint;
        let mut since = since;
        let mut wait = Duration::from_millis(500);
        loop {
            let result = run_once(&endpoint, &mut since, &tx, &mut wait, silence).await;
            if tx.send(Update::Disconnected(format!("{result:#}"))).is_err() {
                return;
            }
            if let Some(found) = find().await
                && found != endpoint
            {
                endpoint = found;
                wait = Duration::from_millis(500);
                if tx.send(Update::Moved(endpoint.clone())).is_err() {
                    return;
                }
                continue;
            }
            if tx.is_closed() {
                return;
            }
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(Duration::from_secs(10));
        }
    });
    rx
}

/// One connection, until it drops; always ends with why. A connection that opened resets `wait`, so a server
/// restart after a long healthy spell is retried at once rather than after the longest wait.
async fn run_once(
    endpoint: &Endpoint,
    since: &mut Option<u64>,
    tx: &mpsc::UnboundedSender<Update>,
    wait: &mut Duration,
    silence: Duration,
) -> anyhow::Error {
    match connection(endpoint, since, tx, wait, silence).await {
        Ok(()) => anyhow::anyhow!("the server closed the connection"),
        Err(e) => e,
    }
}

async fn connection(
    endpoint: &Endpoint,
    since: &mut Option<u64>,
    tx: &mpsc::UnboundedSender<Update>,
    wait: &mut Duration,
    silence: Duration,
) -> anyhow::Result<()> {
    let ws_url = endpoint.base.replacen("http", "ws", 1) + protocol::WS_PATH;
    let mut req = ws_url.into_client_request()?;
    req.headers_mut().insert("Authorization", format!("Bearer {}", endpoint.key).parse()?);
    let (mut ws, _) = tokio_tungstenite::connect_async(req).await?;
    let sub = serde_json::to_string(&ClientMsg::Subscribe { since: *since })?;
    ws.send(tungstenite::Message::Text(sub.into())).await?;
    tx.send(Update::Connected)?;
    *wait = Duration::from_millis(500);
    // The server pings every half minute or so: a connection that stays silent far longer is one a sleeping
    // computer, a changed network or a proxy has cut without closing it, and is given up to be opened again.
    loop {
        let Ok(next) = tokio::time::timeout(silence, ws.next()).await else {
            anyhow::bail!("the server sent nothing for {}s", silence.as_secs());
        };
        let Some(msg) = next else { break };
        let tungstenite::Message::Text(text) = msg? else { continue };
        let event: ServerMsg = serde_json::from_str(text.as_str())?;
        if let Some(rev) = event.rev() {
            *since = Some(since.map_or(rev, |s| s.max(rev)));
        }
        tx.send(Update::Event(event))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    // A test: a panic here is a failed test, which is what it should be.
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
    use super::*;

    /// A server that takes the feed and then says nothing, not even a ping, is left and connected to again.
    #[tokio::test]
    async fn a_feed_that_goes_silent_is_given_up_and_opened_again() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let mut kept = vec![];
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                // Accepted and held open, silent.
                kept.push(tokio_tungstenite::accept_async(stream).await.unwrap());
            }
        });
        let endpoint = Endpoint { base: format!("http://{addr}"), key: "k".into() };
        let mut feed = following(endpoint, None, || std::future::ready(None), Duration::from_millis(300));
        let next = async |feed: &mut mpsc::UnboundedReceiver<Update>| tokio::time::timeout(Duration::from_secs(5), feed.recv()).await.unwrap().unwrap();
        assert_eq!(next(&mut feed).await, Update::Connected);
        let Update::Disconnected(why) = next(&mut feed).await else { panic!("the silent feed is left") };
        assert!(why.contains("sent nothing"), "{why}");
        assert_eq!(next(&mut feed).await, Update::Connected, "and opened again");
    }
}
