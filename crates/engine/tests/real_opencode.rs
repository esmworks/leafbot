//! The real `opencode acp`: what it reports when it starts and opens a session, with no prompt sent (no model is
//! used, so no cost). Ignored by default because it needs OpenCode on the PATH:
//!
//! ```sh
//! cargo test -p engine --test real_opencode -- --ignored --nocapture
//! ```
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use engine::acp::{Launch, Link, Msg, Recv};
use engine::agents::{self, AgentsConfig};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::time::Instant;

async fn answer(link: &mut Link, id: u64) -> Value {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        match link.recv(Some(deadline)).await {
            Recv::Line(line) => {
                if let Some(Msg::Response { id: got, value }) = Msg::parse(&line)
                    && got == id
                {
                    return value;
                }
            }
            _ => panic!("no answer"),
        }
    }
}

#[tokio::test]
#[ignore]
async fn opencode_reports_the_capabilities_this_driver_counts_on() {
    let config = AgentsConfig::default();
    let spec = agents::spec("opencode").unwrap();
    let bin = config.find(spec).expect("opencode is on the PATH");
    let scratch = tempfile::tempdir().unwrap();
    let mut link = Link::spawn(Launch {
        bin: &bin,
        args: spec.args,
        cwd: scratch.path(),
        env: &[("OPENCODE_DISABLE_AUTOUPDATE", "1".into())],
        transcript: None,
        hide: None,
        walls: None,
    })
    .unwrap();
    let id = link.request("initialize", json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false } }));
    let init = answer(&mut link, id).await;
    let caps = &init["result"]["agentCapabilities"];
    println!("capabilities: {caps}\nauth methods: {}", init["result"]["authMethods"]);
    assert_eq!(caps["loadSession"], true);
    assert_eq!(caps["mcpCapabilities"]["http"], true);
    assert!(caps["sessionCapabilities"]["resume"].is_object());

    let id = link.request("session/new", json!({ "cwd": scratch.path().display().to_string(), "mcpServers": [] }));
    let made = answer(&mut link, id).await;
    let options = made["result"]["configOptions"].as_array().expect("config options");
    let ids: Vec<_> = options.iter().map(|o| (o["id"].as_str().unwrap_or(""), o["category"].as_str().unwrap_or(""))).collect();
    println!("session options: {ids:?}");
    assert!(options.iter().any(|o| o["category"] == "model"));
    assert!(options.iter().any(|o| o["category"] == "thought_level"));
    link.close().await;

    let list = agents::models(&config, spec, &scratch.path().join("models")).await.unwrap();
    println!("{} models, current {:?}", list.models.len(), list.current);
    assert!(!list.models.is_empty() && list.models.iter().all(|(id, _)| id.contains('/')));
}
