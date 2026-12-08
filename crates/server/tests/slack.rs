//! Slack: a bot's owner connects a Slack app by its tokens and pairs their account with a code sent in a direct
//! message; that account's words reach the bot like the app's, the answers go back once, strangers are not read,
//! a message Slack sends twice starts one turn, and a revoked token stops the socket. Slack is played by a small
//! server: the Web API over HTTP and Socket Mode over a WebSocket.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use common::*;
use protocol::ChatAppLink;
use serde_json::{Value, json};
use server::chatapp::Kind;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const BOT_TOKEN: &str = "xoxb-1111-2222-abcdefghijklmnop";
const APP_TOKEN: &str = "xapp-1-A0TEST-3333-abcdefabcdefabcdef";
const ME: &str = "U_ME";
const MY_DM: &str = "D_ME";

#[derive(Default)]
struct Fake {
    /// Frames for the socket to send.
    queue: VecDeque<Value>,
    /// The `envelope_id`s the app acknowledged.
    acks: Vec<String>,
    /// `chat.postMessage`: the channel and the text.
    posts: Vec<(String, String)>,
    socket_url: String,
    sockets_opened: u32,
    revoked: bool,
    /// This many `chat.postMessage` calls fail before they work again.
    failing_posts: u32,
}

type Shared = Arc<Mutex<Fake>>;

async fn web(State(fake): State<Shared>, Path(method): Path<String>, headers: HeaderMap, Form(form): Form<HashMap<String, String>>) -> Json<Value> {
    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().trim_start_matches("Bearer ").to_owned();
    let mut f = fake.lock().unwrap();
    let wanted = if method == "apps.connections.open" { APP_TOKEN } else { BOT_TOKEN };
    if bearer != wanted || f.revoked {
        return Json(json!({ "ok": false, "error": "invalid_auth" }));
    }
    Json(match method.as_str() {
        "auth.test" => json!({ "ok": true, "user_id": "U_BOT", "user": "leafbot", "team": "Acme", "team_id": "T1" }),
        "apps.connections.open" => {
            f.sockets_opened += 1;
            json!({ "ok": true, "url": f.socket_url })
        }
        "users.info" => json!({ "ok": true, "user": { "profile": { "display_name": "", "real_name": "Ada L" } } }),
        "chat.postMessage" => {
            if f.failing_posts > 0 {
                f.failing_posts -= 1;
                return Json(json!({ "ok": false, "error": "internal_error" }));
            }
            f.posts.push((form["channel"].clone(), form["text"].clone()));
            json!({ "ok": true })
        }
        _ => json!({ "ok": false, "error": "unknown_method" }),
    })
}

async fn socket(State(fake): State<Shared>, upgrade: WebSocketUpgrade) -> impl IntoResponse {
    upgrade.on_upgrade(move |ws| serve_socket(fake, ws))
}

async fn serve_socket(fake: Shared, mut ws: WebSocket) {
    let _ = ws.send(Message::Text(json!({ "type": "hello", "num_connections": 1 }).to_string().into())).await;
    loop {
        let next = fake.lock().unwrap().queue.pop_front();
        if let Some(frame) = next {
            let closing = frame["type"] == "disconnect";
            if ws.send(Message::Text(frame.to_string().into())).await.is_err() || closing {
                return;
            }
            continue;
        }
        match tokio::time::timeout(Duration::from_millis(20), ws.recv()).await {
            Ok(Some(Ok(Message::Text(t)))) => {
                let v: Value = serde_json::from_str(&t).unwrap();
                fake.lock().unwrap().acks.push(v["envelope_id"].as_str().unwrap().to_owned());
            }
            Ok(Some(Ok(_))) => {}
            Ok(_) => return,
            Err(_) => {}
        }
    }
}

