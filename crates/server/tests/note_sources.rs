//! A note read from a page keeps the page; the page is read again each week with no AI, and only a real change to it
//! asks, through a memory flag, whether the note still holds.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use std::sync::{Arc, Mutex};

use axum::extract::State;
use common::*;
use serde_json::json;

const WEEK: i64 = 7 * 86_400_000;

#[tokio::test]
async fn a_page_that_changed_asks_whether_its_note_still_holds() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let caller = server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() };

    let page = Arc::new(Mutex::new("Opening hours\nMon to Fri 9 to 18\nPrices from 120 TL\nUpdated 1 May".to_owned()));
    let site = axum::Router::new()
        .route("/hours", axum::routing::get(|State(p): State<Arc<Mutex<String>>>| async move { p.lock().unwrap().clone() }))
        .with_state(page.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/hours", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, site).await.unwrap() });

    let write = |args: serde_json::Value| server::tools::call(&s.app, &caller, "memory_write", args);
    assert!(write(json!({ "text": "x", "source": "file:///etc/passwd" })).await.is_err());
    // A bot that reads pages only when asked keeps no source: the server would read it later with nobody asked.
    set_approval(&s, &row.bot.id, "ask").await;
    let said = write(json!({ "text": "Prices start at 120 TL", "source": url })).await.unwrap();
    assert!(said.contains("not kept"), "{said}");
    // Even with its web fetches allowed, it may not have this computer's own addresses read for it.
    let (status, body) = s.http("PATCH", &format!("/api/bots/{}", row.bot.id), Some(&json!({ "allowRules": ["WebFetch"] }).to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    assert!(server::approvals::may_read_unasked(&s.app, &row.bot.id, "https://example.com/hours").await.unwrap(), "a public page it may");
    let said = write(json!({ "text": "Prices start at 130 TL", "source": url })).await.unwrap();
    assert!(said.contains("not kept"), "{said}");
    set_approval(&s, &row.bot.id, "full").await;
    let said = write(json!({ "text": "The shop opens 9 to 18 on weekdays", "source": url })).await.unwrap();
    assert!(said.contains("looked at again"), "{said}");
    let note = said.split_whitespace().nth(2).unwrap().trim_end_matches('.').to_owned();
    let flags = || async { server::memory_flags::open(&s.app, &row.owner).await.unwrap().flags };

    let now = server::now_ms();
    assert_eq!(server::note_sources::pass(&s.app, now).await.unwrap(), 0, "the first look keeps the page");
    assert_eq!(server::note_sources::pass(&s.app, now + 1000).await.unwrap(), 0, "and the next waits a week");
    let moved = page.lock().unwrap().replace("1 May", "2 May");
    *page.lock().unwrap() = moved;
    assert_eq!(server::note_sources::pass(&s.app, now + WEEK).await.unwrap(), 0, "a date moving is no change");
    assert!(flags().await.is_empty());

    *page.lock().unwrap() = "Opening hours\nMon to Sat 10 to 20\nPrices from 180 TL\nUpdated 2 June".to_owned();
    assert_eq!(server::note_sources::pass(&s.app, now + 2 * WEEK).await.unwrap(), 1);
    let open = flags().await;
    assert_eq!(open.len(), 1);
    assert_eq!(open[0].note.as_deref(), Some(note.as_str()));
    let seen = open[0].seen.as_deref().unwrap_or_default();
    assert!(open[0].about.contains(&url) && seen.contains("- Mon to Fri 9 to 18") && seen.contains("+ Mon to Sat 10 to 20"), "{:?}", open[0]);

    *page.lock().unwrap() = "Closed for the summer".to_owned();
    assert_eq!(server::note_sources::pass(&s.app, now + 3 * WEEK).await.unwrap(), 1);
    let open = flags().await;
    assert_eq!((open.len(), open[0].times), (1, 2), "asked once while the question is open");
    s.shutdown().await;
}

async fn set_approval(s: &Server, bot: &str, approval: &str) {
    let (status, body) = s.http("PATCH", &format!("/api/bots/{bot}"), Some(&json!({ "approval": approval }).to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
}
