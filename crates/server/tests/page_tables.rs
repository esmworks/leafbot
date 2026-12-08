//! A bot's page reaches its bot's tables by the page's token: it reads the rows, adds one and changes one, under the
//! same checks a bot's own row tools meet. It reaches no other bot's table, and a token that opens no page reaches
//! nothing.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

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

/// A request as the page's browser sends it: no key, `Origin: null`, JSON as plain text. The status, the headers
/// (lowercase names) and the body.
async fn page(s: &Server, method: &str, path: &str, body: &str) -> (u16, Vec<(String, String)>, String) {
    let req = format!(
        "{method} {path} HTTP/1.1\r\nConnection: close\r\nHost: 127.0.0.1:{}\r\nOrigin: null\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{body}",
        s.addr.port(),
        body.len()
    );
    let mut stream = tokio::net::TcpStream::connect(s.addr).await.unwrap();
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).await.unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    let mut lines = head.lines();
    let status = lines.next().unwrap()[9..12].parse().unwrap();
    let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned())).collect();
    (status, headers, body.to_owned())
}

/// The JSON a page call answers with, checked to be readable from the page's opaque origin.
async fn page_json(s: &Server, method: &str, path: &str, body: &str) -> (u16, Value) {
    let (status, headers, body) = page(s, method, path, body).await;
    let allow = headers.iter().find(|(k, _)| k == "access-control-allow-origin").map(|(_, v)| v.as_str());
    assert_eq!(allow, Some("*"), "the page reads the answer: {headers:?}");
    (status, serde_json::from_str(&body).unwrap_or_else(|_| panic!("JSON: {body}")))
}

struct Setup {
    /// The page's address, `/p/<token>`.
    link: String,
    key: String,
    other_bot: String,
    other_key: String,
}

/// A bot with the table "Tahsilatlar" and a page kept among the person's apps, and another bot of the same person
/// with a table of its own.
async fn setup(s: &Server, dir: &std::path::Path) -> Setup {
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let other = s.app.hub.create_bot(&row.owner, &protocol::CreateBot { name: "Ada".into(), ..Default::default() }, "script").await.unwrap();
    let other_key = s.app.mcp_keys.issue(server::mcp::Caller { chat: other.chat.id.clone(), bot: other.bot.id.clone(), person: row.owner.clone() });

    let columns = json!([
        { "name": "Firma", "kind": "text" },
        { "name": "Tutar", "kind": "number" },
        { "name": "Tarih", "kind": "date" },
        { "name": "Düşüldü", "kind": "checkbox" }
    ]);
    ok(s, &key, "table_define", json!({ "name": "Tahsilatlar", "columns": columns })).await;
    ok(s, &key, "row_add", json!({ "table": "Tahsilatlar", "rows": [{ "Firma": "Acme", "Tutar": 1200, "Tarih": "2026-11-02", "Düşüldü": false }] })).await;
    ok(s, &other_key, "table_define", json!({ "name": "Gizli", "columns": [{ "name": "Not", "kind": "text" }] })).await;
    ok(s, &other_key, "row_add", json!({ "table": "Gizli", "rows": [{ "Not": "only Ada's" }] })).await;

    let folder = dir.join("workspaces").join(&row.bot.id);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("tahsilat.html"), "<!doctype html><html><head><title>Tahsilat</title></head><body></body></html>").unwrap();
    ok(s, &key, "app_save", json!({ "path": "tahsilat.html", "name": "Tahsilat Takibi" })).await;
    let (status, body) = s.http("GET", "/api/apps", None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let apps: protocol::PageApps = serde_json::from_str(&body).unwrap();
    Setup { link: apps.apps[0].link.clone(), key, other_bot: other.bot.id.clone(), other_key }
}

fn rows_path(link: &str, table: &str) -> String {
    let encoded: String = table.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    format!("{link}/rows?table={encoded}")
}

