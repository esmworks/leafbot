//! Words sent into a running turn are taken up in it: the CLI ends what it was doing with a `result` of its own,
//! starts on the words and ends with its answer, and only that answer ends the turn. A small shell script plays the
//! CLI as it was seen to behave.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use engine::claude::{Claude, ClaudeConfig};
use engine::{ChatSetup, End, Event};
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

const FAKE: &str = r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"priority":"now"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"uuid":"\([^"]*\)".*/\1/p')
      echo "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$id\",\"state\":\"queued\"}"
      sleep 0.3
      echo '{"type":"result","subtype":"success","is_error":false,"result":"","num_turns":2}'
      echo '{"type":"command_lifecycle","command_uuid":"first","state":"cancelled"}'
      echo "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$id\",\"state\":\"started\"}"
      echo '{"type":"result","subtype":"success","is_error":false,"result":"both","num_turns":1,"modelUsage":{"m":{"inputTokens":5,"outputTokens":7,"costUSD":0.01}}}'
      ;;
    *'"type":"user"'*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      ;;
  esac
done
"#;

#[tokio::test]
async fn words_sent_into_a_turn_are_answered_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("claude");
    std::fs::write(&bin, FAKE).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let config = ClaudeConfig { bin, model: None, config_dir: None, scrub_env: false, transcript: None, sandbox: None };
    let setup = ChatSetup {
        workdir: dir.path().join("work"),
        private_dir: dir.path().join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        ..Default::default()
    };
    std::fs::create_dir_all(&setup.workdir).unwrap();
    std::fs::create_dir_all(&setup.private_dir).unwrap();
    let mut claude = Claude::new(config, setup);

    assert!(!claude.steer("too early"), "no turn runs to take words");
    claude.start_turn("first").await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(claude.steer("and also this"));
    // Only the answer's result carries what was used: seen before the end, the turn did not end at the empty one.
    let mut used = false;
    let end = loop {
        match tokio::time::timeout(Duration::from_secs(10), claude.next_event()).await.expect("the turn ends").unwrap() {
            Event::Usage(_) => used = true,
            Event::Ended(end) => break end,
            _ => {}
        }
    };
    assert_eq!(end, End::Done);
    assert!(used, "the turn ended at the result before the words were taken up");
    assert!(!claude.steer("after the end"), "the turn is over");
    claude.close().await;
}

/// Answers each message with its result at once, what it used on the same line.
const ANSWERS_AT_ONCE: &str = r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"type":"user"'*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"modelUsage":{"m":{"inputTokens":5,"outputTokens":7,"costUSD":0.01}}}'
      ;;
  esac
done
"#;

#[tokio::test]
async fn words_sent_after_the_turn_is_read_to_its_end_are_refused_so_they_wait() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("claude");
    std::fs::write(&bin, ANSWERS_AT_ONCE).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let config = ClaudeConfig { bin, model: None, config_dir: None, scrub_env: false, transcript: None, sandbox: None };
    let setup = ChatSetup {
        workdir: dir.path().join("work"),
        private_dir: dir.path().join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        ..Default::default()
    };
    std::fs::create_dir_all(&setup.workdir).unwrap();
    std::fs::create_dir_all(&setup.private_dir).unwrap();
    let mut claude = Claude::new(config, setup);
    claude.start_turn("first").await.unwrap();
    // The result line gives what was used and the end together; the use is taken first, the end still waits.
    loop {
        match tokio::time::timeout(Duration::from_secs(10), claude.next_event()).await.expect("an event").unwrap() {
            Event::Usage(_) => break,
            Event::Ended(_) => panic!("the use comes before the end"),
            _ => {}
        }
    }
    assert!(!claude.steer("just too late"), "the turn's end is already read");
    let end = tokio::time::timeout(Duration::from_secs(10), claude.next_event()).await.expect("the end").unwrap();
    assert_eq!(end, Event::Ended(End::Done));
    claude.close().await;
}
