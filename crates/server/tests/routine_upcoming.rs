//! The days ahead of the person's routines, as a calendar reads them.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Routine, UpcomingRuns};
use serde_json::{Value, json};

async fn make(s: &Server, bot: &str, name: &str, schedule: Value) -> Routine {
    let body = json!({ "name": name, "prompt": "Yaz.", "schedule": schedule, "timezone": "Europe/Istanbul" }).to_string();
    let (status, body) = s.http("POST", &format!("/api/bots/{bot}/routines"), Some(&body), &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[tokio::test]
async fn the_days_ahead_show_each_time_a_routine_will_run() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let daily = make(&s, &bot, "Sabah", json!({ "type": "daily", "time": "09:00" })).await;
    let often = make(&s, &bot, "Sık", json!({ "type": "interval", "minutes": 5 })).await;
    let off = make(&s, &bot, "Kapalı", json!({ "type": "daily", "time": "10:00" })).await;
    assert_eq!(s.http("PATCH", &format!("/api/routines/{}", off.id), Some(r#"{"enabled":false}"#), &[]).await.0, 200);

    let (status, body) = s.http("GET", "/api/routines/upcoming?days=3", None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let ahead: UpcomingRuns = serde_json::from_str(&body).unwrap();
    let of = |id: &str| ahead.runs.iter().filter(|r| r.routine == id).map(|r| r.at).collect::<Vec<_>>();
    let mornings = of(&daily.id);
    assert_eq!(mornings.len(), 3, "{mornings:?}");
    assert!(mornings.windows(2).all(|w| w[1] - w[0] == 86_400_000), "a day apart: {mornings:?}");
    assert_eq!(of(&often.id).len(), 24, "one that runs often fills no list");
    assert_eq!(ahead.more, vec![often.id.clone()]);
    assert!(of(&off.id).is_empty(), "a routine switched off does not run");
    assert!(ahead.runs.windows(2).all(|w| w[0].at <= w[1].at), "the soonest first");

    s.shutdown().await;
}