#[tokio::test]
async fn a_page_reads_adds_and_changes_its_bots_rows() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let t = setup(&s, dir.path()).await;

    // The page carries the helper that reaches the tables.
    let (_, _, html) = page(&s, "GET", &t.link, "").await;
    assert!(html.contains("addRow:") && html.contains("updateRow:") && html.contains("'/rows?table='"), "{html}");

    // The bot's tables, with their columns.
    let (status, list) = page_json(&s, "GET", &format!("{}/tables", t.link), "").await;
    assert_eq!(status, 200, "{list}");
    assert_eq!(list["tables"].as_array().unwrap().len(), 1, "only its own bot's: {list}");
    assert_eq!(list["tables"][0]["name"], "Tahsilatlar");
    assert_eq!(list["tables"][0]["columns"][3], json!({ "name": "Düşüldü", "kind": "checkbox" }));

    // Its rows, by name in any case, with values of their kinds.
    let (status, read) = page_json(&s, "GET", &rows_path(&t.link, "tahsilatlar"), "").await;
    assert_eq!(status, 200, "{read}");
    assert_eq!(read["table"], "Tahsilatlar");
    assert_eq!(read["rows"].as_array().unwrap().len(), 1);
    assert_eq!(read["rows"][0]["values"]["Firma"], "Acme");
    assert_eq!(read["rows"][0]["values"]["Tutar"], json!(1200.0));
    assert_eq!(read["rows"][0]["values"]["Düşüldü"], json!(false));

    // A payment added from the page, with a number written as text as row_add takes it.
    let (status, added) = page_json(&s, "POST", &format!("{}/rows/add", t.link), &json!({ "table": "Tahsilatlar", "values": { "Firma": "Beta", "Tutar": "450.5", "Tarih": "2026-12-01" } }).to_string()).await;
    assert_eq!(status, 200, "{added}");
    let id = added["id"].as_str().unwrap().to_owned();

    // Marked as deducted; the date emptied.
    let change = json!({ "table": "Tahsilatlar", "id": id, "values": { "Düşüldü": true, "Tarih": null } });
    let (status, done) = page_json(&s, "POST", &format!("{}/rows/update", t.link), &change.to_string()).await;
    assert_eq!(status, 200, "{done}");

    // The bot sees what the page wrote, newest first.
    let seen: Value = serde_json::from_str(&ok(&s, &t.key, "table_rows", json!({ "table": "Tahsilatlar" })).await).unwrap();
    assert_eq!(seen["total"], 2);
    assert_eq!(seen["rows"][0]["id"], id.as_str());
    assert_eq!(seen["rows"][0]["values"], json!({ "Firma": "Beta", "Tutar": 450.5, "Düşüldü": true }));

    // An unknown row is not made up.
    let ghost = json!({ "table": "Tahsilatlar", "id": "nope", "values": { "Düşüldü": true } });
    assert_eq!(page_json(&s, "POST", &format!("{}/rows/update", t.link), &ghost.to_string()).await.0, 404);

    // The page deletes the row it added; a second time there is nothing to delete.
    assert!(html.contains("deleteRow:"), "{html}");
    let gone = json!({ "table": "Tahsilatlar", "id": id });
    let (status, done) = page_json(&s, "POST", &format!("{}/rows/delete", t.link), &gone.to_string()).await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(page_json(&s, "POST", &format!("{}/rows/delete", t.link), &gone.to_string()).await.0, 404);
    let seen: Value = serde_json::from_str(&ok(&s, &t.key, "table_rows", json!({ "table": "Tahsilatlar" })).await).unwrap();
    assert_eq!(seen["total"], 1);
    s.shutdown().await;
}

#[tokio::test]
async fn a_value_of_the_wrong_kind_is_refused_and_nothing_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let t = setup(&s, dir.path()).await;
    let add = format!("{}/rows/add", t.link);

    let (status, out) = page_json(&s, "POST", &add, &json!({ "table": "Tahsilatlar", "values": { "Tutar": "çok" } }).to_string()).await;
    assert_eq!(status, 400, "{out}");
    assert!(out["error"].as_str().unwrap().contains("Tutar"), "the reason names the column: {out}");
    let (status, out) = page_json(&s, "POST", &add, &json!({ "table": "Tahsilatlar", "values": { "Tarih": "2 Aralık" } }).to_string()).await;
    assert_eq!(status, 400, "{out}");
    let (status, out) = page_json(&s, "POST", &add, &json!({ "table": "Tahsilatlar", "values": { "Yok": 1 } }).to_string()).await;
    assert_eq!(status, 400, "a column the table lacks: {out}");
    let (status, _) = page_json(&s, "POST", &add, "not json").await;
    assert_eq!(status, 400);

    // A change of the wrong kind leaves the row as it was.
    let (_, read) = page_json(&s, "GET", &rows_path(&t.link, "Tahsilatlar"), "").await;
    let id = read["rows"][0]["id"].as_str().unwrap().to_owned();
    let change = json!({ "table": "Tahsilatlar", "id": id, "values": { "Düşüldü": "belki", "Firma": "Changed" } });
    assert_eq!(page_json(&s, "POST", &format!("{}/rows/update", t.link), &change.to_string()).await.0, 400);

    // A row too large for the table's limit is refused as a bot's would be.
    let long = "x".repeat(1_900);
    let big: serde_json::Map<String, Value> = (0..5).map(|i| (format!("C{i}"), json!(long))).collect();
    ok(&s, &t.key, "table_define", json!({ "name": "Tahsilatlar", "columns": (0..5).map(|i| json!({ "name": format!("C{i}"), "kind": "text" })).collect::<Vec<_>>() })).await;
    let (status, out) = page_json(&s, "POST", &add, &json!({ "table": "Tahsilatlar", "values": big }).to_string()).await;
    assert_eq!(status, 400, "{out}");
    assert!(out["error"].as_str().unwrap().contains("KiB"), "{out}");

    let (_, read) = page_json(&s, "GET", &rows_path(&t.link, "Tahsilatlar"), "").await;
    assert_eq!(read["rows"].as_array().unwrap().len(), 1, "nothing was added: {read}");
    assert_eq!(read["rows"][0]["values"]["Firma"], "Acme", "nothing was changed: {read}");
    assert_eq!(read["rows"][0]["values"]["Düşüldü"], json!(false));
    s.shutdown().await;
}

