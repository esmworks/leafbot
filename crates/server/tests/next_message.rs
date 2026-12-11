//! After a bot's reply, the person's app may ask for the message they are likely to send next: none while the person
//! spoke last, and only in the person's own chat.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::NextMessage;

#[tokio::test]
async fn a_next_message_is_suggested_after_the_bot_spoke() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let next = |chat: String| {
        let s = &s;
        async move { s.http("POST", &format!("/api/chats/{chat}/next"), None, &[]).await }
    };
    let (status, body) = next(chat.clone()).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<NextMessage>(&body).unwrap().text, None, "nothing said yet");

    let mut feed = s.connect(None).await;
    s.send(&chat, "t1", "Raporu hazırlar mısın?").await;
    feed.until_bot_message().await;
    let (status, body) = next(chat.clone()).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<NextMessage>(&body).unwrap().text.as_deref(), Some("Go ahead with that."));

    assert_eq!(next("no-such-chat".into()).await.0, 404);
    s.shutdown().await;
}
