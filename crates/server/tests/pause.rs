//! A paused bot does no work: its running turn stops, what is written to it waits, its routines are skipped and
//! cannot be run by hand. Resumed, what waited is answered, also after the server was restarted meanwhile.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{MessageStatus, Routine, RoutineRun, RunStatus};
use serde_json::{Value, json};
use std::time::Duration;

async fn pause(s: &Server, bot: &str, paused: bool) -> protocol::Bot {
    let body = json!({ "paused": paused }).to_string();
    let (status, body) = s.http("PATCH", &format!("/api/bots/{bot}"), Some(&body), &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[tokio::test]
async fn a_paused_bot_stops_holds_what_is_written_and_skips_its_routines() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let mut feed = s.connect(None).await;

    // A turn runs; pausing stops it.
    s.send(&chat, "n1", "slowest please").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let paused = pause(&s, &bot, true).await;
    assert_eq!(paused.paused, Some(true));
    let (_, stopped) = feed.until_bot_message().await;
    assert_eq!(stopped.status, MessageStatus::Stopped);

    // What is written now is kept, and no turn starts.
    s.send(&chat, "n2", "merhaba").await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let (_, body) = s.http("GET", "/api/state", None, &[]).await;
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    let shown = state.chats.iter().find(|c| c.id == chat).unwrap();
    assert!(shown.running_turn.is_none(), "{shown:?}");
    assert_eq!(state.bots.iter().find(|b| b.id == bot).unwrap().paused, Some(true));

    // Its routine is skipped at its time, and cannot be run by hand.
    let body = json!({ "name": "Nöbet", "prompt": "check", "schedule": { "type": "interval", "minutes": 30 }, "timezone": "UTC" });
    let (_, body) = s.http("POST", &format!("/api/bots/{bot}/routines"), Some(&body.to_string()), &[]).await;
    let r: Routine = serde_json::from_str(&body).unwrap();
    server::routines::tick(&s.app, r.next_run_at.unwrap()).await.unwrap();
    let (_, body) = s.http("GET", &format!("/api/routines/{}/runs", r.id), None, &[]).await;
    let runs = serde_json::from_str::<protocol::RoutineRuns>(&body).unwrap().runs;
    let run: &RoutineRun = &runs[0];
    assert!(run.status == RunStatus::Skipped && run.reason.as_deref() == Some("The bot is paused."), "{runs:?}");
    let (status, body) = s.http("POST", &format!("/api/routines/{}/run", r.id), None, &[]).await;
    assert!(status == 400 && body.contains("paused"), "{body}");

    // Another bot is told it is paused, rather than left waiting for an answer.
    let owner = s.app.hub.chat(&chat).await.unwrap().unwrap().owner;
    let other = s.app.hub.create_bot(&owner, &protocol::CreateBot { name: "Cem".into(), ..Default::default() }, "script").await.unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: other.chat.id.clone(), bot: other.bot.id.clone(), person: owner });
    let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "bot_ask", "arguments": { "bot": bot, "message": "Kaç fatura var?" } } });
    let (_, text) = s.http("POST", "/mcp", Some(&call.to_string()), &[("Authorization", &format!("Bearer {key}"))]).await;
    let r: Value = serde_json::from_str(&text).unwrap();
    assert!(r["result"]["isError"] == true && r["result"]["content"][0]["text"].as_str().unwrap().contains("is paused"), "{text}");

    // The server stops and starts again while the bot is paused; resumed, what was written is answered.
    drop(feed);
    s.shutdown().await;
    let s = Server::start(dir.path()).await;
    let mut feed = s.connect(None).await;
    assert_eq!(pause(&s, &bot, false).await.paused, None);
    let answer = loop {
        let (_, m) = feed.until_bot_message().await;
        if m.status == MessageStatus::Done && m.chat == chat {
            break m;
        }
    };
    assert_eq!(answer.status, MessageStatus::Done);
    assert!(text_of(&answer).contains("merhaba"), "{}", text_of(&answer));
    s.shutdown().await;
}
