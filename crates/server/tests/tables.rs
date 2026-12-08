//! Tables: a bot defines typed tables and reads, adds, changes and deletes rows with MCP tools; it reaches only its own
//! tables, and the person sees them and may delete one.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{BotTables, ColumnKind, TableRows};
use serde_json::{Value, json};
use sha2::Digest;

pub async fn tool_names(s: &Server, key: &str) -> Vec<String> {
    let auth = format!("Bearer {key}");
    let (_, r) = s.http("POST", "/mcp", Some(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string()), &[("Authorization", &auth)]).await;
    let r: Value = serde_json::from_str(&r).unwrap();
    r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_owned()).collect()
}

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

async fn another_person(s: &Server, data: &std::path::Path) -> String {
    s.app.hub.add_imported_person("p-ada", "Ada", 0, None).await.unwrap();
    let hash: String = sha2::Sha256::digest(b"ada-secret").iter().map(|b| format!("{b:02x}")).collect();
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(data.join("openrustbot.sqlite"));
    let mut conn = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await.unwrap();
    sqlx::query("INSERT INTO device_sessions (id, person, secret_hash, device, created_at, last_seen_at) VALUES ('d-ada', 'p-ada', ?, 'Mac', 0, 0)")
        .bind(hash)
        .execute(&mut conn)
        .await
        .unwrap();
    "d-ada.ada-secret".into()
}

pub struct Bots {
    pub bot: String,
    pub key: String,
    pub other: String,
    pub other_key: String,
}

/// A bot with a key, and another bot of the same person with its own.
pub async fn two_bots(s: &Server) -> Bots {
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let other = s.app.hub.create_bot(&row.owner, &protocol::CreateBot { name: "Ada".into(), ..Default::default() }, "script").await.unwrap();
    let other_key = s.app.mcp_keys.issue(server::mcp::Caller { chat: other.chat.id.clone(), bot: other.bot.id.clone(), person: row.owner.clone() });
    Bots { bot: row.bot.id, key, other: other.bot.id, other_key }
}

#[tokio::test]
async fn a_bot_without_a_table_is_offered_only_the_tool_that_makes_one() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let b = two_bots(&s).await;
    let names = tool_names(&s, &b.key).await;
    assert!(names.contains(&"table_define".to_owned()));
    for gated in ["table_rows", "row_add", "row_update", "row_delete", "dashboards_read", "dashboard_tile_set", "dashboard_tile_remove"] {
        assert!(!names.iter().any(|n| n == gated), "{gated} is not offered yet");
    }
    assert!(refused(&s, &b.key, "row_add", json!({ "table": "x", "rows": [{}] })).await.contains("table_define"));

    ok(&s, &b.key, "table_define", json!({ "name": "Orders", "columns": [{ "name": "Item", "kind": "text" }] })).await;
    let names = tool_names(&s, &b.key).await;
    for t in ["table_rows", "row_add", "row_update", "row_delete", "dashboards_read", "dashboard_tile_set", "dashboard_tile_remove"] {
        assert!(names.iter().any(|n| n == t), "{t} is offered once there is a table");
    }
    assert!(!names.iter().any(|n| n.contains("table_delete") || n.contains("table_drop")), "dropping a table is the person's");
    assert_eq!(tool_names(&s, &b.other_key).await.iter().filter(|n| n.starts_with("row_")).count(), 0, "the other bot still has no table");
    s.shutdown().await;
}

