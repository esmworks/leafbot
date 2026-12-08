//! A bot's tool lists: the server's own tools it lists and refuses by them, the names it turns down, and the lists as
//! kept.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use serde_json::{Value, json};

async fn mcp(s: &Server, key: &str, body: Value) -> Value {
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &format!("Bearer {key}"))]).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

async fn listed(s: &Server, key: &str) -> Vec<String> {
    let r = mcp(s, key, json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).await;
    r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_owned()).collect()
}

async fn refused(s: &Server, key: &str, tool: &str, args: Value) -> bool {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    mcp(s, key, body).await["result"]["isError"] == true
}

async fn patch(s: &Server, bot: &str, tools: Value) -> (u16, String) {
    s.http("PATCH", &format!("/api/bots/{bot}"), Some(&json!({ "tools": tools }).to_string()), &[]).await
}

#[tokio::test]
async fn a_bot_gets_only_the_tools_its_owner_lists_and_never_the_excluded_ones() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let bot = row.bot.id.clone();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: bot.clone(), person: row.owner.clone() });
    let all = listed(&s, &key).await;
    assert!(all.contains(&"memory_write".to_owned()) && all.contains(&"memory_search".to_owned()), "{all:?}");

    let (status, body) = patch(&s, &bot, json!({ "only": true, "allow": [" mcp__openrustbot__memory_* ", "Read", "Read", ""], "exclude": ["mcp__openrustbot__memory_write"] })).await;
    assert_eq!(status, 200, "{body}");
    let kept = serde_json::from_str::<protocol::Bot>(&body).unwrap().tools.unwrap();
    assert_eq!(kept.allow, ["mcp__openrustbot__memory_*", "Read"], "trimmed, once each");
    let names = listed(&s, &key).await;
    assert!(!names.is_empty() && names.iter().all(|n| n.starts_with("memory_")), "{names:?}");
    assert!(!names.contains(&"memory_write".to_owned()), "excluded wins: {names:?}");
    assert!(refused(&s, &key, "memory_write", json!({ "text": "Ada çay sever.", "about": "person" })).await, "a call made anyway is refused");
    assert!(!refused(&s, &key, "memory_search", json!({ "query": "çay" })).await);

    let (status, body) = patch(&s, &bot, json!({ "allow": ["Read"], "exclude": ["mcp__openrustbot__memory_*"] })).await;
    assert_eq!(status, 200, "{body}");
    let kept = serde_json::from_str::<protocol::Bot>(&body).unwrap().tools.unwrap();
    assert!(!kept.only && kept.allow.is_empty(), "no allow list without only: {kept:?}");
    let names = listed(&s, &key).await;
    assert_eq!(names.len(), all.iter().filter(|n| !n.starts_with("memory_")).count(), "{names:?}");

    for bad in [json!({ "exclude": ["Bash(rm)"] }), json!({ "exclude": ["a*b"] }), json!({ "exclude": vec!["x"; 300].iter().enumerate().map(|(i, _)| format!("t{i}")).collect::<Vec<_>>() })] {
        let (status, body) = patch(&s, &bot, bad.clone()).await;
        assert_eq!(status, 400, "{bad}: {body}");
    }

    let (status, body) = patch(&s, &bot, json!({})).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<protocol::Bot>(&body).unwrap().tools, None, "nothing picked: every tool");
    assert_eq!(listed(&s, &key).await, all);
    s.shutdown().await;
}
