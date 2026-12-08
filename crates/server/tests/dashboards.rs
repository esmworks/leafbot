//! Dashboards: a bot puts tiles on named dashboards that read its tables; the server works the values out and the
//! person sees them, and drops a dashboard (its tables stay).
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Dashboards, TileShow};
use serde_json::{Value, json};

async fn call(s: &Server, key: &str, tool: &str, args: Value) -> (bool, String) {
    let auth = format!("Bearer {key}");
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{text}");
    let r: Value = serde_json::from_str(&text).unwrap();
    (r["result"]["isError"] == true, r["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned())
}

async fn ok(s: &Server, key: &str, tool: &str, args: Value) -> String {
    let (error, text) = call(s, key, tool, args).await;
    assert!(!error, "{tool}: {text}");
    text
}

async fn refused(s: &Server, key: &str, tool: &str, args: Value) -> String {
    let (error, text) = call(s, key, tool, args).await;
    assert!(error, "{tool} should be refused: {text}");
    text
}

async fn shown(s: &Server) -> Dashboards {
    let (status, body) = s.http("GET", "/api/dashboards", None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[tokio::test]
async fn tiles_are_worked_out_by_the_server_and_kept_by_title_on_a_named_dashboard() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let k = key.as_str();

    // Tiles need a table to read.
    refused(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "x", "table": "Sales", "show": "number" })).await;
    ok(
        &s,
        k,
        "table_define",
        json!({ "name": "Sales", "columns": [
            { "name": "Item", "kind": "choice", "options": ["nuts", "honey"] }, { "name": "Amount", "kind": "number" }, { "name": "Day", "kind": "date" } ] }),
    )
    .await;
    let today = {
        let ts = jiff::Timestamp::from_second(server::now_ms() / 1000).unwrap();
        jiff::tz::TimeZone::UTC.to_datetime(ts).date().to_string()
    };
    ok(
        &s,
        k,
        "row_add",
        json!({ "table": "Sales", "rows": [
            { "Item": "nuts", "Amount": 100, "Day": today }, { "Item": "nuts", "Amount": 50, "Day": "2020-01-05" },
            { "Item": "honey", "Amount": 30, "Day": "2020-02-01" } ] }),
    )
    .await;

    let added = ok(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Total", "table": "sales", "show": "number", "aggregate": "sum", "column": "Amount", "goal": 500 })).await;
    assert!(added.starts_with("Added") && added.contains("\"value\":180"), "{added}");
    ok(&s, k, "dashboard_tile_set", json!({ "dashboard": "sales", "title": "This month", "table": "Sales", "show": "number", "aggregate": "sum", "column": "Amount", "period": { "column": "Day", "span": "month" } })).await;
    ok(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "By item", "table": "Sales", "show": "bar", "group_by": "Item", "aggregate": "sum", "column": "Amount" })).await;
    ok(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Per year", "table": "Sales", "show": "bar", "group_by": "Day", "bucket": "month" })).await;
    ok(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Latest", "table": "Sales", "show": "rows", "columns": ["Item", "Amount"], "limit": 2 })).await;
    // The same title replaces; it does not add.
    let replaced = ok(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "TOTAL", "table": "Sales", "show": "number" })).await;
    assert!(replaced.starts_with("Replaced") && replaced.contains("\"value\":3"), "{replaced}");

    // What does not fit its table is refused and keeps nothing.
    refused(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Bad", "table": "Sales", "show": "number", "aggregate": "sum", "column": "Item" })).await;
    refused(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Bad", "table": "Sales", "show": "bar" })).await;
    refused(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Bad", "table": "Nope", "show": "number" })).await;
    refused(&s, k, "dashboard_tile_set", json!({ "dashboard": "Sales", "title": "Bad", "table": "Sales", "show": "pie" })).await;

    let listed: Value = serde_json::from_str(&ok(&s, k, "dashboards_read", json!({})).await).unwrap();
    assert_eq!(listed["dashboards"].as_array().unwrap().len(), 1, "Sales and sales are one dashboard");
    assert_eq!(listed["dashboards"][0]["tiles"].as_array().unwrap().len(), 5);
    let read: Value = serde_json::from_str(&ok(&s, k, "dashboards_read", json!({ "dashboard": "SALES" })).await).unwrap();
    assert_eq!(read["tiles"][1]["value"], 100.0, "this month's sum");

    // The person's route has the same values, worked out now.
    let d = shown(&s).await;
    assert_eq!(d.dashboards.len(), 1);
    let tiles = &d.dashboards[0].tiles;
    assert_eq!(tiles.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), vec!["TOTAL", "This month", "By item", "Per year", "Latest"]);
    assert_eq!((tiles[0].value, tiles[0].goal), (Some(3.0), None));
    assert_eq!(tiles[2].show, TileShow::Bar);
    assert_eq!(tiles[2].bars.iter().map(|b| (b.label.as_str(), b.value)).collect::<Vec<_>>(), vec![("nuts", 150.0), ("honey", 30.0)]);
    assert_eq!(tiles[3].bars.len(), 3, "a month each: two in 2020 and this one");
    assert_eq!(tiles[3].bars[0].label, "2020-01");
    assert_eq!(tiles[4].rows, vec![vec!["honey".to_owned(), "30".to_owned()], vec!["nuts".to_owned(), "50".to_owned()]], "the last added first");
    row_added_shows_at_once(&s, k, &d.dashboards[0].id).await;

    // Removing a tile.
    refused(&s, k, "dashboard_tile_remove", json!({ "dashboard": "Sales", "title": "Nope" })).await;
    refused(&s, k, "dashboard_tile_remove", json!({ "dashboard": "Nope", "title": "Latest" })).await;
    ok(&s, k, "dashboard_tile_remove", json!({ "dashboard": "Sales", "title": "latest" })).await;
    assert_eq!(shown(&s).await.dashboards[0].tiles.len(), 4);

    // A table dropped by the person leaves its tiles empty, marked; the dashboard stays.
    let (_, body) = s.http("GET", &format!("/api/bots/{}/tables", row.bot.id), None, &[]).await;
    let table = serde_json::from_str::<protocol::BotTables>(&body).unwrap().tables[0].id.clone();
    assert_eq!(s.http("DELETE", &format!("/api/tables/{table}"), None, &[]).await.0, 204);
    let d = shown(&s).await;
    assert!(d.dashboards[0].tiles.iter().all(|t| t.missing && t.value.is_none() && t.bars.is_empty()));

    // The person drops the dashboard; only the owner can.
    let id = d.dashboards[0].id.clone();
    assert_eq!(s.http("DELETE", &format!("/api/dashboards/{id}"), None, &[("Authorization", "Bearer nope")]).await.0, 401);
    assert_eq!(s.http("DELETE", &format!("/api/dashboards/{id}"), None, &[]).await.0, 204);
    assert_eq!(s.http("DELETE", &format!("/api/dashboards/{id}"), None, &[]).await.0, 404);
    assert!(shown(&s).await.dashboards.is_empty());
    s.shutdown().await;
}

/// A row added after a tile was set shows in the next read: nothing of a tile is stored but what it reads.
async fn row_added_shows_at_once(s: &Server, key: &str, _dashboard: &str) {
    ok(s, key, "row_add", json!({ "table": "Sales", "rows": [{ "Item": "honey", "Amount": 7 }] })).await;
    assert_eq!(shown(s).await.dashboards[0].tiles[0].value, Some(4.0));
}

#[tokio::test]
async fn a_bot_sees_only_its_own_dashboards() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let other = s.app.hub.create_bot(&row.owner, &protocol::CreateBot { name: "Ada".into(), ..Default::default() }, "script").await.unwrap();
    let other_key = s.app.mcp_keys.issue(server::mcp::Caller { chat: other.chat.id.clone(), bot: other.bot.id.clone(), person: row.owner.clone() });
    for k in [&key, &other_key] {
        ok(&s, k, "table_define", json!({ "name": "T", "columns": [{ "name": "A", "kind": "number" }] })).await;
    }
    ok(&s, &key, "dashboard_tile_set", json!({ "dashboard": "Board", "title": "Rows", "table": "T", "show": "number" })).await;
    let text = refused(&s, &other_key, "dashboards_read", json!({ "dashboard": "Board" })).await;
    assert!(text.contains("no dashboard"), "{text}");
    refused(&s, &other_key, "dashboard_tile_remove", json!({ "dashboard": "Board", "title": "Rows" })).await;
    // Its own dashboard of the same name is another one.
    ok(&s, &other_key, "dashboard_tile_set", json!({ "dashboard": "Board", "title": "Rows", "table": "T", "show": "number" })).await;
    assert_eq!(shown(&s).await.dashboards.len(), 2);
    s.shutdown().await;
}
