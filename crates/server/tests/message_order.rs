//! Messages keep the order they were written in when the computer's clock was wrong for a while.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;

#[tokio::test]
async fn a_message_written_after_the_clock_was_put_back_still_comes_last() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let chat = s.chat().await;
    // Written while the clock was an hour ahead.
    let ahead = server::now_ms() + 3_600_000;
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(data.join("openrustbot.sqlite"));
    let mut conn = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await.unwrap();
    sqlx::query("INSERT INTO messages (id, chat, author_kind, author_id, parts, text, status, created_at, rev) VALUES ('m-ahead', ?, 'system', '', '[]', '', 'done', ?, 0)")
        .bind(&chat)
        .bind(ahead)
        .execute(&mut conn)
        .await
        .unwrap();

    let mut feed = s.connect(None).await;
    let sent = s.send(&chat, "n1", "Sonra yazıldı").await;
    assert!(sent.message.created_at > ahead, "{} is not after {ahead}", sent.message.created_at);
    let kept: i64 = sqlx::query_scalar("SELECT created_at FROM messages WHERE id = ?").bind(&sent.message.id).fetch_one(&mut conn).await.unwrap();
    assert_eq!(kept, sent.message.created_at, "the time sent back is the one kept");
    let (_, answer) = feed.until_bot_message().await;
    assert!(answer.created_at > sent.message.created_at, "the answer comes after the question");
    s.shutdown().await;
}