#[tokio::test]
async fn rows_are_checked_against_their_columns_and_read_with_a_filter_and_a_page() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let b = two_bots(&s).await;
    let k = &b.key;
    let made = ok(
        &s,
        k,
        "table_define",
        json!({ "name": "Orders", "columns": [
            { "name": "Item", "kind": "text" }, { "name": "Qty", "kind": "number" }, { "name": "Due", "kind": "date" },
            { "name": "Paid", "kind": "checkbox" }, { "name": "Status", "kind": "choice", "options": ["new", "shipped"] } ] }),
    )
    .await;
    assert!(made.starts_with("Made"), "{made}");
    refused(&s, k, "table_define", json!({ "name": "Bad", "columns": [{ "name": "X", "kind": "color" }] })).await;
    refused(&s, k, "table_define", json!({ "name": "Bad", "columns": [{ "name": "X", "kind": "choice" }] })).await;
    refused(&s, k, "table_define", json!({ "name": "Bad", "columns": [{ "name": "X" }, { "name": "x" }] })).await;

    // Wrong types are refused, naming the column, and nothing of the batch is kept.
    for (row, why) in [
        (json!({ "Qty": "many" }), "Qty"),
        (json!({ "Due": "5 Dec" }), "YYYY-MM-DD"),
        (json!({ "Due": "2026-02-30" }), "YYYY-MM-DD"),
        (json!({ "Status": "lost" }), "new, shipped"),
        (json!({ "Paid": 3 }), "true or false"),
        (json!({ "Color": "red" }), "no column"),
    ] {
        let text = refused(&s, k, "row_add", json!({ "table": "orders", "rows": [{ "Item": "ok" }, row.clone()] })).await;
        assert!(text.contains(why), "{row}: {text}");
    }
    let rows = |text: &str| -> Value { serde_json::from_str(text).unwrap() };
    assert_eq!(rows(&ok(&s, k, "table_rows", json!({ "table": "Orders" })).await)["total"], 0);

    ok(
        &s,
        k,
        "row_add",
        json!({ "table": "Orders", "rows": [
            { "Item": "Chestnuts", "Qty": 10, "Due": "2026-12-10", "Paid": true, "Status": "NEW" },
            { "Item": "Honey", "Qty": "4.5", "Due": "2026-12-01", "Paid": false, "Status": "shipped" },
            { "Item": "Walnuts", "Qty": 20, "Due": "2026-12-20" } ] }),
    )
    .await;
    let all = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders" })).await);
    assert_eq!(all["total"], 3);
    assert_eq!(all["rows"][0]["values"]["Item"], "Walnuts", "the newest first");
    assert_eq!(all["rows"][2]["values"]["Status"], "new", "a choice is kept as its option is written");
    assert_eq!(all["rows"][1]["values"]["Qty"], 4.5);

    let big = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders", "filter": [{ "column": "Qty", "op": "gte", "value": 10 }], "order_by": "Qty", "descending": true })).await);
    let items: Vec<&str> = big["rows"].as_array().unwrap().iter().map(|r| r["values"]["Item"].as_str().unwrap()).collect();
    assert_eq!(items, vec!["Walnuts", "Chestnuts"]);
    let early = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders", "filter": [{ "column": "Due", "op": "lt", "value": "2026-12-15" }] })).await);
    assert_eq!(early["total"], 2);
    let unpaid = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders", "filter": [{ "column": "Paid", "op": "empty" }] })).await);
    assert_eq!(unpaid["total"], 1);
    let nut = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders", "filter": [{ "column": "Item", "op": "contains", "value": "NUT" }] })).await);
    assert_eq!(nut["total"], 2);
    let paged = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders", "limit": 1, "offset": 1 })).await);
    assert_eq!((paged["total"].as_i64(), paged["rows"].as_array().unwrap().len(), paged["rows"][0]["values"]["Item"].as_str()), (Some(3), 1, Some("Honey")));
    refused(&s, k, "table_rows", json!({ "table": "Orders", "filter": [{ "column": "Paid", "op": "gt", "value": true }] })).await;

    // A row is changed in the columns given; null empties a cell.
    let id = all["rows"][1]["id"].as_str().unwrap().to_owned();
    ok(&s, k, "row_update", json!({ "table": "Orders", "id": id, "values": { "Qty": 5, "Status": null } })).await;
    let honey = rows(&ok(&s, k, "table_rows", json!({ "table": "Orders", "filter": [{ "column": "Item", "op": "eq", "value": "honey" }] })).await);
    assert_eq!(honey["rows"][0]["values"]["Qty"], 5.0);
    assert!(honey["rows"][0]["values"].get("Status").is_none());
    assert_eq!(honey["rows"][0]["values"]["Item"], "Honey");
    refused(&s, k, "row_update", json!({ "table": "Orders", "id": id, "values": { "Qty": "x" } })).await;
    refused(&s, k, "row_update", json!({ "table": "Orders", "id": "nope", "values": {} })).await;

    // Columns can be added but never changed.
    let more = ok(&s, k, "table_define", json!({ "name": "orders", "columns": [{ "name": "Item", "kind": "text" }, { "name": "Note", "kind": "text" }] })).await;
    assert!(more.starts_with("Kept") && more.contains("Note"), "{more}");
    refused(&s, k, "table_define", json!({ "name": "Orders", "columns": [{ "name": "Qty", "kind": "text" }] })).await;

    let removed = ok(&s, k, "row_delete", json!({ "table": "Orders", "ids": [id, "nope"] })).await;
    assert!(removed.contains("1 of 2"), "{removed}");
    assert_eq!(rows(&ok(&s, k, "table_rows", json!({ "table": "Orders" })).await)["total"], 2);

    // More than a call's worth of rows is refused whole.
    let many: Vec<Value> = (0..101).map(|i| json!({ "Item": format!("r{i}") })).collect();
    refused(&s, k, "row_add", json!({ "table": "Orders", "rows": many })).await;
    s.shutdown().await;
}

