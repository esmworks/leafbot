//! Looks at a bot's conversations with guests: once one goes quiet the owner's questions are answered and their
//! fields taken out, each stretch once; a conversation with the owner is never looked at. Only the owner sets the
//! questions and reads the looks, also as CSV.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{BotReview, ConversationReviews};
use serde_json::json;

async fn looks(s: &Server, bot: &str) -> ConversationReviews {
    let (status, body) = s.http("GET", &format!("/api/bots/{bot}/reviews"), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

/// A moment past the quiet time from now, so what was just said counts as gone quiet.
fn later() -> i64 {
    server::now_ms() + server::conversation_reviews::QUIET_MS + 60_000
}

#[tokio::test]
async fn a_guest_s_quiet_conversation_is_looked_at_once_for_each_stretch() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let guest = s.chat().await;
    let bot = s.app.hub.chat(&guest).await.unwrap().unwrap().bot.id;
    let (status, body) = s.http("POST", &format!("/api/bots/{bot}/chats"), Some("{}"), &[]).await;
    assert_eq!(status, 200, "{body}");
    let own = serde_json::from_str::<protocol::Chat>(&body).unwrap().id;

    let asked = json!({
        "checks": [{ "question": "Did they ask for a refund?", "notify": true }, { "question": "Were they rude?" }],
        "fields": [{ "name": "Order number" }],
    });
    let (status, body) = s.http("PUT", &format!("/api/bots/{bot}/review"), Some(&asked.to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    let kept: BotReview = serde_json::from_str(&body).unwrap();
    let (refund, order) = (kept.checks[0].id.clone(), kept.fields[0].id.clone());

    let mut feed = s.connect(None).await;
    let answer = json!({ "answers": { refund.clone(): "yes", kept.checks[1].id.clone(): "no" }, "fields": { order.clone(): "=SUM(1)" } });
    s.send(&guest, "g1", &format!("review-answer: {answer}")).await;
    feed.until_bot_message().await;
    s.send(&own, "o1", &format!("review-answer: {answer}")).await;
    feed.until_bot_message().await;
    // Made a guest's after its turns, as the script engine answers no guest.
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(s.app.config.data_dir.join("openrustbot.sqlite"));
    let mut conn = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await.unwrap();
    sqlx::query("INSERT INTO guest_chats (chat, name) VALUES (?, 'Ada')").bind(&guest).execute(&mut conn).await.unwrap();

    assert_eq!(server::conversation_reviews::sweep(&s.app, server::now_ms()).await.unwrap(), 0, "not quiet yet");
    assert_eq!(server::conversation_reviews::sweep(&s.app, later()).await.unwrap(), 1, "only the guest's conversation");
    let list = looks(&s, &bot).await;
    assert_eq!(list.reviews.len(), 1);
    let look = &list.reviews[0];
    assert_eq!((look.chat.as_str(), look.guest.as_deref(), look.flagged), (guest.as_str(), Some("Ada"), true));
    assert_eq!(look.checks.iter().map(|c| c.answer.as_str()).collect::<Vec<_>>(), ["yes", "no"]);
    assert_eq!(look.fields[0].value, "=SUM(1)");
    assert_eq!(server::conversation_reviews::sweep(&s.app, later()).await.unwrap(), 0, "a stretch is looked at once");

    let (status, csv) = s.http("GET", &format!("/api/bots/{bot}/reviews/csv"), None, &[]).await;
    assert_eq!(status, 200);
    let rows: Vec<&str> = csv.trim_start_matches('\u{feff}').trim_end().split("\r\n").collect();
    assert_eq!(rows[0], "Time,Guest,Did they ask for a refund?,Were they rude?,Order number");
    assert!(rows[1].ends_with(",Ada,yes,no,'=SUM(1)"), "{}", rows[1]);

    // Turned off: no more looks, the ones made stay.
    let (status, _) = s.http("PUT", &format!("/api/bots/{bot}/review"), Some(r#"{"checks":[],"fields":[]}"#), &[]).await;
    assert_eq!(status, 200);
    assert_eq!(s.http("GET", &format!("/api/bots/{bot}/review"), None, &[]).await.1, r#"{"checks":[],"fields":[]}"#);
    assert_eq!(looks(&s, &bot).await.reviews.len(), 1);

    let (status, _) = s.http("PUT", &format!("/api/bots/{bot}/review"), Some(r#"{"checks":[{"question":" "}]}"#), &[]).await;
    assert_eq!(status, 400, "a question needs words");
    assert_eq!(s.http("GET", "/api/bots/nobody/reviews", None, &[]).await.0, 404);
    s.shutdown().await;
}
