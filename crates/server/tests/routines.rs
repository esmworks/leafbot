//! Routines: saved with a checked schedule, run at their time or by hand in a chat of their own, skipped rather
//! than piled up, and set up by an agent from its chat.

mod common;

use common::*;
use protocol::{Routine, RoutineRun, RunStatus};
use serde_json::{Value, json};
use std::time::Duration;

async fn runs(s: &Server, routine: &str) -> Vec<RoutineRun> {
    let (status, body) = s.http("GET", &format!("/api/routines/{routine}/runs"), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str::<protocol::RoutineRuns>(&body).unwrap().runs
}

async fn until_ended(s: &Server, routine: &str, run: &str) -> RoutineRun {
    for _ in 0..1000 {
        if let Some(r) = runs(s, routine).await.into_iter().find(|r| r.id == run && r.status != RunStatus::Running) {
            return r;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the run did not end");
}

async fn routine(s: &Server, id: &str) -> Routine {
    s.app.routines_changed.notify_one();
    server::routines::get(&s.app, id).await.unwrap().unwrap().1
}

/// Moves a routine's next run, as a server that was off finds it; through a connection of its own.
async fn set_next(dir: &std::path::Path, id: &str, at: i64) {
    use sqlx::Connection;
    let mut conn = sqlx::SqliteConnection::connect(&format!("sqlite://{}", dir.join("openrustbot.sqlite").display())).await.unwrap();
    sqlx::query("UPDATE routines SET next_run_at = ? WHERE id = ?").bind(at).bind(id).execute(&mut conn).await.unwrap();
}

#[tokio::test]
async fn routines_are_checked_switched_and_run_by_hand() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let path = format!("/api/bots/{bot}/routines");
    let make = |schedule: Value, tz: &str| json!({ "name": "Sabah özeti", "prompt": "Günün özetini yaz.", "schedule": schedule, "timezone": tz }).to_string();

    for (schedule, tz, why) in [
        (json!({ "type": "daily", "time": "9:00" }), "Europe/Istanbul", "HH:MM"),
        (json!({ "type": "interval", "minutes": 1 }), "Europe/Istanbul", "5 minutes"),
        (json!({ "type": "cron", "expr": "* * * * *" }), "Europe/Istanbul", "at most every 5"),
        (json!({ "type": "daily", "time": "09:00" }), "Mars/Base", "not a time zone"),
        (json!({ "type": "yearly" }), "UTC", "cannot run on this server"),
    ] {
        let (status, body) = s.http("POST", &path, Some(&make(schedule, tz)), &[]).await;
        assert_eq!(status, 400, "{body}");
        assert!(body.contains(why), "{body}");
    }
    assert_eq!(s.http("POST", "/api/bots/nope/routines", Some(&make(json!({ "type": "daily", "time": "09:00" }), "UTC")), &[]).await.0, 404);

    let (status, body) = s.http("POST", &path, Some(&make(json!({ "type": "daily", "time": "09:00" }), "Europe/Istanbul")), &[]).await;
    assert_eq!(status, 200, "{body}");
    let r: Routine = serde_json::from_str(&body).unwrap();
    let next = r.next_run_at.unwrap();
    assert!(next > server::now_ms() && next - server::now_ms() <= 24 * 3_600_000);
    // 09:00 in Istanbul is 06:00 UTC.
    assert_eq!(next % 86_400_000, 6 * 3_600_000);
    let (_, body) = s.http("GET", "/api/state", None, &[]).await;
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    assert_eq!(state.routines, vec![r.clone()]);
    let own_chat = state.chats.iter().find(|c| c.id == r.chat).unwrap();
    assert_eq!((own_chat.title.as_str(), own_chat.routine.as_deref()), ("Sabah özeti", Some(r.id.as_str())));

    let (_, body) = s.http("PATCH", &format!("/api/routines/{}", r.id), Some(r#"{"enabled":false}"#), &[]).await;
    let off: Routine = serde_json::from_str(&body).unwrap();
    assert_eq!((off.enabled, off.next_run_at), (false, None));
    let (_, body) = s.http("PATCH", &format!("/api/routines/{}", r.id), Some(r#"{"enabled":true,"schedule":{"type":"weekly","days":[1],"time":"08:30"}}"#), &[]).await;
    let on: Routine = serde_json::from_str(&body).unwrap();
    assert!(on.enabled && on.next_run_at.is_some(), "{body}");
    let (status, body) = s.http("PATCH", &format!("/api/routines/{}", r.id), Some(r#"{"timezone":"Nowhere"}"#), &[]).await;
    assert_eq!(status, 400, "{body}");

    // Run now: the prompt shows in the routine's chat, the bot answers, the run records how it ended.
    let (status, body) = s.http("POST", &format!("/api/routines/{}/run", r.id), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let run: RoutineRun = serde_json::from_str(&body).unwrap();
    assert_eq!((run.status, run.slot), (RunStatus::Running, None));
    let ended = until_ended(&s, &r.id, &run.id).await;
    assert_eq!(ended.status, RunStatus::Done, "{ended:?}");
    let texts: Vec<(String, String)> = sqlx::query_as("SELECT author_kind, text FROM messages WHERE chat = ? ORDER BY created_at")
        .bind(&r.chat)
        .fetch_all(&s.app.hub.read)
        .await
        .unwrap();
    assert_eq!(texts[0], ("person".into(), "Günün özetini yaz.".into()));
    assert!(texts[1].1.contains("This is a run of your routine \"Sabah özeti\"") && texts[1].1.contains("Günün özetini yaz."), "{texts:?}");
    let message: String = sqlx::query_scalar("SELECT id FROM messages WHERE chat = ? AND author_kind = 'bot'").bind(&r.chat).fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(ended.message.as_deref(), Some(message.as_str()));

    assert_eq!(s.http("DELETE", &format!("/api/routines/{}", r.id), None, &[]).await.0, 204);
    assert_eq!(s.http("GET", &format!("/api/routines/{}/runs", r.id), None, &[]).await.0, 404);
    s.shutdown().await;
}

#[tokio::test]
async fn the_scheduler_runs_each_slot_once_and_skips_rather_than_piles_up() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let body = json!({ "name": "Nöbet", "prompt": "slow check", "schedule": { "type": "interval", "minutes": 30 }, "timezone": "UTC" });
    let (_, body) = s.http("POST", &format!("/api/bots/{bot}/routines"), Some(&body.to_string()), &[]).await;
    let r: Routine = serde_json::from_str(&body).unwrap();
    let slot = r.next_run_at.unwrap();

    // Nothing is due before its time.
    server::routines::tick(&s.app, slot - 1).await.unwrap();
    assert!(runs(&s, &r.id).await.is_empty());
    // At its time it runs, once, and the next slot is one interval on.
    server::routines::tick(&s.app, slot).await.unwrap();
    server::routines::tick(&s.app, slot).await.unwrap();
    let first = runs(&s, &r.id).await;
    assert_eq!(first.len(), 1);
    assert_eq!((first[0].slot, first[0].status), (Some(slot), RunStatus::Running));
    let after = routine(&s, &r.id).await;
    assert_eq!((after.last_run_at, after.next_run_at), (Some(slot), Some(slot + 30 * 60_000)));

    // The next slot comes while that run still goes: skipped, not queued.
    server::routines::tick(&s.app, slot + 30 * 60_000).await.unwrap();
    let list = runs(&s, &r.id).await;
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].status, RunStatus::Skipped);
    assert!(list[0].reason.as_deref().unwrap().contains("still going"));
    let (status, body) = s.http("POST", &format!("/api/routines/{}/run", r.id), None, &[]).await;
    assert!(status == 400 && body.contains("still going"), "{body}");
    // Stopping the chat stops the run.
    s.http("POST", &format!("/api/chats/{}/stop", r.chat), None, &[]).await;
    assert_eq!(until_ended(&s, &r.id, &first[0].id).await.status, RunStatus::Stopped);

    // The server was off for hours: the missed slot is recorded as skipped and the schedule goes on from now.
    let now = server::now_ms();
    set_next(dir.path(), &r.id, now - 3 * 3_600_000).await;
    server::routines::tick(&s.app, now).await.unwrap();
    let list = runs(&s, &r.id).await;
    assert!(list[0].status == RunStatus::Skipped && list[0].reason.as_deref().unwrap().contains("server was off"), "{list:?}");
    let next = routine(&s, &r.id).await.next_run_at.unwrap();
    assert!(next > now && next <= now + 30 * 60_000);

    // A schedule this version does not know (brought over from elsewhere) is listed and never runs.
    {
        use sqlx::Connection;
        let mut conn = sqlx::SqliteConnection::connect(&format!("sqlite://{}", dir.path().join("openrustbot.sqlite").display())).await.unwrap();
        sqlx::query(r#"UPDATE routines SET schedule = '{"type":"once","date":"2027-01-01","time":"09:00"}' WHERE id = ?"#)
            .bind(&r.id)
            .execute(&mut conn)
            .await
            .unwrap();
    }
    let (status, body) = s.http("GET", "/api/state", None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    assert_eq!(state.routines[0].schedule, protocol::Schedule::Unknown);
    let (status, body) = s.http("PATCH", &format!("/api/routines/{}", r.id), Some(r#"{"enabled":false}"#), &[]).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = s.http("PATCH", &format!("/api/routines/{}", r.id), Some(r#"{"enabled":true}"#), &[]).await;
    assert!(status == 400 && body.contains("cannot run on this server"), "{body}");

    // A run the server left running when it stopped is closed at the next start.
    let (_, body) = s.http("POST", &format!("/api/routines/{}/run", r.id), None, &[]).await;
    let left: RoutineRun = serde_json::from_str(&body).unwrap();
    assert_eq!(server::routines::close_leftover_runs(&s.app.hub).await.unwrap(), 1);
    let closed = runs(&s, &r.id).await.into_iter().find(|x| x.id == left.id).unwrap();
    assert_eq!(closed.status, RunStatus::Failed);
    s.shutdown().await;
}

#[tokio::test]
async fn an_agent_sets_up_lists_and_deletes_its_routines() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let call = async |tool: &str, args: Value| {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
        let auth = format!("Bearer {key}");
        let (_, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &auth)]).await;
        let r: Value = serde_json::from_str(&text).unwrap();
        (r["result"]["isError"] == true, r["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned())
    };

    let (failed, said) = call("routine_create", json!({ "name": "Rapor", "prompt": "Haftalık raporu yaz.", "schedule": { "type": "weekdays", "time": "09:00" } })).await;
    assert!(!failed, "{said}");
    assert!(said.contains("Monday to Friday at 09:00 in UTC"), "{said}");
    let (failed, said) = call("routine_create", json!({ "name": "x", "prompt": "y", "schedule": { "type": "daily", "time": "25:00" } })).await;
    assert!(failed && said.contains("not a time"), "{said}");
    let (failed, said) = call("routine_create", json!({ "name": "x", "prompt": "y", "schedule": "every day" })).await;
    assert!(failed && said.contains("not one of the kinds"), "{said}");
    let (_, list) = call("routines_list", json!({})).await;
    assert!(list.contains("Rapor (id") && list.contains("next "), "{list}");
    let id = list.split("(id ").nth(1).unwrap().split(')').next().unwrap().to_owned();
    let (failed, said) = call("routine_delete", json!({ "id": id })).await;
    assert!(!failed, "{said}");
    assert_eq!(call("routines_list", json!({})).await.1, "You have no routines.");
    s.shutdown().await;
}
