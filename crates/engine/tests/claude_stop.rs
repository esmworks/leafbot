//! A turn told to stop ends as stopped: when the CLI exits on the interrupt instead of ending the turn, and when it
//! does not answer the interrupt at all, after a grace. A small shell script stands in for the CLI.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use engine::claude::{Claude, ClaudeConfig};
use engine::{ChatSetup, End, Event};
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

const FAKE: &str = r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"subtype":"interrupt"'*)
      exit 1
      ;;
    *'"type":"user"'*hang*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      sleep 60
      ;;
    *'"type":"user"'*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      ;;
  esac
done
"#;

fn claude(dir: &std::path::Path) -> Claude {
    let bin = dir.join("claude");
    std::fs::write(&bin, FAKE).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let config = ClaudeConfig { bin, model: None, config_dir: None, scrub_env: false, transcript: None, sandbox: None };
    let setup = ChatSetup {
        workdir: dir.join("work"),
        private_dir: dir.join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        ..Default::default()
    };
    std::fs::create_dir_all(&setup.workdir).unwrap();
    std::fs::create_dir_all(&setup.private_dir).unwrap();
    Claude::new(config, setup)
}

async fn stopped(claude: &mut Claude, text: &str) -> End {
    claude.start_turn(text).await.unwrap();
    // Let the turn get going before it is stopped.
    tokio::time::sleep(Duration::from_millis(300)).await;
    claude.stop().await.unwrap();
    loop {
        let event = tokio::time::timeout(Duration::from_secs(25), claude.next_event()).await.expect("the turn ends").unwrap();
        if let Event::Ended(end) = event {
            return end;
        }
    }
}

#[tokio::test]
async fn a_cli_that_exits_when_told_to_stop_has_stopped_rather_than_failed() {
    let dir = tempfile::tempdir().unwrap();
    let mut claude = claude(dir.path());
    assert_eq!(stopped(&mut claude, "bir").await, End::Stopped);
    claude.close().await;
}

#[tokio::test]
async fn a_cli_that_does_not_answer_a_stop_is_ended_after_a_grace() {
    let dir = tempfile::tempdir().unwrap();
    let mut claude = claude(dir.path());
    let started = std::time::Instant::now();
    assert_eq!(stopped(&mut claude, "hang").await, End::Stopped);
    assert!(started.elapsed() < Duration::from_secs(20));
    assert!(!claude.is_open(), "its process is ended");
}