#[tokio::test]
async fn a_bot_reaches_only_its_own_tables_and_the_person_sees_and_drops_them() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let b = two_bots(&s).await;
    ok(&s, &b.key, "table_define", json!({ "name": "Notes", "columns": [{ "name": "Text", "kind": "text" }] })).await;
    ok(&s, &b.key, "row_add", json!({ "table": "Notes", "rows": [{ "Text": "one" }, { "Text": "two" }] })).await;
    // The other bot has a table of its own to be offered the group; it cannot name the first bot's.
    ok(&s, &b.other_key, "table_define", json!({ "name": "Mine", "columns": [{ "name": "A", "kind": "number" }] })).await;
    let text = refused(&s, &b.other_key, "table_rows", json!({ "table": "Notes" })).await;
    assert!(text.contains("no table Notes"), "{text}");
    refused(&s, &b.other_key, "row_add", json!({ "table": "Notes", "rows": [{ "Text": "x" }] })).await;
    // The same name is free for another bot.
    ok(&s, &b.other_key, "table_define", json!({ "name": "Notes", "columns": [{ "name": "Other", "kind": "text" }] })).await;

    let (status, body) = s.http("GET", &format!("/api/bots/{}/tables", b.bot), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let tables: BotTables = serde_json::from_str(&body).unwrap();
    assert_eq!(tables.tables.len(), 1);
    let t = &tables.tables[0];
    assert_eq!((t.name.as_str(), t.rows, t.columns[0].kind), ("Notes", 2, ColumnKind::Text));
    let (_, body) = s.http("GET", &format!("/api/tables/{}/rows?limit=1", t.id), None, &[]).await;
    let page: TableRows = serde_json::from_str(&body).unwrap();
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0].cells, vec!["two"], "newest first, a cell for each column");
    let (_, body) = s.http("GET", &format!("/api/tables/{}/rows?offset=1", t.id), None, &[]).await;
    assert_eq!(serde_json::from_str::<TableRows>(&body).unwrap().rows[0].cells, vec!["one"]);
    assert_eq!(s.http("GET", "/api/bots/nope/tables", None, &[]).await.0, 404);

    // Another person sees and drops nothing.
    let ada = another_person(&s, dir.path()).await;
    let auth = format!("Bearer {ada}");
    assert_eq!(s.http("GET", &format!("/api/tables/{}/rows", t.id), None, &[("Authorization", &auth)]).await.0, 404);
    assert_eq!(s.http("DELETE", &format!("/api/tables/{}", t.id), None, &[("Authorization", &auth)]).await.0, 404);
    assert_eq!(s.http("GET", &format!("/api/bots/{}/tables", b.bot), None, &[("Authorization", &auth)]).await.0, 404);

    // The owner drops the table with its rows.
    assert_eq!(s.http("DELETE", &format!("/api/tables/{}", t.id), None, &[]).await.0, 204);
    assert_eq!(s.http("DELETE", &format!("/api/tables/{}", t.id), None, &[]).await.0, 404);
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_table_rows").fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(left, 0);
    // With no table left the bot is offered only the first tool again.
    assert!(!tool_names(&s, &b.key).await.iter().any(|n| n == "row_add"));
    s.shutdown().await;
}

