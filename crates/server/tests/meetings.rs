//! Meetings: a person gives a transcript, their bot writes the minutes in a chat of the meeting's own, an action
//! item becomes a task with one action, and the bots find what was said.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Meeting, MeetingStatus, Meetings};
use serde_json::{Value, json};
use std::time::Duration;

const VTT: &str = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Ayşe>Cuma günü teslim ediyoruz.\n\n2\n00:00:04.000 --> 00:00:06.000\n<v Ali>Kestane fiyatları arttı.\n";

async fn create(s: &Server, body: Value) -> (u16, String) {
    s.http("POST", "/api/meetings", Some(&body.to_string()), &[]).await
}

async fn get(s: &Server, id: &str) -> Meeting {
    let (status, body) = s.http("GET", &format!("/api/meetings/{id}"), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

async fn until_written(s: &Server, id: &str) -> Meeting {
    for _ in 0..600 {
        let m = get(s, id).await;
        if m.status != MeetingStatus::Writing {
            return m;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the minutes were not written");
}

async fn tasks(s: &Server) -> Vec<protocol::Task> {
    let (_, body) = s.http("GET", "/api/tasks", None, &[]).await;
    serde_json::from_str::<protocol::Tasks>(&body).unwrap().tasks
}

async fn call(s: &Server, key: &str, tool: &str, args: Value) -> String {
    let auth = format!("Bearer {key}");
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{text}");
    let r: Value = serde_json::from_str(&text).unwrap();
    r["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test]
async fn a_bot_writes_minutes_from_a_transcript_and_an_action_item_becomes_a_task() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let bot = row.bot.id.clone();

    // What cannot be saved is refused with a reason.
    for (body, why) in [
        (json!({ "title": "  ", "transcript": "x" }), "title"),
        (json!({ "title": "A", "transcript": " \n " }), "transcript"),
        (json!({ "title": "A", "transcript": "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\n" }), "transcript"),
        (json!({ "title": "A", "transcript": "x", "bot": "nope" }), "cannot write minutes"),
    ] {
        let (status, text) = create(&s, body).await;
        assert_eq!(status, 400, "{text}");
        assert!(text.contains(why), "{text}");
    }
    assert_eq!(s.http("GET", "/api/meetings/nope", None, &[]).await.0, 404);

    // A VTT file's text is cleaned; the minutes are written by the bot in a chat of the meeting's own.
    let held = server::now_ms() - 86_400_000;
    let (status, text) = create(&s, json!({ "title": "Haftalık toplantı", "heldAt": held, "bot": bot, "transcript": VTT })).await;
    assert_eq!(status, 200, "{text}");
    let started: Meeting = serde_json::from_str(&text).unwrap();
    assert_eq!((started.status, started.held_at, started.bot.as_deref()), (MeetingStatus::Writing, held, Some(bot.as_str())));
    assert_eq!(started.transcript.as_deref(), Some("Ayşe: Cuma günü teslim ediyoruz.\nAli: Kestane fiyatları arttı."));
    let (status, text) = s.http("POST", &format!("/api/meetings/{}/minutes", started.id), None, &[]).await;
    assert_eq!(status, 400, "writing them twice at once is refused: {text}");
    assert!(text.contains("being written"), "{text}");

    let m = until_written(&s, &started.id).await;
    assert_eq!(m.status, MeetingStatus::Ready, "{:?}", m.error);
    let minutes = m.minutes.clone().unwrap();
    assert_eq!(minutes.summary, "The team met and agreed to ship on Friday.");
    assert_eq!(minutes.decisions, ["Ship on Friday"]);
    assert_eq!(minutes.questions, ["Who pays for the trip?"]);
    assert_eq!((minutes.actions[0].owner.as_str(), minutes.actions[0].due.as_deref()), ("Ayşe", Some("2026-12-10")));
    assert_eq!(minutes.actions[1].due, None);

    // What was decided is kept in one note about the person, for every bot of theirs.
    let decided = async || {
        for _ in 0..200 {
            let notes: Vec<String> = sqlx::query_scalar("SELECT text FROM notes WHERE owner = ? AND bot IS NULL AND text LIKE 'Decided in the meeting%'")
                .bind(&row.owner)
                .fetch_all(&s.app.hub.read)
                .await
                .unwrap();
            if !notes.is_empty() {
                return notes;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        Vec::new()
    };
    let day = jiff::Timestamp::from_millisecond(held).unwrap().strftime("%Y-%m-%d").to_string();
    assert_eq!(decided().await, [format!("Decided in the meeting \"Haftalık toplantı\" on {day}: Ship on Friday")]);

    // The list carries minutes but not transcripts; the chat is the meeting's, apart from the person's own.
    let (_, body) = s.http("GET", "/api/meetings", None, &[]).await;
    assert!(!body.contains("transcript"), "{body}");
    let list: Meetings = serde_json::from_str(&body).unwrap();
    assert_eq!(list.meetings.len(), 1);
    let (_, body) = s.http("GET", "/api/state", None, &[]).await;
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    let minutes_chat = state.chats.iter().find(|c| c.meeting.as_deref() == Some(started.id.as_str())).expect("the meeting's chat");
    assert_eq!(Some(minutes_chat.id.clone()), m.chat);
    assert!(state.chats.iter().filter(|c| c.meeting.is_none()).count() >= 1);

    // One action turns the first item into a task, once; all turns the rest.
    assert!(tasks(&s).await.is_empty());
    let post = |actions: Value| json!({ "actions": actions }).to_string();
    let (status, body) = s.http("POST", &format!("/api/meetings/{}/tasks", m.id), Some(&post(json!([0]))), &[]).await;
    assert_eq!(status, 200, "{body}");
    let after: Meeting = serde_json::from_str(&body).unwrap();
    let first = &after.minutes.as_ref().unwrap().actions[0];
    assert!(first.task.is_some() && first.task_number.is_some());
    assert!(after.minutes.as_ref().unwrap().actions[1].task.is_none());
    let board = tasks(&s).await;
    assert_eq!(board.len(), 1);
    assert_eq!((board[0].title.as_str(), board[0].bot.clone(), board[0].status), ("Send the offer", None, protocol::TaskStatus::Todo));
    assert!(board[0].description.contains("Haftalık toplantı") && board[0].description.contains("Ayşe") && board[0].description.contains("2026-12-10"), "{}", board[0].description);
    s.http("POST", &format!("/api/meetings/{}/tasks", m.id), Some(&post(json!([0]))), &[]).await;
    assert_eq!(tasks(&s).await.len(), 1, "the same item is not made a task twice");
    let (_, body) = s.http("POST", &format!("/api/meetings/{}/tasks", m.id), Some("{}"), &[]).await;
    let all: Meeting = serde_json::from_str(&body).unwrap();
    assert!(all.minutes.unwrap().actions.iter().all(|a| a.task.is_some()));
    assert_eq!(tasks(&s).await.len(), 2);
    // A task taken off the board is no longer the item's.
    assert_eq!(s.http("DELETE", &format!("/api/tasks/{}", board[0].id), None, &[]).await.0, 204);
    assert!(get(&s, &m.id).await.minutes.unwrap().actions[0].task.is_none());

    // The bots find what was said, with the minutes; another bot of the person too.
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: bot.clone(), person: row.owner.clone() });
    let found = call(&s, &key, "meetings_search", json!({ "query": "KESTANE FIYATLARI" })).await;
    assert!(found.contains("Haftalık toplantı") && found.contains("Said: Ali: Kestane fiyatları arttı."), "{found}");
    assert!(found.contains("Summary: The team met") && found.contains("Send the offer (Ayşe), due 2026-12-10"), "{found}");
    assert_eq!(call(&s, &key, "meetings_search", json!({ "query": "zürafa" })).await, "No meetings match.");
    // Words of the minutes are found as well as the transcript's.
    assert!(call(&s, &key, "meetings_search", json!({ "query": "trip" })).await.contains(&m.id));

    // Writing the minutes again is allowed once they are written.
    let (status, body) = s.http("POST", &format!("/api/meetings/{}/minutes", m.id), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(until_written(&s, &m.id).await.status, MeetingStatus::Ready);
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert_eq!(decided().await.len(), 1, "minutes written again change the note rather than add one");

    // Deleting the meeting takes its chat and its search row with it.
    assert_eq!(s.http("DELETE", &format!("/api/meetings/{}", m.id), None, &[]).await.0, 204);
    assert_eq!(s.http("GET", &format!("/api/meetings/{}", m.id), None, &[]).await.0, 404);
    assert_eq!(s.http("DELETE", &format!("/api/meetings/{}", m.id), None, &[]).await.0, 404);
    let (_, body) = s.http("GET", "/api/state", None, &[]).await;
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    assert!(state.chats.iter().all(|c| c.meeting.is_none()));
    assert_eq!(call(&s, &key, "meetings_search", json!({ "query": "kestane" })).await, "No meetings match.");
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notes WHERE owner = ? AND text LIKE 'Decided in the meeting%'").bind(&row.owner).fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(left, 0, "what the meeting decided goes with it");
    s.shutdown().await;
}

#[tokio::test]
async fn an_answer_without_json_becomes_the_summary_and_a_failed_turn_can_be_tried_again() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let _ = s.chat().await;

    // The bot answers in plain words (the script echoes the request back): kept as the summary.
    let (status, text) = create(&s, json!({ "title": "Düz", "transcript": "Ali: kısa bir konuşma [plain]" })).await;
    assert_eq!(status, 200, "{text}");
    let id = serde_json::from_str::<Meeting>(&text).unwrap().id;
    let m = until_written(&s, &id).await;
    assert_eq!(m.status, MeetingStatus::Ready, "{:?}", m.error);
    let minutes = m.minutes.unwrap();
    assert!(minutes.summary.starts_with("You wrote: Write the minutes"), "{}", minutes.summary);
    assert!(minutes.actions.is_empty());

    // A turn that ends failed leaves the meeting failed, with the reason; it can be written again.
    let (_, text) = create(&s, json!({ "title": "Bozuk", "transcript": "Ali: this will fail" })).await;
    let id = serde_json::from_str::<Meeting>(&text).unwrap().id;
    let m = until_written(&s, &id).await;
    assert_eq!(m.status, MeetingStatus::Failed);
    assert!(m.error.unwrap().contains("The script was asked to fail"), "failed meetings say why");
    assert!(m.minutes.is_none());
    let (status, body) = s.http("POST", &format!("/api/meetings/{id}/minutes", ), None, &[]).await;
    assert_eq!(status, 200, "{body}");

    // A paused bot writes nothing: the meeting is refused rather than left waiting.
    let bot = s.app.hub.chat(&s.chat().await).await.unwrap().unwrap().bot.id;
    s.http("PATCH", &format!("/api/bots/{bot}"), Some(r#"{"paused":true}"#), &[]).await;
    let (status, text) = create(&s, json!({ "title": "Beklet", "transcript": "x", "bot": bot })).await;
    assert_eq!(status, 400, "{text}");
    s.shutdown().await;
}
