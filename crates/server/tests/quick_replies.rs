//! A bot can offer short answers under its reply: they are kept with its message, the last call's replacing the one
//! before, and the tool refuses a sentence or a call outside a running turn. The script engine answers slowly when
//! asked to, so the tool is called while its turn runs.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Part, ServerMsg};
use serde_json::json;

#[tokio::test]
async fn offered_answers_stay_with_the_reply() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let caller = server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() };
    let call = |args: serde_json::Value| server::tools::call(&s.app, &caller, "quick_replies", args);

    let none = call(json!({ "options": ["Yes"] })).await.unwrap_err().to_string();
    assert!(none.contains("No turn"), "{none}");

    let mut feed = s.connect(None).await;
    s.send(&chat, "q1", "slow which day suits you?").await;
    loop {
        if let ServerMsg::TurnStarted { .. } = feed.next().await {
            break;
        }
    }
    assert!(call(json!({ "options": ["a sentence far longer than a tap would ever be, going on and on and on about it all"] })).await.is_err());
    call(json!({ "options": ["Monday"] })).await.unwrap();
    call(json!({ "options": ["Monday", " Tuesday ", "Monday"] })).await.unwrap();
    let reply = feed.until_bot_message().await.1;
    let offered: Vec<&Part> = reply.parts.iter().filter(|p| matches!(p, Part::Replies { .. })).collect();
    assert_eq!(offered, [&Part::Replies { options: vec!["Monday".into(), "Tuesday".into()] }], "{:?}", reply.parts);
    s.shutdown().await;
}
