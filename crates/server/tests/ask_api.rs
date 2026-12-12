//! Asking a bot from a script: a key the person makes stands for them on the ask route alone, the answer comes back
//! once the bot's turn has ended, and the words are in the person's main chat with the bot.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{AskKey, Asked, MadeAskKey, MessageStatus};
use serde_json::json;

#[tokio::test]
async fn a_script_asks_a_bot_with_its_key_and_gets_the_answer() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;

    let (status, body) = s.http("POST", "/api/ask-keys", Some(&json!({ "name": "  " }).to_string()), &[]).await;
    assert_eq!(status, 400, "{body}");
    let (status, body) = s.http("POST", "/api/ask-keys", Some(&json!({ "name": "Nightly report" }).to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    let made: MadeAskKey = serde_json::from_str(&body).unwrap();
    let (_, body) = s.http("GET", "/api/ask-keys", None, &[]).await;
    let keys: Vec<AskKey> = serde_json::from_str(&body).unwrap();
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].name, "Nightly report");
    assert!(!body.contains(&made.secret), "the secret is shown only once");

    let auth = format!("Bearer {}", made.secret);
    let ask = |text: &str, wait: u32| json!({ "text": text, "wait": wait }).to_string();
    let (status, body) = s.http("POST", &format!("/api/ask/{bot}"), Some(&ask("say \"Rapor hazır\"", 30)), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{body}");
    let asked: Asked = serde_json::from_str(&body).unwrap();
    assert!(asked.done, "{asked:?}");
    assert_eq!(asked.status, Some(MessageStatus::Done));
    assert_eq!(asked.answer.as_deref(), Some("Rapor hazır"));
    assert_eq!(asked.chat, chat, "the words go to the person's main chat with the bot");

    // A short wait gives where the answer will be instead.
    let (status, body) = s.http("POST", &format!("/api/ask/{bot}"), Some(&ask("slowest say \"sonra\"", 1)), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{body}");
    let asked: Asked = serde_json::from_str(&body).unwrap();
    assert!(!asked.done && asked.answer.is_none(), "{asked:?}");

    // The key opens the ask route alone.
    let (status, _) = s.http("GET", "/api/state", None, &[("Authorization", &auth)]).await;
    assert_eq!(status, 401);
    let (status, _) = s.http("POST", &format!("/api/ask/{bot}"), Some(&ask("hi", 5)), &[("Authorization", "Bearer akx.wrong")]).await;
    assert_eq!(status, 401);
    let (status, _) = s.http("POST", "/api/ask/nobot", Some(&ask("hi", 5)), &[("Authorization", &auth)]).await;
    assert_eq!(status, 404);

    let (status, _) = s.http("DELETE", &format!("/api/ask-keys/{}", made.key.id), None, &[]).await;
    assert_eq!(status, 204);
    let (status, _) = s.http("POST", &format!("/api/ask/{bot}"), Some(&ask("hi", 5)), &[("Authorization", &auth)]).await;
    assert_eq!(status, 401, "a deleted key is shut out at once");
    s.shutdown().await;
}

/// A Claude CLI that answers a turn whose words hold `slow-one` after a while, any other at once, and words sent into
/// a running turn (`"priority":"now"`) in that turn.
const SLOW_CLAUDE: &str = r#"#!/bin/sh
say() { echo "{\"type\":\"assistant\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"$1\"}]}}"; echo "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"$1\",\"num_turns\":1}"; }
while IFS= read -r line; do
  case "$line" in
    *'"priority":"now"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"uuid":"\([^"]*\)".*/\1/p')
      echo "{\"type\":\"command_lifecycle\",\"command_uuid\":\"$id\",\"state\":\"started\"}"
      say "steered in" ;;
    *slow-one*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      sleep 2
      say "slow answer" ;;
    *'"type":"user"'*)
      echo '{"type":"system","subtype":"init","session_id":"fake"}'
      say "asked answer" ;;
  esac
done
"#;

#[tokio::test]
async fn a_question_asked_while_the_person_s_turn_runs_gets_its_own_turn_and_answer() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("claude");
    std::fs::write(&bin, SLOW_CLAUDE).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let s = Server::start_with(&dir.path().join("data"), |c| {
        c.engine = server::EngineChoice::Claude(engine::claude::ClaudeConfig { bin, model: None, config_dir: None, scrub_env: false, transcript: None, sandbox: None });
    })
    .await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let (_, body) = s.http("POST", "/api/ask-keys", Some(&json!({ "name": "Report" }).to_string()), &[]).await;
    let made: MadeAskKey = serde_json::from_str(&body).unwrap();

    s.send(&chat, "n1", "slow-one").await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while s.app.hub.running_turn(&chat).await.is_none() {
        assert!(std::time::Instant::now() < deadline, "the person's turn starts");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    // Steered into the person's turn, the question would have no turn of its own to wait for.
    let auth = format!("Bearer {}", made.secret);
    let (status, body) = s.http("POST", &format!("/api/ask/{bot}"), Some(&json!({ "text": "a question", "wait": 15 }).to_string()), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{body}");
    let asked: Asked = serde_json::from_str(&body).unwrap();
    assert!(asked.done, "{asked:?}");
    assert_eq!(asked.answer.as_deref(), Some("asked answer"));
    s.shutdown().await;
}

