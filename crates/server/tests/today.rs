//! The person's day: what bots wait on them for, what each bot did and how their routines ran, from the time the
//! app gives; another person sees none of it.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{CardState, RoutineRun, RunStatus, ServerMsg, Today};
use serde_json::{Value, json};
use sha2::Digest;
use std::time::Duration;

async fn today(s: &Server, since: i64, key: Option<&str>) -> Today {
    let path = format!("/api/today?since={since}");
    let (status, body) = match key {
        None => s.http("GET", &path, None, &[]).await,
        Some(key) => s.http("GET", &path, None, &[("Authorization", &format!("Bearer {key}"))]).await,
    };
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

/// A second person, signed in with a device session of their own.
async fn another_person(s: &Server, data: &std::path::Path) -> String {
    s.app.hub.add_imported_person("p-ada", "Ada", 0, None).await.unwrap();
    let hash: String = sha2::Sha256::digest(b"ada-secret").iter().map(|b| format!("{b:02x}")).collect();
    let mut conn = connection(data).await;
    sqlx::query("INSERT INTO device_sessions (id, person, secret_hash, device, created_at, last_seen_at) VALUES ('d-ada', 'p-ada', ?, 'Mac', 0, 0)")
        .bind(hash)
        .execute(&mut conn)
        .await
        .unwrap();
    "d-ada.ada-secret".into()
}

async fn connection(data: &std::path::Path) -> sqlx::SqliteConnection {
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(data.join("openrustbot.sqlite"));
    <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await.unwrap()
}

async fn routine(s: &Server, bot: &str, name: &str) -> protocol::Routine {
    let body = json!({ "name": name, "prompt": "check", "schedule": { "type": "interval", "minutes": 30 }, "timezone": "UTC" });
    let (status, body) = s.http("POST", &format!("/api/bots/{bot}/routines"), Some(&body.to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[tokio::test]
async fn the_day_shows_what_waits_what_bots_did_and_how_routines_ran_to_its_person_only() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let start = server::now_ms();
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let bot = row.bot.id.clone();
    let mut feed = s.connect(None).await;

    // A turn that ended today.
    s.send(&chat, "t1", "merhaba").await;
    feed.until_bot_message().await;

    // A routine run by hand, and another whose last run failed.
    let ran = routine(&s, &bot, "Rapor").await;
    let (status, body) = s.http("POST", &format!("/api/routines/{}/run", ran.id), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let run: RoutineRun = serde_json::from_str(&body).unwrap();
    for _ in 0..500 {
        let (_, body) = s.http("GET", &format!("/api/routines/{}/runs", ran.id), None, &[]).await;
        let runs = serde_json::from_str::<protocol::RoutineRuns>(&body).unwrap().runs;
        if runs.iter().any(|r| r.id == run.id && r.status != RunStatus::Running) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let broken = routine(&s, &bot, "Bozuk").await;
    sqlx::query("INSERT INTO routine_runs (id, routine, slot, started_at, ended_at, status, reason) VALUES ('old-run', ?, 1, 1, 2, 'failed', 'x')")
        .bind(&broken.id)
        .execute(&mut connection(dir.path()).await)
        .await
        .unwrap();

    // A question a bot waits on, in a turn still running.
    let turn = s.app.hub.start_turn(&row).await.unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: bot.clone(), person: row.owner.clone() });
    let url = format!("http://{}/mcp", s.addr);
    let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "ask_user", "arguments": { "questions": [{ "question": "Hangi gün?" }] } } });
    let asked = tokio::spawn(async move { reqwest::Client::new().post(url).bearer_auth(key).json(&ask).send().await.unwrap().json::<Value>().await });
    let card = loop {
        if let ServerMsg::Card { card, .. } = feed.next().await
            && card.state == CardState::Pending
        {
            break *card;
        }
    };
    assert_eq!(card.turn, turn);

    let day = today(&s, start, None).await;
    assert_eq!(day.waiting.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), vec![card.id.as_str()]);
    assert_eq!(day.bots.len(), 1, "{:?}", day.bots);
    assert!(day.bots[0].bot == bot && day.bots[0].turns >= 1 && day.bots[0].failed == 0, "{:?}", day.bots);
    assert_eq!(day.runs.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec![run.id.as_str()], "the old failed run is not today's");
    assert_eq!(day.failing, vec![broken.id.clone()]);

    // From a later time, only what waits now and what failed last stay.
    let later = today(&s, server::now_ms() + 60_000, None).await;
    assert!(later.bots.is_empty() && later.runs.is_empty(), "{later:?}");
    assert_eq!((later.waiting.len(), later.failing.len()), (1, 1));

    // A routine switched off no longer waits on the person.
    let (status, body) = s.http("PATCH", &format!("/api/routines/{}", broken.id), Some(r#"{"enabled":false}"#), &[]).await;
    assert_eq!(status, 200, "{body}");
    assert!(today(&s, start, None).await.failing.is_empty());

    // Another person sees none of it.
    let ada = another_person(&s, dir.path()).await;
    assert_eq!(today(&s, 0, Some(&ada)).await, Today::default());

    // Answered, it no longer waits and counts for the week.
    assert_eq!(today(&s, start, None).await.week.cards_answered, 0);
    let answer = json!({ "values": [{ "id": "q1", "values": ["Pazartesi"] }] }).to_string();
    let (status, body) = s.http("POST", &format!("/api/cards/{}/answer", card.id), Some(&answer), &[]).await;
    assert_eq!(status, 200, "{body}");
    let day = today(&s, start, None).await;
    assert!(day.waiting.is_empty());
    assert_eq!(day.week.cards_answered, 1);
    asked.await.unwrap().unwrap();
    s.app.hub.end_turn(&chat, &engine::End::Done).await.unwrap();
    s.shutdown().await;
}
