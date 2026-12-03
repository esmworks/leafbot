//! The server end to end with the script engine: HTTP, the WebSocket feed and restarts.

use futures_util::{SinkExt, StreamExt};
use protocol::{ChatMessage, MessageStatus, Part, ServerMsg};
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest};

const KEY: &str = "0123456789abcdef0123456789abcdef-test";

struct Server {
    app: Arc<server::App>,
    addr: SocketAddr,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    async fn start(dir: &Path) -> Server {
        let app = server::open(server::Config {
            data_dir: dir.to_owned(),
            listen: "127.0.0.1:0".parse().unwrap(),
            engine: server::EngineChoice::Script,
            extra_hosts: vec![],
            idle_close: Duration::from_secs(60),
            access_key: Some(KEY.into()),
        })
        .await
        .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let served = app.clone();
        let task = tokio::spawn(async move {
            server::serve_on(served, listener, async {
                let _ = rx.await;
            })
            .await
            .unwrap();
        });
        Server { app, addr, stop: Some(tx), task }
    }

    async fn shutdown(mut self) {
        let _ = self.stop.take().unwrap().send(());
        tokio::time::timeout(Duration::from_secs(15), self.task).await.expect("server stops").unwrap();
    }

    async fn chat(&self) -> String {
        let (status, body) = self.http("GET", "/api/state", None, &[]).await;
        assert_eq!(status, 200, "{body}");
        let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
        state.chats[0].id.clone()
    }

    async fn send(&self, chat: &str, nonce: &str, text: &str) -> protocol::Sent {
        let body = serde_json::json!({ "clientNonce": nonce, "text": text }).to_string();
        let (status, body) = self.http("POST", &format!("/api/chats/{chat}/messages"), Some(&body), &[]).await;
        assert_eq!(status, 200, "{body}");
        serde_json::from_str(&body).unwrap()
    }

    /// A plain HTTP/1.1 request with the access key; extra headers replace the defaults of the same name.
    async fn http(&self, method: &str, path: &str, body: Option<&str>, extra: &[(&str, &str)]) -> (u16, String) {
        let mut headers = vec![("Host", format!("127.0.0.1:{}", self.addr.port())), ("Authorization", format!("Bearer {KEY}"))];
        for (k, v) in extra {
            headers.retain(|(h, _)| !h.eq_ignore_ascii_case(k));
            if !v.is_empty() {
                headers.push((k, v.to_string()));
            }
        }
        let body = body.unwrap_or("");
        let mut req = format!("{method} {path} HTTP/1.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n", body.len());
        for (k, v) in headers {
            req.push_str(&format!("{k}: {v}\r\n"));
        }
        req.push_str("\r\n");
        req.push_str(body);
        let mut stream = tokio::net::TcpStream::connect(self.addr).await.unwrap();
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut out = String::new();
        stream.read_to_string(&mut out).await.unwrap();
        let status = out[9..12].parse().unwrap();
        let body = out.split_once("\r\n\r\n").map(|(_, b)| b.to_owned()).unwrap_or_default();
        (status, body)
    }

    async fn connect(&self, since: Option<u64>) -> Feed {
        let mut req = format!("ws://127.0.0.1:{}{}", self.addr.port(), protocol::WS_PATH).into_client_request().unwrap();
        req.headers_mut().insert("Authorization", format!("Bearer {KEY}").parse().unwrap());
        let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
        let sub = serde_json::to_string(&protocol::ClientMsg::Subscribe { since }).unwrap();
        ws.send(tungstenite::Message::Text(sub.into())).await.unwrap();
        Feed { ws }
    }
}

struct Feed {
    ws: tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
}

impl Feed {
    async fn next(&mut self) -> ServerMsg {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(10), self.ws.next()).await.expect("event in time").unwrap().unwrap();
            if let tungstenite::Message::Text(t) = msg {
                return serde_json::from_str(t.as_str()).unwrap();
            }
        }
    }

    /// Reads until a saved bot message arrives; returns everything read.
    async fn until_bot_message(&mut self) -> (Vec<ServerMsg>, ChatMessage) {
        let mut seen = vec![];
        loop {
            let msg = self.next().await;
            if let ServerMsg::Message { message, .. } = &msg
                && matches!(message.author, protocol::Author::Bot { .. })
            {
                return (seen, message.clone());
            }
            seen.push(msg);
        }
    }
}