async fn fake_slack() -> (String, Shared) {
    let fake = Shared::default();
    let router = Router::new().route("/socket", get(socket)).route("/{method}", post(web)).with_state(fake.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    fake.lock().unwrap().socket_url = format!("ws://{addr}/socket");
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (format!("http://{addr}"), fake)
}

fn dm(envelope: &str, ts: &str, user: &str, channel: &str, text: &str) -> Value {
    json!({ "envelope_id": envelope, "type": "events_api", "accepts_response_payload": false, "payload": { "event": {
        "type": "message", "channel_type": "im", "user": user, "channel": channel, "ts": ts, "text": text,
    } } })
}

fn said(fake: &Shared, channel: &str) -> Vec<String> {
    fake.lock().unwrap().posts.iter().filter(|(c, _)| c == channel).map(|(_, t)| t.clone()).collect()
}

async fn until_said(fake: &Shared, channel: &str, words: &str) {
    for _ in 0..300 {
        if said(fake, channel).iter().any(|s| s.contains(words)) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never said {words:?} to {channel}; said {:?}", said(fake, channel));
}

async fn link(s: &Server, bot: &str) -> Option<ChatAppLink> {
    let (status, body) = s.http("GET", &format!("/api/bots/{bot}/chat-apps/slack"), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

fn put(token: &str, app: &str) -> String {
    json!({ "token": token, "appToken": app }).to_string()
}

/// Connects the first bot to the fake Slack; its id and the pairing code.
async fn connected(s: &Server) -> (String, Shared, String) {
    let (url, fake) = fake_slack().await;
    s.app.chatapps.set_api(Kind::Slack, &url);
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let (status, body) = s.http("PUT", &format!("/api/bots/{bot}/chat-apps/slack"), Some(&put(BOT_TOKEN, APP_TOKEN)), &[]).await;
    assert_eq!(status, 200, "{body}");
    let l: ChatAppLink = serde_json::from_str(&body).unwrap();
    (bot, fake, l.pair_code.unwrap())
}

async fn paired(s: &Server) -> (String, Shared) {
    let (bot, fake, code) = connected(s).await;
    fake.lock().unwrap().queue.push_back(dm("e0", "1.0", ME, MY_DM, &format!("pair {code}")));
    until_said(&fake, MY_DM, "Paired").await;
    (bot, fake)
}

#[tokio::test]
async fn the_paired_account_talks_to_the_bot_and_nobody_else_does() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (url, fake) = fake_slack().await;
    s.app.chatapps.set_api(Kind::Slack, &url);
    let first = s.chat().await;
    let bot = s.app.hub.chat(&first).await.unwrap().unwrap().bot.id;

    // Tokens among other words are found; missing or wrong ones are refused before anything is kept.
    let path = format!("/api/bots/{bot}/chat-apps/slack");
    let (status, _) = s.http("PUT", &path, Some(&put("not a token", "")), &[]).await;
    assert_eq!(status, 400);
    let (status, _) = s.http("PUT", &path, Some(&put(BOT_TOKEN, "")), &[]).await;
    assert_eq!(status, 400, "the app-level token is needed too");
    let (status, body) = s.http("PUT", &path, Some(&put("xoxb-9999-9999-zzzzzzzzzzzzzzzzzzzz", APP_TOKEN)), &[]).await;
    assert_eq!(status, 400);
    assert!(body.contains("invalid_auth") && !body.contains("zzzzzz"), "{body}");
    let (status, _) = s.http("GET", &format!("/api/bots/{bot}/chat-apps/irc"), None, &[]).await;
    assert_eq!(status, 404);
    let given = put(&format!("Bot token: {BOT_TOKEN} keep it"), &format!("{APP_TOKEN}\n"));
    let (status, body) = s.http("PUT", &path, Some(&given), &[]).await;
    assert_eq!(status, 200, "{body}");
    assert!(!body.contains("xoxb-") && !body.contains("xapp-"), "the tokens are never sent back: {body}");
    let l: ChatAppLink = serde_json::from_str(&body).unwrap();
    assert_eq!((l.name.as_str(), l.paired.as_deref()), ("leafbot (Acme)", None));
    let code = l.pair_code.unwrap();
    let stored: Vec<u8> = sqlx::query_scalar("SELECT token FROM chat_app_links WHERE bot = ?").bind(&bot).fetch_one(&s.app.hub.read).await.unwrap();
    assert!(!String::from_utf8_lossy(&stored).contains("xoxb-"), "the token is sealed at rest");

    // A wrong code pairs nobody; a stranger's other words are not answered; the right code pairs its sender, once.
    {
        let mut f = fake.lock().unwrap();
        f.queue.push_back(dm("e1", "1.1", "U_X", "D_X", "hello?"));
        f.queue.push_back(dm("e2", "1.2", "U_X", "D_X", "pair WRONGCODE"));
    }
    until_said(&fake, "D_X", "not valid any more").await;
    fake.lock().unwrap().queue.push_back(dm("e3", "1.3", ME, MY_DM, &format!("pair {}", code.to_lowercase())));
    until_said(&fake, MY_DM, "Paired").await;
    let l = link(&s, &bot).await.unwrap();
    assert_eq!((l.paired.as_deref(), l.pair_code), (Some("Ada L"), None));
    fake.lock().unwrap().queue.push_back(dm("e4", "1.4", "U_X", "D_X", &format!("pair {code}")));
    until_said_n(&fake, "D_X", "not valid any more", 2).await;
    assert_eq!(said(&fake, "D_X").len(), 2, "{:?}", said(&fake, "D_X"));

    // The paired account's words reach the bot; the answer comes back, to the direct message.
    fake.lock().unwrap().queue.push_back(dm("e5", "2.0", ME, MY_DM, "hello"));
    until_said(&fake, MY_DM, "You wrote: hello").await;
    let chat = link(&s, &bot).await.unwrap().chat.unwrap();
    assert_ne!(chat, first, "the link writes into a chat of its own");

    // The same message sent again (Slack retries) starts no second turn, but is acknowledged; a stranger is not read.
    {
        let mut f = fake.lock().unwrap();
        f.queue.push_back(dm("e6", "2.0", ME, MY_DM, "hello"));
        f.queue.push_back(dm("e7", "2.1", "U_X", "D_X", "let me in"));
        f.queue.push_back(dm("e8", "2.2", ME, MY_DM, "again"));
    }
    until_said(&fake, MY_DM, "You wrote: again").await;
    assert_eq!(said(&fake, MY_DM).iter().filter(|s| s.contains("You wrote: hello")).count(), 1);
    let strangers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE text LIKE '%let me in%'").fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(strangers, 0);
    for id in ["e3", "e5", "e6", "e8"] {
        assert!(fake.lock().unwrap().acks.iter().any(|a| a == id), "{id} was not acknowledged");
    }

    // Slack dropping the socket is no end of it: a new one opens and the talk goes on.
    let before = fake.lock().unwrap().sockets_opened;
    fake.lock().unwrap().queue.push_back(json!({ "type": "disconnect", "reason": "refresh_requested" }));
    fake.lock().unwrap().queue.push_back(dm("e9", "3.0", ME, MY_DM, "after the refresh"));
    until_said(&fake, MY_DM, "You wrote: after the refresh").await;
    assert!(fake.lock().unwrap().sockets_opened > before);

    // An answer written in the app to the link's chat goes to Slack too.
    s.send(&chat, "app-1", "from the app").await;
    until_said(&fake, MY_DM, "You wrote: from the app").await;

    // `!new` moves the account to a new chat; `!stop` answers.
    fake.lock().unwrap().queue.push_back(dm("e10", "4.0", ME, MY_DM, "!new"));
    until_said(&fake, MY_DM, "A new chat started").await;
    assert_ne!(link(&s, &bot).await.unwrap().chat.unwrap(), chat);
    fake.lock().unwrap().queue.push_back(dm("e11", "4.1", ME, MY_DM, "!stop"));
    until_said(&fake, MY_DM, "Stopped").await;

    // Disconnected: nothing is kept.
    let (status, _) = s.http("DELETE", &path, None, &[]).await;
    assert_eq!(status, 204);
    assert!(link(&s, &bot).await.is_none());
    s.shutdown().await;
}

async fn until_said_n(fake: &Shared, channel: &str, words: &str, n: usize) {
    for _ in 0..300 {
        if said(fake, channel).iter().filter(|s| s.contains(words)).count() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never said {words:?} {n} times to {channel}; said {:?}", said(fake, channel));
}

#[tokio::test]
async fn a_revoked_token_stops_the_socket_and_says_why() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (bot, fake, _) = connected(&s).await;
    {
        let mut f = fake.lock().unwrap();
        f.revoked = true;
        f.queue.push_back(json!({ "type": "disconnect", "reason": "refresh_requested" }));
    }
    for _ in 0..300 {
        if let Some(error) = link(&s, &bot).await.unwrap().error {
            assert!(error.contains("invalid_auth") && !error.contains("xapp-"), "{error}");
            // A new code is still given; the tokens must be connected again to listen.
            let (status, _) = s.http("POST", &format!("/api/bots/{bot}/chat-apps/slack/pair"), None, &[]).await;
            assert_eq!(status, 200);
            s.shutdown().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the link never said the token was refused");
}

#[tokio::test]
async fn an_answer_slack_did_not_take_goes_before_the_next_one() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (_, fake) = paired(&s).await;
    fake.lock().unwrap().failing_posts = 1;
    fake.lock().unwrap().queue.push_back(dm("a1", "5.0", ME, MY_DM, "first"));
    for _ in 0..300 {
        if fake.lock().unwrap().failing_posts == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(!said(&fake, MY_DM).iter().any(|w| w.contains("first")));
    fake.lock().unwrap().queue.push_back(dm("a2", "5.1", ME, MY_DM, "second"));
    until_said(&fake, MY_DM, "You wrote: second").await;
    let answers: Vec<String> = said(&fake, MY_DM).into_iter().filter(|w| w.starts_with("You wrote")).collect();
    assert_eq!(answers, vec!["You wrote: first".to_owned(), "You wrote: second".to_owned()]);
    s.shutdown().await;
}
