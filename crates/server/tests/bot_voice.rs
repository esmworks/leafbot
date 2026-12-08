//! A bot's voice: kept as written for every device of its person, cleared by an empty one, and a name that cannot be
//! a voice turned down.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use serde_json::json;

async fn patch(s: &Server, bot: &str, voice: &str) -> (u16, String) {
    s.http("PATCH", &format!("/api/bots/{bot}"), Some(&json!({ "voice": voice }).to_string()), &[]).await
}

#[tokio::test]
async fn a_bot_keeps_the_voice_it_is_given_until_it_is_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;

    let (status, body) = patch(&s, &bot, " Yelda (Türkçe (Türkiye)) ").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<protocol::Bot>(&body).unwrap().voice.as_deref(), Some("Yelda (Türkçe (Türkiye))"));
    let (_, body) = s.http("GET", "/api/state", None, &[]).await;
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    assert_eq!(state.bots.iter().find(|b| b.id == bot).unwrap().voice.as_deref(), Some("Yelda (Türkçe (Türkiye))"));

    for bad in ["Yelda\nAlbert".to_owned(), "x".repeat(101)] {
        let (status, body) = patch(&s, &bot, &bad).await;
        assert_eq!(status, 400, "{bad}: {body}");
    }

    let (status, body) = patch(&s, &bot, "").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<protocol::Bot>(&body).unwrap().voice, None);
    s.shutdown().await;
}