#[tokio::test]
async fn a_shared_bot_keeps_each_persons_tables_apart_and_a_row_stays_small() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let b = two_bots(&s).await;
    ok(&s, &b.key, "table_define", json!({ "name": "Orders", "columns": [{ "name": "Item", "kind": "text" }] })).await;
    // Someone else talking to the same bot makes a table of the same name of their own; the first one is untouched.
    another_person(&s, dir.path()).await;
    let chat = s.chat().await;
    let ada = s.app.mcp_keys.issue(server::mcp::Caller { chat, bot: b.bot.clone(), person: "p-ada".into() });
    let theirs = ok(&s, &ada, "table_define", json!({ "name": "orders", "columns": [{ "name": "Secret", "kind": "text" }] })).await;
    assert!(theirs.starts_with("Made") && !theirs.contains("Item"), "{theirs}");
    let columns: Vec<String> = sqlx::query_scalar("SELECT columns FROM bot_tables WHERE bot = ? ORDER BY owner").bind(&b.bot).fetch_all(&s.app.hub.read).await.unwrap();
    assert_eq!(columns.len(), 2);
    assert!(columns.iter().filter(|c| c.contains("Secret")).count() == 1 && columns.iter().filter(|c| c.contains("Item")).count() == 1, "{columns:?}");

    // A row is kept small: every read parses the whole table.
    ok(&s, &b.key, "table_define", json!({ "name": "Notes", "columns": [
        { "name": "A", "kind": "text" }, { "name": "B", "kind": "text" }, { "name": "C", "kind": "text" },
        { "name": "D", "kind": "text" }, { "name": "E", "kind": "text" } ] }))
    .await;
    let long = "x".repeat(2_000);
    let why = refused(&s, &b.key, "row_add", json!({ "table": "Notes", "rows": [{ "A": long, "B": long, "C": long, "D": long, "E": long }] })).await;
    assert!(why.contains("KiB"), "{why}");
    let many: Vec<Value> = (0..11).map(|_| json!({ "column": "A", "op": "filled" })).collect();
    refused(&s, &b.key, "table_rows", json!({ "table": "Notes", "filter": many })).await;
    s.shutdown().await;
}