fn text_of(m: &ChatMessage) -> String {
    m.parts
        .iter()
        .filter_map(|p| match p {
            Part::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn access_needs_the_key_a_known_host_and_no_web_origin() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    assert_eq!(s.http("GET", "/api/health", None, &[("Authorization", "")]).await.0, 200);
    assert_eq!(s.http("GET", "/api/state", None, &[("Authorization", "")]).await.0, 401);
    assert_eq!(s.http("GET", "/api/state", None, &[("Authorization", "Bearer wrong")]).await.0, 401);
    assert_eq!(s.http("GET", "/api/state", None, &[("Host", "evil.example:80")]).await.0, 403);
    assert_eq!(s.http("GET", "/api/state", None, &[("Origin", "null")]).await.0, 403);
    assert_eq!(s.http("GET", "/api/state", None, &[("Origin", "https://evil.example")]).await.0, 403);
    assert_eq!(s.http("GET", "/api/state", None, &[]).await.0, 200);
    let (status, body) = s.http("POST", "/api/chats/nope/messages", Some(r#"{"clientNonce":"n","text":"x"}"#), &[]).await;
    assert_eq!(status, 404, "{body}");
    s.shutdown().await;
}

#[tokio::test]
async fn a_message_streams_the_answer_and_a_resent_nonce_is_handled_once() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let mut feed = s.connect(None).await;
    assert!(matches!(feed.next().await, ServerMsg::Hello { rev: 0, .. }));

    let sent = s.send(&chat, "n1", "merhaba tool").await;
    assert!(sent.created);
    let again = s.send(&chat, "n1", "merhaba tool").await;
    assert!(!again.created);
    assert_eq!(again.message.id, sent.message.id);

    let (seen, answer) = feed.until_bot_message().await;
    assert!(matches!(&seen[0], ServerMsg::Message { message, .. } if message.client_nonce.as_deref() == Some("n1")));
    assert!(seen.iter().any(|m| matches!(m, ServerMsg::TurnStarted { .. })));
    let streamed: String = seen
        .iter()
        .filter_map(|m| match m {
            ServerMsg::Delta { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(streamed, text_of(&answer));
    assert_eq!(text_of(&answer).replace("\n\n", ""), "You wrote: merhaba tool");
    assert!(answer.parts.iter().any(|p| matches!(p, Part::Tool { status: protocol::ToolStatus::Completed, .. })));
    assert_eq!(answer.status, MessageStatus::Done);

    // The resent nonce started no second turn.
    tokio::time::sleep(Duration::from_millis(600)).await;
    let mut late = s.connect(Some(0)).await;
    let mut bot_messages = 0;
    loop {
        match late.next().await {
            ServerMsg::Message { message, .. } if matches!(message.author, protocol::Author::Bot { .. }) => bot_messages += 1,
            ServerMsg::Message { .. } | ServerMsg::Hello { .. } => {}
            other => panic!("unexpected {other:?}"),
        }
        if bot_messages == 1 {
            break;
        }
    }
    s.shutdown().await;
}

#[tokio::test]
async fn reconnecting_with_since_brings_only_what_was_missed() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let mut feed = s.connect(None).await;
    feed.next().await;
    s.send(&chat, "a", "first").await;
    let (_, first) = feed.until_bot_message().await;
    let first_rev = 2; // the person's message is rev 1, the answer rev 2
    drop(feed);
    s.send(&chat, "b", "second").await;
    tokio::time::sleep(Duration::from_millis(1500)).await;

    let mut feed = s.connect(Some(first_rev)).await;
    let ServerMsg::Hello { rev, .. } = feed.next().await else { panic!("hello first") };
    assert_eq!(rev, 4);
    let mut revs = vec![];
    for _ in 0..2 {
        match feed.next().await {
            ServerMsg::Message { rev, message } => {
                assert_ne!(message.id, first.id);
                revs.push(rev);
            }
            other => panic!("unexpected {other:?}"),
        }
    }
    assert_eq!(revs, [3, 4]);
    s.shutdown().await;
}

#[tokio::test]
async fn a_client_joining_mid_turn_gets_the_parts_so_far() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    s.send(&chat, "n", "slow and long enough to join in the middle").await;
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let mut feed = s.connect(Some(1)).await;
    assert!(matches!(feed.next().await, ServerMsg::Hello { .. }));
    let ServerMsg::TurnSnapshot { parts, .. } = feed.next().await else { panic!("snapshot after hello") };
    let mut text = match &parts[..] {
        [Part::Text { text }] => text.clone(),
        other => panic!("unexpected parts {other:?}"),
    };
    assert!(!text.is_empty());
    let (rest, answer) = feed.until_bot_message().await;
    for m in rest {
        if let ServerMsg::Delta { text: t, .. } = m {
            text.push_str(&t);
        }
    }
    assert_eq!(text, text_of(&answer), "snapshot + deltas = saved text, nothing twice");
    s.shutdown().await;
}

#[tokio::test]
async fn stop_ends_the_turn_as_stopped() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let mut feed = s.connect(None).await;
    s.send(&chat, "n", "slow text that is long enough to stop").await;
    loop {
        if let ServerMsg::Delta { .. } = feed.next().await {
            break;
        }
    }
    assert_eq!(s.http("POST", &format!("/api/chats/{chat}/stop"), None, &[]).await.0, 204);
    let (_, answer) = feed.until_bot_message().await;
    assert_eq!(answer.status, MessageStatus::Stopped);
    assert!(text_of(&answer).len() < "You wrote: slow text that is long enough to stop".len());
    s.shutdown().await;
}

#[tokio::test]
async fn a_turn_cut_by_a_restart_comes_back_interrupted_and_can_continue() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    s.send(&chat, "n", "slow text long enough to outlive a restart").await;
    tokio::time::sleep(Duration::from_millis(2000)).await;
    s.shutdown().await;

    let s = Server::start(dir.path()).await;
    let mut feed = s.connect(Some(1)).await;
    feed.next().await;
    let ServerMsg::Message { message, .. } = feed.next().await else { panic!("interrupted message") };
    assert_eq!(message.status, MessageStatus::Interrupted);
    let written = text_of(&message);
    assert!(written.starts_with("You wrote: slow"), "{written:?}");

    // A double tap: the second request may arrive before the first turn opens; it must not ask twice.
    let path = format!("/api/chats/{chat}/continue");
    let (first, second) = tokio::join!(s.http("POST", &path, None, &[]), s.http("POST", &path, None, &[]));
    assert_eq!(first.0, 204);
    assert!([204, 409].contains(&second.0), "{second:?}");
    let (_, answer) = feed.until_bot_message().await;
    assert_eq!(answer.status, MessageStatus::Done);
    assert!(text_of(&answer).contains("Continue from where it stopped"));
    tokio::time::sleep(Duration::from_millis(500)).await;
    let turns: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM turns").fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(turns, 2, "the cut turn and one continue");
    s.shutdown().await;
}

#[tokio::test]
async fn many_writers_at_once_never_meet_a_busy_database() {
    let dir = tempfile::tempdir().unwrap();
    let s = Arc::new(Server::start(dir.path()).await);
    let chat = s.chat().await;
    let mut tasks = vec![];
    for i in 0..40 {
        let s = s.clone();
        let chat = chat.clone();
        tasks.push(tokio::spawn(async move {
            if i % 2 == 0 {
                s.send(&chat, &format!("n{i}"), &format!("message {i}")).await;
            } else {
                assert_eq!(s.http("GET", "/api/state", None, &[]).await.0, 200);
            }
        }));
    }
    for t in tasks {
        t.await.unwrap();
    }
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE author_kind = 'person'")
        .fetch_one(&s.app.hub.read)
        .await
        .unwrap();
    assert_eq!(rows, 20);
    match Arc::try_unwrap(s) {
        Ok(s) => s.shutdown().await,
        Err(_) => panic!("server still shared"),
    }
}
