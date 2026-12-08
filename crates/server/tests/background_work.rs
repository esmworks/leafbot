//! A server has work of its own while something there runs with nobody looking: the desktop app keeps its own
//! server running behind another server's window only then.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::Routine;
use serde_json::json;

async fn has_work(s: &Server) -> bool {
    server::background_work::has_work(&s.app).await.unwrap()
}

/// Runs `sql` through a connection of its own, as the server's own code would have changed the row.
async fn exec(dir: &std::path::Path, sql: &str, binds: &[&str]) {
    use sqlx::Connection;
    let mut conn = sqlx::SqliteConnection::connect(&format!("sqlite://{}", dir.join("openrustbot.sqlite").display())).await.unwrap();
    let mut q = sqlx::query(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.execute(&mut conn).await.unwrap();
}

#[tokio::test]
async fn a_routine_that_is_on_or_an_open_follow_up_is_work_and_bots_alone_are_not() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    assert!(!has_work(&s).await, "a bot and a chat run nothing on their own");

    let body = json!({ "name": "Sabah özeti", "prompt": "Günün özetini yaz.", "schedule": { "type": "daily", "time": "09:00" }, "timezone": "UTC" });
    let (status, text) = s.http("POST", &format!("/api/bots/{}/routines", row.bot.id), Some(&body.to_string()), &[]).await;
    assert_eq!(status, 200, "{text}");
    let routine: Routine = serde_json::from_str(&text).unwrap();
    assert!(has_work(&s).await, "a routine that is on runs on its own");

    let (status, text) = s.http("PATCH", &format!("/api/routines/{}", routine.id), Some(r#"{"enabled":false}"#), &[]).await;
    assert_eq!(status, 200, "{text}");
    assert!(!has_work(&s).await, "a routine that is off does not");

    exec(
        dir.path(),
        "INSERT INTO followups (id, owner, bot, chat, note, due_at, status, created_at) VALUES ('f1', ?, ?, ?, 'Yarın sor.', 0, 'open', 0)",
        &[&row.owner, &row.bot.id, &chat],
    )
    .await;
    assert!(has_work(&s).await, "an open follow-up comes up on its own");

    exec(dir.path(), "UPDATE followups SET status = 'dropped' WHERE id = 'f1'", &[]).await;
    assert!(!has_work(&s).await, "a dropped one does not");
    s.shutdown().await;
}
