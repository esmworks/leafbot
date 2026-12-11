//! A bot keeps a promise the person made to someone else; one with a day wakes the bot that morning; the person sees
//! the open ones on Today and closes them, which drops the reminder too.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Promises, Today};
use serde_json::json;

#[tokio::test]
async fn a_promise_is_kept_reminded_and_closed() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let caller = server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() };
    let call = |name: &'static str, args: serde_json::Value| server::tools::call(&s.app, &caller, name, args);

    let tomorrow = (jiff::Timestamp::now() + jiff::SignedDuration::from_hours(48)).strftime("%Y-%m-%d").to_string();
    let said = call("promise_track", json!({ "what": "Send the signed contract", "to": "Ayşe", "due": tomorrow })).await.unwrap();
    assert!(said.contains("you will be woken"), "{said}");
    let said = call("promise_track", json!({ "what": "send the signed contract", "to": "ayşe" })).await.unwrap();
    assert!(said.contains("kept already"), "{said}");
    call("promise_track", json!({ "what": "Call back about the quote", "to": "Mehmet" })).await.unwrap();
    assert!(call("promise_track", json!({ "what": "x", "to": "y", "due": "2020-01-01" })).await.is_err());

    let reminders = server::followups::list(&s.app, &row.owner, &row.bot.id).await.unwrap();
    assert_eq!(reminders.len(), 1);
    assert!(reminders[0].note.contains("Send the signed contract"), "{}", reminders[0].note);

    let (status, body) = s.http("GET", "/api/promises", None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let open = serde_json::from_str::<Promises>(&body).unwrap().promises;
    assert_eq!(open.iter().map(|p| p.to.as_str()).collect::<Vec<_>>(), ["Ayşe", "Mehmet"], "the one with a day first");
    let (_, body) = s.http("GET", "/api/today", None, &[]).await;
    assert_eq!(serde_json::from_str::<Today>(&body).unwrap().promises.len(), 2);

    // Closed on Today: its reminder goes too.
    assert_eq!(s.http("POST", &format!("/api/promises/{}/done", open[0].id), None, &[]).await.0, 204);
    assert!(server::followups::list(&s.app, &row.owner, &row.bot.id).await.unwrap().is_empty());
    // Closed by the bot.
    // A bot reads the day, with the ids it closes promises by from another chat.
    let day = call("today_read", json!({})).await.unwrap();
    assert!(day.contains(&format!("[{}]", open[1].id)) && day.contains("Mehmet"), "{day}");
    call("promise_done", json!({ "id": open[1].id })).await.unwrap();
    assert!(call("today_read", json!({})).await.unwrap().contains("No open promises."));
    assert!(call("promise_done", json!({ "id": open[1].id })).await.is_err(), "closed already");
    let (_, body) = s.http("GET", "/api/promises", None, &[]).await;
    assert!(serde_json::from_str::<Promises>(&body).unwrap().promises.is_empty());
    s.shutdown().await;
}
