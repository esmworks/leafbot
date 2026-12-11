//! What a bot did: a bot with full access has its steps written down as they start, with their titles; one that asks
//! first has each decision written down with what decided it. Only the bot's owner reads the list, also as CSV.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{BotActions, Card, CardState, ServerMsg};
use serde_json::json;

async fn actions(s: &Server, bot: &str) -> BotActions {
    let (status, body) = s.http("GET", &format!("/api/bots/{bot}/actions"), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

async fn pending(feed: &mut Feed) -> Card {
    loop {
        if let ServerMsg::Card { card, .. } = feed.next().await
            && card.state == CardState::Pending
        {
            return *card;
        }
    }
}

async fn answer_with(s: &Server, card: &Card, choice: &str) {
    let body = json!({ "values": [{ "id": "approval", "values": [choice] }] }).to_string();
    let (status, body) = s.http("POST", &format!("/api/cards/{}/answer", card.id), Some(&body), &[]).await;
    assert_eq!(status, 200, "{body}");
}

#[tokio::test]
async fn each_step_is_written_down_with_what_let_it_through() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let mut feed = s.connect(None).await;

    // Full access: the step as it started, with the title it got after.
    s.send(&chat, "a1", "run a tool").await;
    feed.until_bot_message().await;
    let list = actions(&s, &bot).await;
    assert_eq!(list.actions.len(), 1, "{list:?}");
    let a = &list.actions[0];
    assert_eq!((a.tool.as_str(), a.what.as_deref(), a.how.as_str(), a.chat.as_deref()), ("Bash", Some("Running the script's command"), "free", Some(chat.as_str())));

    // Asking first: each decision, with the rule or the person behind it.
    let change = json!({ "approval": "ask", "allowRules": ["Bash(git status)"], "blockRules": ["Bash(git push)"] }).to_string();
    let (status, body) = s.http("PATCH", &format!("/api/bots/{bot}"), Some(&change), &[]).await;
    assert_eq!(status, 200, "{body}");
    s.send(&chat, "a2", "permit Bash \"git status\"").await;
    feed.until_bot_message().await;
    s.send(&chat, "a3", "permit Bash \"git push\"").await;
    feed.until_bot_message().await;
    s.send(&chat, "a4", "permit Bash \"make\"").await;
    answer_with(&s, &pending(&mut feed).await, "allow").await;
    feed.until_bot_message().await;
    s.send(&chat, "a5", "permit Bash \"rm x\"").await;
    answer_with(&s, &pending(&mut feed).await, "deny").await;
    feed.until_bot_message().await;

    let list = actions(&s, &bot).await;
    let lines: Vec<_> = list.actions.iter().rev().map(|a| (a.how.as_str(), a.rule.as_deref(), a.by_name.is_some(), a.what.as_deref())).collect();
    assert_eq!(
        lines,
        [
            ("free", None, false, Some("Running the script's command")),
            ("rule", Some("Bash(git status)"), false, Some("Bash: git status")),
            ("blocked", Some("Bash(git push)"), false, Some("Bash: git push")),
            ("answer", None, true, Some("Bash: make")),
            ("refused", None, true, Some("Bash: rm x")),
        ]
    );

    let (status, csv) = s.http("GET", &format!("/api/bots/{bot}/actions/csv"), None, &[]).await;
    assert_eq!(status, 200);
    let rows: Vec<&str> = csv.trim_start_matches('\u{feff}').trim_end().split("\r\n").collect();
    assert_eq!(rows[0], "time,chat,tool,what,how,rule,by");
    assert_eq!(rows.len(), 6, "{csv}");
    assert!(rows[3].contains(",Bash: git push,blocked,Bash(git push),"), "{}", rows[3]);

    let (status, _) = s.http("GET", "/api/bots/nobody/actions", None, &[]).await;
    assert_eq!(status, 404, "only a bot of the person's own");
    s.shutdown().await;
}

#[tokio::test]
async fn a_card_nobody_answered_is_written_down_as_nobody_s_no() {
    let dir = tempfile::tempdir().unwrap();
    let waits = server::cards::Waits { approval: std::time::Duration::from_millis(300), ..Default::default() };
    let s = Server::start_with(dir.path(), |c| c.card_waits = waits).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let (status, body) = s.http("PATCH", &format!("/api/bots/{bot}"), Some(&json!({ "approval": "ask" }).to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    let mut feed = s.connect(None).await;
    s.send(&chat, "n1", "permit Edit \"src/a.rs\"").await;
    feed.until_bot_message().await;
    let list = actions(&s, &bot).await;
    let a = &list.actions[0];
    assert_eq!((a.how.as_str(), a.by_name.as_deref()), ("refused", None), "{a:?}");
    s.shutdown().await;
}
