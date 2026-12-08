//! A bot's computer made by the program the server finds on this computer (kulube, or docker), not a stand-in. It
//! needs one, pulls a small image and starts a machine, so it runs only when asked:
//! `cargo test -p server --test real_computer -- --ignored --nocapture`.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use serde_json::{Value, json};

async fn call(s: &Server, key: &str, tool: &str, args: Value) -> (bool, String) {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    let auth = format!("Bearer {key}");
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{text}");
    let r: Value = serde_json::from_str(&text).unwrap();
    (r["result"]["isError"] == true, r["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned())
}

async fn turn_computer(s: &Server, bot: &str, change: Value) {
    let (status, body) = s.http("PATCH", &format!("/api/bots/{bot}"), Some(&change.to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
}

#[tokio::test]
#[ignore = "starts a real machine with the docker program found here"]
async fn a_computer_is_made_runs_commands_and_keeps_files_with_the_program_found_here() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(&dir.path().join("data")).await;
    s.app.computers.find_docker_again();
    let status = s.app.computers.status(i18n::Locale::En).await;
    println!("program: {:?}, available: {}, reason: {:?}", status.binary, status.available, status.reason);
    assert!(status.available, "{:?}", status.reason);

    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let bot = row.bot.id.clone();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat, bot: bot.clone(), person: row.owner.clone() });
    turn_computer(&s, &bot, json!({ "computer": true, "computerImage": "alpine:3.20" })).await;

    let (failed, said) = call(&s, &key, "computer_run", json!({ "command": "uname -sm; head -n 1 /etc/os-release; pwd" })).await;
    println!("{said}");
    assert!(!failed && said.starts_with("exit code: 0") && said.contains("Linux") && said.contains("/root"), "{said}");

    let (failed, said) = call(&s, &key, "computer_write_file", json!({ "path": "notes/a.txt", "content": "line one\nçok güzel\n" })).await;
    assert!(!failed, "{said}");
    let (failed, read) = call(&s, &key, "computer_read_file", json!({ "path": "/root/notes/a.txt" })).await;
    assert!(!failed && read == "line one\nçok güzel\n", "{read:?}");

    let (failed, said) = call(&s, &key, "computer_run", json!({ "command": "exit 3" })).await;
    assert!(!failed && said.starts_with("exit code: 3"), "{said}");

    s.app.computers.stop(&s.app, &bot).await;
    let (failed, read) = call(&s, &key, "computer_read_file", json!({ "path": "/root/notes/a.txt" })).await;
    assert!(!failed && read == "line one\nçok güzel\n", "the files stay when the computer stops and starts again: {read:?}");

    let (status, body) = s.http("POST", &format!("/api/bots/{bot}/computer/reset"), None, &[]).await;
    assert_eq!(status, 204, "the machine and its files are taken away: {body}");
    turn_computer(&s, &bot, json!({ "computer": false })).await;
    s.shutdown().await;
}

#[tokio::test]
#[ignore = "builds the desktop image and starts a real machine with the docker program found here"]
async fn the_desktop_computer_is_built_started_and_shows_its_screen_with_the_program_found_here() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(&dir.path().join("data")).await;
    s.app.computers.find_docker_again();
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let bot = row.bot.id.clone();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat, bot: bot.clone(), person: row.owner.clone() });
    turn_computer(&s, &bot, json!({ "computer": true })).await;

    let (failed, said) = call(&s, &key, "computer_run", json!({ "command": "test -S /run/orb/vnc.sock && echo screen; uname -m" })).await;
    println!("{said}");
    assert!(!failed && said.starts_with("exit code: 0") && said.contains("screen"), "{said}");

    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "computer_screenshot", "arguments": {} } });
    let auth = format!("Bearer {key}");
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{text}");
    let r: Value = serde_json::from_str(&text).unwrap();
    let picture = &r["result"]["content"][1];
    assert!(picture["type"] == "image" && picture["data"].as_str().is_some_and(|d| d.len() > 1000), "{r}");

    let (failed, said) = call(&s, &key, "computer_click", json!({ "x": 10, "y": 20 })).await;
    assert!(!failed, "{said}");

    let (status, body) = s.http("POST", &format!("/api/bots/{bot}/computer/reset"), None, &[]).await;
    assert_eq!(status, 204, "{body}");
    turn_computer(&s, &bot, json!({ "computer": false })).await;
    s.shutdown().await;
}