#[tokio::test]
async fn a_page_reaches_no_other_bots_table() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let t = setup(&s, dir.path()).await;
    let read: Value = serde_json::from_str(&ok(&s, &t.other_key, "table_rows", json!({ "table": "Gizli" })).await).unwrap();
    let row_id = read["rows"][0]["id"].as_str().unwrap().to_owned();
    // The other table's id, as the person's API gives it: a table is found by its name or its id.
    let (status, body) = s.http("GET", &format!("/api/bots/{}/tables", t.other_bot), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let theirs: protocol::BotTables = serde_json::from_str(&body).unwrap();
    let other_table_id = theirs.tables[0].id.clone();

    for name in ["Gizli".to_owned(), other_table_id] {
        let (status, out) = page_json(&s, "GET", &rows_path(&t.link, &name), "").await;
        assert_eq!(status, 404, "{name}: {out}");
        assert!(!out.to_string().contains("only Ada's"), "{out}");
        let (status, _) = page_json(&s, "POST", &format!("{}/rows/add", t.link), &json!({ "table": name, "values": { "Not": "from the page" } }).to_string()).await;
        assert_eq!(status, 404, "{name}");
        let change = json!({ "table": name, "id": row_id, "values": { "Not": "from the page" } });
        assert_eq!(page_json(&s, "POST", &format!("{}/rows/update", t.link), &change.to_string()).await.0, 404, "{name}");
        let gone = json!({ "table": name, "id": row_id });
        assert_eq!(page_json(&s, "POST", &format!("{}/rows/delete", t.link), &gone.to_string()).await.0, 404, "{name}");
    }
    // Nor deletes another table's row through its own table.
    let gone = json!({ "table": "Tahsilatlar", "id": row_id });
    assert_eq!(page_json(&s, "POST", &format!("{}/rows/delete", t.link), &gone.to_string()).await.0, 404);
    // Nor a row of another table by its id, through its own table.
    let change = json!({ "table": "Tahsilatlar", "id": row_id, "values": { "Firma": "from the page" } });
    assert_eq!(page_json(&s, "POST", &format!("{}/rows/update", t.link), &change.to_string()).await.0, 404);

    let theirs: Value = serde_json::from_str(&ok(&s, &t.other_key, "table_rows", json!({ "table": "Gizli" })).await).unwrap();
    assert_eq!(theirs["total"], 1);
    assert_eq!(theirs["rows"][0]["values"], json!({ "Not": "only Ada's" }));
    s.shutdown().await;
}

#[tokio::test]
async fn a_token_that_opens_no_page_reaches_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let t = setup(&s, dir.path()).await;
    let fake = "/p/0123456789abcdef0123456789abcdef0123456789abcdef";
    assert_eq!(page_json(&s, "GET", &format!("{fake}/tables"), "").await.0, 404);
    assert_eq!(page_json(&s, "GET", &rows_path(fake, "Tahsilatlar"), "").await.0, 404);
    let add = json!({ "table": "Tahsilatlar", "values": { "Firma": "x" } }).to_string();
    assert_eq!(page_json(&s, "POST", &format!("{fake}/rows/add"), &add).await.0, 404);

    // A deleted page's token stops working with it.
    let (_, body) = s.http("GET", "/api/apps", None, &[]).await;
    let apps: protocol::PageApps = serde_json::from_str(&body).unwrap();
    assert_eq!(s.http("DELETE", &format!("/api/apps/{}", apps.apps[0].id), None, &[]).await.0, 204);
    assert_eq!(page_json(&s, "POST", &format!("{}/rows/add", t.link), &add).await.0, 404);
    let rows: Value = serde_json::from_str(&ok(&s, &t.key, "table_rows", json!({ "table": "Tahsilatlar" })).await).unwrap();
    assert_eq!(rows["total"], 1, "nothing was added: {rows}");
    s.shutdown().await;
}
