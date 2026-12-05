//! Telegram: a bot's owner connects a Telegram bot by its token and pairs their account with a single-use link;
//! that account's words reach the bot like the app's, the answers go back once, strangers are not read, and a
//! revoked token stops the polling. Telegram is played by a small server here.

mod common;

use axum::extract::{Path, State};
use axum::routing::post;
use axum::{Json, Router};
use common::*;
use protocol::TelegramLink;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const TOKEN: &str = "123456789:AAH-abcdefghijklmnopqrstuvwxyz_0123";
const ME: i64 = 555;
const MY_CHAT: i64 = 777;

#[derive(Default)]
struct Fake {
    updates: Vec<Value>,
    /// Every call but `getUpdates`: the method and its body.
    calls: Vec<(String, Value)>,
    revoked: bool,
}

type Shared = Arc<Mutex<Fake>>;

async fn bot_api(State(fake): State<Shared>, Path((bot, method)): Path<(String, String)>, Json(body): Json<Value>) -> Json<Value> {
    let token = bot.strip_prefix("bot").unwrap_or_default().to_owned();
    if token != TOKEN || fake.lock().unwrap().revoked {
        return Json(json!({ "ok": false, "error_code": 401, "description": "Unauthorized" }));
    }
    if method == "getUpdates" {
        let offset = body["offset"].as_i64().unwrap_or(0);
        for _ in 0..20 {
            let ready: Vec<Value> = fake.lock().unwrap().updates.iter().filter(|u| u["update_id"].as_i64().unwrap() >= offset).cloned().collect();
            if !ready.is_empty() {
                return Json(json!({ "ok": true, "result": ready }));
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        return Json(json!({ "ok": true, "result": [] }));
    }
    fake.lock().unwrap().calls.push((method.clone(), body));
    let result = match method.as_str() {
        "getMe" => json!({ "id": 42, "is_bot": true, "first_name": "Leaf", "username": "leaf_test_bot" }),
        "sendMessage" => json!({ "message_id": 1 }),
        _ => json!(true),
    };
    Json(json!({ "ok": true, "result": result }))
}

async fn fake_telegram() -> (String, Shared) {
    let fake = Shared::default();
    let router = Router::new().route("/{bot}/{method}", post(bot_api)).with_state(fake.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (url, fake)
}

fn message(update: i64, id: i64, from: i64, chat: i64, text: &str) -> Value {
    json!({ "update_id": update, "message": {
        "message_id": id,
        "chat": { "id": chat, "type": "private" },
        "from": { "id": from, "first_name": "Ada", "last_name": "L", "language_code": "tr" },
        "text": text,
    } })
}

/// The words sent to `chat` so far.
fn said(fake: &Shared, chat: i64) -> Vec<String> {
    fake.lock()
        .unwrap()
        .calls
        .iter()
        .filter(|(m, b)| m == "sendMessage" && b["chat_id"].as_i64() == Some(chat))
        .map(|(_, b)| b["text"].as_str().unwrap().to_owned())
        .collect()
}

async fn until_said(fake: &Shared, chat: i64, words: &str) {
    for _ in 0..200 {
        if said(fake, chat).iter().any(|s| s.contains(words)) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never said {words:?} to {chat}; said {:?}", said(fake, chat));
}

async fn link(s: &Server, bot: &str) -> Option<TelegramLink> {
    let (status, body) = s.http("GET", &format!("/api/bots/{bot}/telegram"), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[tokio::test]
async fn the_paired_account_talks_to_the_bot_and_nobody_else_does() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (url, fake) = fake_telegram().await;
    s.app.telegram.set_api(&url);
    let first = s.chat().await;
    let bot = s.app.hub.chat(&first).await.unwrap().unwrap().bot.id;

    // A token among other words is found; a wrong one is refused before anything is kept.
    let put = |token: &str| json!({ "token": token }).to_string();
    let (status, _) = s.http("PUT", &format!("/api/bots/{bot}/telegram"), Some(&put("not a token")), &[]).await;
    assert_eq!(status, 400);
    let (status, _) = s.http("PUT", &format!("/api/bots/{bot}/telegram"), Some(&put("987654321:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB")), &[]).await;
    assert_eq!(status, 400);
    let (status, body) = s.http("PUT", &format!("/api/bots/{bot}/telegram"), Some(&put(&format!("Use this token: {TOKEN} keep it"))), &[]).await;
    assert_eq!(status, 200, "{body}");
    assert!(!body.contains("AAH-"), "the token is never sent back: {body}");
    let l: TelegramLink = serde_json::from_str(&body).unwrap();
    assert_eq!((l.username.as_str(), l.paired.as_deref()), ("leaf_test_bot", None));
    let pair_link = l.pair_link.unwrap();
    let code = pair_link.strip_prefix("https://t.me/leaf_test_bot?start=").unwrap().to_owned();
    assert!(fake.lock().unwrap().calls.iter().any(|(m, _)| m == "deleteWebhook"));

    // A wrong code pairs nobody; the right one pairs the account that opened it, once.
    fake.lock().unwrap().updates.push(message(1, 10, 999, 999, "/start wrongcode"));
    until_said(&fake, 999, "artık geçerli değil").await;
    fake.lock().unwrap().updates.push(message(2, 11, ME, MY_CHAT, &format!("/start {code}")));
    until_said(&fake, MY_CHAT, "Eşlendi").await;
    let l = link(&s, &bot).await.unwrap();
    assert_eq!((l.paired.as_deref(), l.pair_link), (Some("Ada L"), None));

    // The paired account's words reach the bot; the answer comes back.
    fake.lock().unwrap().updates.push(message(3, 12, ME, MY_CHAT, "hello"));
    until_said(&fake, MY_CHAT, "You wrote: hello").await;
    assert!(fake.lock().unwrap().calls.iter().any(|(m, b)| m == "sendChatAction" && b["chat_id"] == MY_CHAT));
    let chat = link(&s, &bot).await.unwrap().chat.unwrap();
    assert_ne!(chat, first, "the link writes into a chat of its own");

    // The same update read again starts no second turn; a stranger, even with the old code, is not read.
    fake.lock().unwrap().updates.push(message(4, 12, ME, MY_CHAT, "hello"));
    fake.lock().unwrap().updates.push(message(5, 13, 999, 999, &format!("/start {code}")));
    fake.lock().unwrap().updates.push(message(6, 14, 999, 999, "let me in"));
    fake.lock().unwrap().updates.push(message(7, 15, ME, MY_CHAT, "again"));
    until_said(&fake, MY_CHAT, "You wrote: again").await;
    assert_eq!(said(&fake, MY_CHAT).iter().filter(|s| s.contains("You wrote: hello")).count(), 1);
    assert_eq!(said(&fake, 999).len(), 2, "only the two refusals of a pairing: {:?}", said(&fake, 999));
    let strangers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE text LIKE '%let me in%'").fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(strangers, 0);

    // An answer written in the app to the link's chat goes to Telegram too.
    s.send(&chat, "app-1", "from the app").await;
    until_said(&fake, MY_CHAT, "You wrote: from the app").await;

    // A reached limit is said in Telegram, in the account's language.
    let (status, _) = s.http("PATCH", "/api/settings", Some(&json!({ "monthlyLimitUsd": 0.01 }).to_string()), &[]).await;
    assert_eq!(status, 200);
    fake.lock().unwrap().updates.push(message(8, 16, ME, MY_CHAT, "one more"));
    until_said(&fake, MY_CHAT, "harcama sınırına ulaşıldı").await;

    // `/new` moves the account to a new chat; `/stop` answers.
    fake.lock().unwrap().updates.push(message(9, 17, ME, MY_CHAT, "/new"));
    until_said(&fake, MY_CHAT, "Yeni bir sohbet").await;
    assert_ne!(link(&s, &bot).await.unwrap().chat.unwrap(), chat);
    fake.lock().unwrap().updates.push(message(10, 18, ME, MY_CHAT, "/stop"));
    until_said(&fake, MY_CHAT, "Durduruldu").await;

    // Disconnected: nothing is kept.
    let (status, _) = s.http("DELETE", &format!("/api/bots/{bot}/telegram"), None, &[]).await;
    assert_eq!(status, 204);
    assert!(link(&s, &bot).await.is_none());
    s.shutdown().await;
}

#[tokio::test]
async fn a_revoked_token_stops_the_polling_and_says_why() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (url, fake) = fake_telegram().await;
    s.app.telegram.set_api(&url);
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let (status, body) = s.http("PUT", &format!("/api/bots/{bot}/telegram"), Some(&json!({ "token": TOKEN }).to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    fake.lock().unwrap().revoked = true;
    for _ in 0..200 {
        if let Some(error) = link(&s, &bot).await.unwrap().error {
            assert!(error.contains("Unauthorized"), "{error}");
            // A new pairing link is still given; the token must be connected again to listen.
            let (status, _) = s.http("POST", &format!("/api/bots/{bot}/telegram/pair"), None, &[]).await;
            assert_eq!(status, 200);
            s.shutdown().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the link never said the token was refused");
}