#[tokio::test]
async fn the_person_adds_changes_finds_deletes_and_exports_rows_and_another_person_cannot() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let b = two_bots(&s).await;
    let columns = json!([
        { "name": "Firma", "kind": "text" },
        { "name": "Tutar", "kind": "number" },
        { "name": "Durum", "kind": "choice", "options": ["Açık", "Kapandı"] }
    ]);
    ok(&s, &b.key, "table_define", json!({ "name": "Tahsilat", "columns": columns })).await;
    ok(&s, &b.key, "row_add", json!({ "table": "Tahsilat", "rows": [{ "Firma": "Işık Ltd", "Tutar": 100, "Durum": "Açık" }] })).await;
    let (_, body) = s.http("GET", &format!("/api/bots/{}/tables", b.bot), None, &[]).await;
    let t = serde_json::from_str::<BotTables>(&body).unwrap().tables.remove(0);
    let rows = format!("/api/tables/{}/rows", t.id);

    // Added with the cells as the app writes them; a choice in any case.
    let (status, body) = s.http("POST", &rows, Some(&json!({ "cells": ["=Beta, A.Ş.", "250.5", "kapandı"] }).to_string()), &[]).await;
    assert_eq!(status, 200, "{body}");
    let added: protocol::RowAdded = serde_json::from_str(&body).unwrap();
    // A wrong kind or a wrong count is refused, saying why, and writes nothing.
    let (status, body) = s.http("POST", &rows, Some(&json!({ "cells": ["X", "çok", ""] }).to_string()), &[]).await;
    assert_eq!(status, 400, "{body}");
    assert!(body.contains("Tutar"), "{body}");
    assert_eq!(s.http("POST", &rows, Some(&json!({ "cells": ["X"] }).to_string()), &[]).await.0, 400);

    // Changed: the amount written anew and the state emptied.
    let one = format!("{rows}/{}", added.id);
    assert_eq!(s.http("PATCH", &one, Some(&json!({ "cells": ["=Beta, A.Ş.", "300", ""] }).to_string()), &[]).await.0, 204);
    let seen: Value = serde_json::from_str(&ok(&s, &b.key, "table_rows", json!({ "table": "Tahsilat" })).await).unwrap();
    assert_eq!(seen["rows"][0]["values"], json!({ "Firma": "=Beta, A.Ş.", "Tutar": 300.0 }));
    assert_eq!(s.http("PATCH", &format!("{rows}/nope"), Some(&json!({ "cells": ["a", "", ""] }).to_string()), &[]).await.0, 404);

    // Found by the words of its cells, any case and any Turkish i.
    let (_, body) = s.http("GET", &format!("{rows}?q=ISIK"), None, &[]).await;
    let found: TableRows = serde_json::from_str(&body).unwrap();
    assert_eq!((found.found, found.rows.len()), (Some(1), 1));
    assert_eq!(found.rows[0].cells[0], "Işık Ltd");
    let (_, body) = s.http("GET", &rows, None, &[]).await;
    assert_eq!(serde_json::from_str::<TableRows>(&body).unwrap().found, None);

    // The whole table as CSV, the oldest first, with a formula kept as text.
    let (status, csv) = s.http("GET", &format!("/api/tables/{}/csv", t.id), None, &[]).await;
    assert_eq!(status, 200, "{csv}");
    assert_eq!(csv, "\u{feff}Firma,Tutar,Durum\r\nIşık Ltd,100,Açık\r\n\"'=Beta, A.Ş.\",300,\r\n");

    // Another person reaches none of it.
    let ada = another_person(&s, dir.path()).await;
    let auth = format!("Bearer {ada}");
    let theirs = [("Authorization", auth.as_str())];
    assert_eq!(s.http("POST", &rows, Some(&json!({ "cells": ["x", "", ""] }).to_string()), &theirs).await.0, 404);
    assert_eq!(s.http("PATCH", &one, Some(&json!({ "cells": ["x", "", ""] }).to_string()), &theirs).await.0, 404);
    assert_eq!(s.http("DELETE", &one, None, &theirs).await.0, 404);
    assert_eq!(s.http("GET", &format!("/api/tables/{}/csv", t.id), None, &theirs).await.0, 404);

    // Deleted once; the second time there is no such row.
    assert_eq!(s.http("DELETE", &one, None, &[]).await.0, 204);
    assert_eq!(s.http("DELETE", &one, None, &[]).await.0, 404);
    let seen: Value = serde_json::from_str(&ok(&s, &b.key, "table_rows", json!({ "table": "Tahsilat" })).await).unwrap();
    assert_eq!(seen["total"], 1);
    s.shutdown().await;
}
