//! Steps that need two people: the owner's yes alone does not let such a step through, another manager's does, the
//! same person cannot give both, and the step waits on the other's day page meanwhile. The script engine raises the
//! requests (`permit Bash "git push"`), so no real agent runs.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Card, CardSpec, CardState, SecondRules, SecondYes, ServerMsg, Today};
use serde_json::json;
use sha2::Digest;
use std::time::Duration;

/// The next card that waits, past changes of earlier ones.
async fn pending(feed: &mut Feed) -> Card {
    loop {
        if let ServerMsg::Card { card, .. } = feed.next().await
            && card.state == CardState::Pending
        {
            return *card;
        }
    }
}

/// Ada, an admin of the server, with a device session of her own; her Authorization header.
async fn admin(s: &Server, dir: &std::path::Path) -> &'static str {
    s.app.hub.add_imported_person("p-ada", "Ada", 0, None).await.unwrap();
    let hash: String = sha2::Sha256::digest(b"ada-secret").iter().map(|b| format!("{b:02x}")).collect();
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(dir.join("openrustbot.sqlite"));
    let mut conn = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await.unwrap();
    sqlx::query("UPDATE people SET role = 'admin', account = 'acct-ada' WHERE id = 'p-ada'").execute(&mut conn).await.unwrap();
    sqlx::query("INSERT INTO device_sessions (id, person, secret_hash, device, created_at, last_seen_at) VALUES ('d-ada', 'p-ada', ?, 'Mac', 0, 0)")
        .bind(hash)
        .execute(&mut conn)
        .await
        .unwrap();
    "Bearer d-ada.ada-secret"
}

/// What waits for Ada's second yes, once something does.
async fn waiting_for(s: &Server, ada: &str) -> SecondYes {
    for _ in 0..200 {
        let (status, body) = s.http("GET", "/api/second-yes", None, &[("Authorization", ada)]).await;
        assert_eq!(status, 200, "{body}");
        let list: Vec<SecondYes> = serde_json::from_str(&body).unwrap();
        if let Some(first) = list.into_iter().next() {
            return first;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("nothing waited for a second yes");
}

async fn allow(s: &Server, card: &Card) {
    let body = json!({ "values": [{ "id": "approval", "values": ["allow"] }] }).to_string();
    let (status, said) = s.http("POST", &format!("/api/cards/{}/answer", card.id), Some(&body), &[]).await;
    assert_eq!(status, 200, "{said}");
}

#[tokio::test]
async fn a_listed_step_runs_only_on_a_second_manager_s_yes() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let rules = format!("/api/bots/{bot}/second-rules");
    let list = json!({ "rules": ["Bash(git push)"] }).to_string();

    // The bot has full access and its agent already runs when the list is made.
    let mut feed = s.connect(None).await;
    s.send(&chat, "s0", "run permit Bash \"git push\"").await;
    assert!(text_of(&feed.until_bot_message().await.1).contains("permit: allowed"));

    // Alone on the server, nobody could give the second yes.
    assert_eq!(s.http("PUT", &rules, Some(&list), &[]).await.0, 409);
    let ada = admin(&s, dir.path()).await;
    let (status, body) = s.http("PUT", &rules, Some(&list), &[]).await;
    assert_eq!(status, 200, "{body}");
    let kept: SecondRules = serde_json::from_str(&body).unwrap();
    assert_eq!(kept.rules, ["Bash(git push)"]);
    assert_eq!(kept.approvers.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Ada"]);

    // A step off the list goes through without a card.
    s.send(&chat, "s0b", "run permit Bash \"git status\"").await;
    assert!(text_of(&feed.until_bot_message().await.1).contains("permit: allowed"));

    // A listed one is asked, with no "always", and the owner's yes leaves it waiting for Ada.
    s.send(&chat, "s1", "run permit Bash \"git push\"").await;
    let card = pending(&mut feed).await;
    let CardSpec::Question { questions } = &card.spec else { panic!("not a question") };
    assert!(questions[0].question.contains("Another manager must also allow it"), "{}", questions[0].question);
    assert_eq!(questions[0].options.len(), 2);
    allow(&s, &card).await;
    let asked = waiting_for(&s, ada).await;
    assert_eq!(asked.rule, "Bash(git push)");
    assert!(asked.what.contains("git push"), "{}", asked.what);
    let (_, day) = s.http("GET", "/api/today", None, &[("Authorization", ada)]).await;
    assert_eq!(serde_json::from_str::<Today>(&day).unwrap().second.len(), 1, "it is on Ada's day");
    let (_, mine) = s.http("GET", "/api/second-yes", None, &[]).await;
    assert_eq!(mine, "[]", "not on the first person's");
    let answer = |allow: bool| json!({ "allow": allow }).to_string();
    let at = format!("/api/second-yes/{}", asked.id);
    assert_eq!(s.http("POST", &at, Some(&answer(true)), &[]).await.0, 403, "the first yes's person cannot give the second");

    // Ada's no refuses it.
    assert_eq!(s.http("POST", &at, Some(&answer(false)), &[("Authorization", ada)]).await.0, 204);
    let said = text_of(&feed.until_bot_message().await.1);
    assert!(said.contains("permit: refused") && said.contains("it needs both"), "{said}");
    assert_eq!(s.http("POST", &at, Some(&answer(true)), &[("Authorization", ada)]).await.0, 404, "answered once");

    // Her yes lets it through, and the step log names her.
    s.send(&chat, "s2", "again permit Bash \"git push\"").await;
    allow(&s, &pending(&mut feed).await).await;
    let asked = waiting_for(&s, ada).await;
    assert_eq!(s.http("POST", &format!("/api/second-yes/{}", asked.id), Some(&answer(true)), &[("Authorization", ada)]).await.0, 204);
    assert!(text_of(&feed.until_bot_message().await.1).contains("permit: allowed"));
    let (_, actions) = s.http("GET", &format!("/api/bots/{bot}/actions"), None, &[]).await;
    let actions: protocol::BotActions = serde_json::from_str(&actions).unwrap();
    let hows: Vec<(String, Option<String>)> = actions.actions.iter().map(|a| (a.how.clone(), a.by_name.clone())).collect();
    assert!(hows.contains(&("answer".into(), Some("Ada".into()))), "{hows:?}");
    assert!(hows.contains(&("refused".into(), Some("Ada".into()))), "{hows:?}");
    assert_eq!(hows.iter().filter(|(h, _)| h == "free").count(), 2, "each step off the list, once: {hows:?}");

    // Stopping the turn lets go of what waits for Ada.
    s.send(&chat, "s3", "once more permit Bash \"git push\"").await;
    allow(&s, &pending(&mut feed).await).await;
    let asked = waiting_for(&s, ada).await;
    assert_eq!(s.http("POST", &format!("/api/chats/{chat}/stop"), None, &[]).await.0, 204);
    feed.until_bot_message().await;
    let (_, left) = s.http("GET", "/api/second-yes", None, &[("Authorization", ada)]).await;
    assert_eq!(left, "[]");
    assert_eq!(s.http("POST", &format!("/api/second-yes/{}", asked.id), Some(&answer(true)), &[("Authorization", ada)]).await.0, 404);
    s.shutdown().await;
}
