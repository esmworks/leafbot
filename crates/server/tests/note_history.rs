//! Every change to a note is kept with who made it, and a change can be taken back while nothing changed the note
//! since: a forgotten note comes back under its own id, a changed one gets its words back.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::NoteHistory;
use server::notes::{self, Scope};

#[tokio::test]
async fn a_tidy_up_can_be_taken_back() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let (owner, bot) = (row.owner.clone(), row.bot.id.clone());
    let hub = &s.app.hub;
    let mut ids = vec![];
    for text in ["Ships on Fridays", "Releases go out on Friday", "Uses Postgres 14", "Office in Kadıköy", "Old: launch in March"] {
        ids.push(notes::create(hub, &owner, Scope::Bot(&bot), text, false, "bot", None).await.unwrap().0.id);
    }
    let ops = [
        format!(r#"{{"op":"merge","ids":["{}","{}"],"text":"Releases go out on Fridays"}}"#, ids[0], ids[1]),
        format!(r#"{{"op":"forget","id":"{}"}}"#, ids[4]),
    ];
    notes::create(hub, &owner, Scope::Bot(&bot), &format!("tidy-op: {}", ops.join(" tidy-op: ")), false, "person", None).await.unwrap();
    server::memory_tidy::run_all(&s.app).await.unwrap();

    let history = || async {
        let (status, body) = s.http("GET", "/api/notes/history", None, &[]).await;
        assert_eq!(status, 200, "{body}");
        serde_json::from_str::<NoteHistory>(&body).unwrap()
    };
    let h = history().await;
    let forgot = h.changes.iter().find(|c| c.note == ids[4] && c.action == "forget").expect("the forget is kept");
    assert_eq!((forgot.by.as_str(), forgot.before.as_deref(), forgot.restorable), ("tidy", Some("Old: launch in March"), true));
    let merged = h.changes.iter().find(|c| c.note == ids[0] && c.action == "update").expect("the merge's change is kept");
    assert_eq!((merged.by.as_str(), merged.before.as_deref(), merged.after.as_deref()), ("tidy", Some("Ships on Fridays"), Some("Releases go out on Fridays")));
    assert!(h.changes.iter().any(|c| c.note == ids[1] && c.action == "forget" && c.by == "tidy"));

    // Taken back: the forgotten note returns under its id, the merged one gets its words back.
    for id in [&forgot.id, &merged.id] {
        let (status, body) = s.http("POST", &format!("/api/notes/history/{id}/restore"), None, &[]).await;
        assert_eq!(status, 204, "{body}");
    }
    let now = notes::list(&hub.read, &owner, Scope::Bot(&bot)).await.unwrap().notes;
    let text_of = |id: &str| now.iter().find(|n| n.id == id).map(|n| n.text.clone());
    assert_eq!(text_of(&ids[4]).as_deref(), Some("Old: launch in March"));
    assert_eq!(text_of(&ids[0]).as_deref(), Some("Ships on Fridays"));
    // Once taken back, it cannot be again.
    let (status, _) = s.http("POST", &format!("/api/notes/history/{}/restore", forgot.id), None, &[]).await;
    assert_ne!(status, 204);
    // The person's own forget is kept too, as theirs.
    let (status, _) = s.http("DELETE", &format!("/api/notes/{}", ids[2]), None, &[]).await;
    assert_eq!(status, 204);
    assert!(history().await.changes.iter().any(|c| c.note == ids[2] && c.action == "forget" && c.by == "person"));
    s.shutdown().await;
}
