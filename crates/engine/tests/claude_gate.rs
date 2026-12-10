//! A permission request of the `claude` CLI (`control_request` `can_use_tool`) is answered by the chat's gate when it
//! has one, and allowed as asked when it has none. A shell script stands in for the CLI: it asks about `git status`
//! and writes back what the answer was.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use engine::claude::{Claude, ClaudeConfig};
use engine::{ChatSetup, Decision, DecisionFuture, End, Event, Gate, PermissionGate, PermissionRequest};
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

const FAKE: &str = r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"type":"user"'*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      echo '{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"git status","description":"Show the status"},"tool_use_id":"t1"}}'
      IFS= read -r answer
      case "$answer" in
        *'"behavior":"allow"'*) said=allowed ;;
        *'"behavior":"deny"'*'"message":"not now"'*) said=denied ;;
        *) said=other ;;
      esac
      echo '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_start","content_block":{"type":"text","text":""}}}'
      echo '{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"'$said'"}}}'
      echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
      ;;
  esac
done
"#;

struct Answers {
    decision: Decision,
    asked: std::sync::Mutex<Vec<PermissionRequest>>,
}

impl PermissionGate for Answers {
    fn decide(&self, request: PermissionRequest) -> DecisionFuture {
        self.asked.lock().unwrap().push(request);
        let decision = self.decision.clone();
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            decision
        })
    }
}

async fn turn(permissions: Option<Gate>) -> String {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("claude");
    std::fs::write(&bin, FAKE).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let config = ClaudeConfig { bin, model: None, config_dir: None, scrub_env: false, transcript: None, sandbox: None };
    let setup = ChatSetup {
        permissions,
        workdir: dir.path().join("work"),
        private_dir: dir.path().join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        ..Default::default()
    };
    std::fs::create_dir_all(&setup.workdir).unwrap();
    std::fs::create_dir_all(&setup.private_dir).unwrap();
    let mut claude = Claude::new(config, setup);
    claude.start_turn("go").await.unwrap();
    let mut said = String::new();
    loop {
        match tokio::time::timeout(Duration::from_secs(20), claude.next_event()).await.expect("turn ends").unwrap() {
            Event::Text(t) => said.push_str(&t),
            Event::Ended(end) => {
                assert_eq!(end, End::Done);
                break;
            }
            _ => {}
        }
    }
    claude.close().await;
    said
}

#[tokio::test]
async fn with_a_gate_the_cli_is_answered_when_it_decides() {
    for (decision, want) in [(Decision::Allow, "allowed"), (Decision::Deny("not now".into()), "denied")] {
        let gate = std::sync::Arc::new(Answers { decision, asked: Default::default() });
        assert_eq!(turn(Some(Gate(gate.clone()))).await, want);
        let asked = gate.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1);
        assert_eq!((asked[0].tool.as_str(), asked[0].command.as_deref(), asked[0].summary.as_deref()), ("Bash", Some("git status"), Some("Show the status")));
    }
}

#[tokio::test]
async fn without_a_gate_every_request_is_allowed_as_before() {
    assert_eq!(turn(None).await, "allowed");
}
