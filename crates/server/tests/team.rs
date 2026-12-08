//! A manager bot's team: which bot may report to which, the questions the team waits on that the manager answers in
//! the person's place, and the team gone with the manager mark.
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

async fn tool(s: &Server, key: &str, name: &str, args: Value) -> (bool, String) {
    let r = mcp(s, key, json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } })).await;
    (r["result"]["isError"] == true, r["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned())
}

async fn patch(s: &Server, bot: &str, change: Value) -> (u16, String) {
    s.http("PATCH", &format!("/api/bots/{bot}"), Some(&change.to_string()), &[]).await
}

#[tokio::test]
async fn a_manager_answers_the_questions_its_team_asks_and_leaves_the_rest_to_the_person() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let worker = row.bot.id.clone();
    let owner = s.app.owner.id.clone();
    let manager = s.app.hub.create_bot(&owner, &protocol::CreateBot { name: "Şef".into(), ..Default::default() }, "script").await.unwrap().bot.id;

    assert_eq!(patch(&s, &worker, json!({ "reportsTo": manager })).await.0, 400, "only to a manager");
    assert_eq!(patch(&s, &manager, json!({ "manager": true })).await.0, 200);
    let (status, body) = patch(&s, &worker, json!({ "reportsTo": manager })).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<protocol::Bot>(&body).unwrap().reports_to.as_deref(), Some(manager.as_str()));
    assert_eq!(patch(&s, &manager, json!({ "reportsTo": manager })).await.0, 400, "a manager reports to no one");

    // The worker waits on a question in its running turn.
    s.app.hub.start_turn(&row).await.unwrap();
    let worker_key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: worker.clone(), person: owner.clone() });
    let url = format!("http://{}/mcp", s.addr);
    let asked = tokio::spawn(async move {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "ask_user", "arguments": { "questions": [
            { "id": "renk", "question": "Hangi renk?", "options": [{ "id": "mavi", "label": "Mavi" }, { "id": "yesil", "label": "Yeşil" }] }
        ] } } });
        let v: Value = reqwest::Client::new().post(url).bearer_auth(worker_key).json(&body).send().await.unwrap().json().await.unwrap();
        v["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned()
    });

    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: manager.clone(), person: owner.clone() });
    let listed = mcp(&s, &key, json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).await;
    assert!(listed.to_string().contains("team_card_answer"), "a manager with a team is given the tools");
    let mut waiting = String::new();
    for _ in 0..50 {
        waiting = tool(&s, &key, "team_cards", json!({})).await.1;
        if waiting.contains("Hangi renk?") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(waiting.contains("2 = Yeşil"), "{waiting}");
    let card = waiting.split_whitespace().nth(2).unwrap().trim_end_matches(',').to_owned();
    let (failed, said) = tool(&s, &key, "team_card_answer", json!({ "card": card, "answers": { "renk": ["9"] } })).await;
    assert!(failed, "only what the card offers: {said}");
    let (failed, said) = tool(&s, &key, "team_card_answer", json!({ "card": card, "answers": { "renk": ["2"] } })).await;
    assert!(!failed, "{said}");
    let answer = asked.await.unwrap();
    assert!(answer.contains("Yeşil") || answer.contains("\"2\""), "the worker goes on with the manager's answer: {answer}");
    let notes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE chat = ? AND author_kind = 'system' AND text LIKE 'Şef answered%'")
        .bind(&chat)
        .fetch_one(&s.app.hub.read)
        .await
        .unwrap();
    assert_eq!(notes, 1, "the person sees who answered");

    // No longer a manager: no team, no tools for it.
    assert_eq!(patch(&s, &manager, json!({ "manager": false })).await.0, 200);
    let (_, (_, w)) = (0, s.app.hub.bot(&worker).await.unwrap().unwrap());
    assert_eq!(w.reports_to, None);
    let (failed, _) = tool(&s, &key, "team_cards", json!({})).await;
    assert!(failed);
    s.shutdown().await;
}
