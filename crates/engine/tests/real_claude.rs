//! Turns against the real `claude` CLI with the person's own login. Ignored by default: they spend real
//! turns. Run them when the pinned CLI version changes:
//!
//! ```sh
//! ORB_RECORD=/tmp/claude.jsonl cargo test -p engine --test real_claude -- --ignored --nocapture
//! ```
//!
//! With `ORB_RECORD` set, both sides of the stdio exchange are written there, for the fixtures.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use engine::claude::{Claude, ClaudeConfig};
use engine::{ChatSetup, Driver, End, Event};
use std::time::Duration;

fn config() -> ClaudeConfig {
    ClaudeConfig {
        bin: std::env::var_os("ORB_CLAUDE_BIN").map(Into::into).unwrap_or_else(|| "claude".into()),
        model: Some("haiku".into()),
        config_dir: None,
        scrub_env: true,
        transcript: std::env::var_os("ORB_RECORD").map(Into::into),
    }
}

/// Runs a turn to its end, stopping it after `stop_after` text events when given.
async fn turn(driver: &mut Driver, text: &str, stop_after: Option<usize>) -> (String, Vec<String>, End) {
    driver.start_turn(text).await.unwrap();
    let (mut said, mut tools, mut texts) = (String::new(), vec![], 0);
    loop {
        let event = tokio::time::timeout(Duration::from_secs(180), driver.next_event()).await.expect("turn ends").unwrap();
        match event {
            Event::Text(t) => {
                said.push_str(&t);
                texts += 1;
                if stop_after == Some(texts) {
                    driver.stop().await.unwrap();
                }
            }
            Event::ToolStarted { name, .. } => tools.push(name),
            Event::ToolEnded { .. } | Event::Thought(_) | Event::Usage(_) | Event::Spent(_) | Event::Trouble(_) | Event::ToolTitled { .. } | Event::Plan(_) => {}
            Event::Ended(end) => return (said, tools, end),
        }
    }
}

#[tokio::test]
#[ignore = "spends real turns on the person's Claude login"]
async fn a_chat_runs_stops_and_resumes_in_a_new_process() {
    let dir = tempfile::tempdir().unwrap();
    let setup = ChatSetup {
        workdir: dir.path().join("work"),
        private_dir: dir.path().join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        resume: false,
        ..Default::default()
    };
    let mut driver = Driver::Claude(Box::new(Claude::new(config(), setup.clone())));

    let (said, tools, end) =
        turn(&mut driver, "Run the shell command `echo orb-check` once, then reply with only the word: lantern", None).await;
    println!("turn 1: {said:?} tools {tools:?} {end:?}");
    assert_eq!(end, End::Done);
    assert!(tools.iter().any(|t| t == "Bash"), "{tools:?}");
    assert!(said.to_lowercase().contains("lantern"), "{said}");

    let (said, _, end) = turn(&mut driver, "Write the numbers from 1 to 300, each on its own line, and nothing else.", Some(5)).await;
    println!("turn 2 (stopped): {} chars, {end:?}", said.len());
    assert_eq!(end, End::Stopped);
    assert!(!said.contains("300"), "the stop came too late to show");

    driver.close().await;
    assert!(!driver.is_open());
    let mut driver = Driver::Claude(Box::new(Claude::new(config(), ChatSetup { resume: true, ..setup })));
    let (said, _, end) =
        turn(&mut driver, "What single word did you reply with in your first answer? Reply with only that word.", None).await;
    println!("turn 3 (new process, resumed): {said:?} {end:?}");
    assert_eq!(end, End::Done);
    assert!(said.to_lowercase().contains("lantern"), "{said}");
    driver.close().await;
}

/// The models come from the CLI's answer to `initialize`; nothing is sent to a model.
#[tokio::test]
#[ignore = "needs the claude binary (ORB_CLAUDE_BIN)"]
async fn lists_its_models() {
    let dir = tempfile::tempdir().unwrap();
    let models = Claude::models(config(), dir.path()).await.unwrap();
    println!("{models:?}");
    assert!(models.iter().any(|m| m.value == "opus"), "{models:?}");
    assert!(models.iter().all(|m| !m.value.is_empty() && !m.name.is_empty()));
    let opus = models.iter().find(|m| m.value == "opus").unwrap();
    assert!(opus.efforts.iter().any(|l| l == "high"), "{opus:?}");
}

/// A bot's effort is given to the CLI, which answers with it.
#[tokio::test]
#[ignore = "spends a real turn on the person's Claude login"]
async fn a_chat_runs_with_the_bots_effort() {
    let dir = tempfile::tempdir().unwrap();
    let setup = ChatSetup {
        workdir: dir.path().join("work"),
        private_dir: dir.path().join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        effort: Some("low".into()),
        ..Default::default()
    };
    let mut driver = Driver::Claude(Box::new(Claude::new(config(), setup)));
    let (said, _, end) = turn(&mut driver, "Reply with only the word: pebble", None).await;
    println!("{said:?} {end:?}");
    assert_eq!(end, End::Done);
    assert!(said.to_lowercase().contains("pebble"), "{said}");
    driver.close().await;
}
