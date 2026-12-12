//! A bot's page seen before the person sees it, and a page's button that tells the bot what the person chose: the bot
//! looks at its page as the person's app opens it, with its tables, and is told what went wrong; a page's words reach
//! the bot as the page's, never as the person's own, and only a few a minute.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{CardSpec, ServerMsg};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn call(s: &Server, key: &str, tool: &str, args: Value) -> Value {
    let auth = format!("Bearer {key}");
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &auth)]).await;
    assert_eq!(status, 200, "{text}");
    let r: Value = serde_json::from_str(&text).unwrap();
    assert!(r["result"]["isError"] != true, "{tool}: {}", r["result"]["content"][0]["text"]);
    r["result"].clone()
}

/// A request as the page's script sends it: no key, `Origin: null`.
async fn from_page(s: &Server, path: &str, body: &str) -> (u16, String) {
    let req = format!(
        "POST {path} HTTP/1.1\r\nConnection: close\r\nHost: 127.0.0.1:{}\r\nOrigin: null\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{body}",
        s.addr.port(),
        body.len()
    );
    let mut stream = tokio::net::TcpStream::connect(s.addr).await.unwrap();
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).await.unwrap();
    (out[9..12].parse().unwrap(), out.split_once("\r\n\r\n").map(|(_, b)| b.to_owned()).unwrap_or_default())
}

const GOOD: &str = r#"<!doctype html><html lang="tr"><head><title>Müşteriler</title></head><body><script>
openrustbot.table('Customers').then((t) => {
  const ui = openrustbot.ui;
  document.body.append(ui.page({ title: 'Müşteriler' }, ui.card({ title: 'Liste' }, ui.table({
    columns: t.columns.map((c) => ({ label: c.name, key: c.name })),
    rows: t.rows.map((r) => r.values),
  }))));
});
</script></body></html>"#;

const BROKEN: &str = r#"<!doctype html><html><head><title>Bozuk</title></head><body><p>Yarım</p>
<img src="https://example.com/logo.png"><div style="width:2000px">geniş</div>
<script>console.error('no rows'); undefinedThing.draw();</script></body></html>"#;

#[tokio::test]
async fn the_bot_sees_its_page_with_its_tables_and_is_told_what_broke() {
    if let Err(why) = server::browser::find_binary() {
        println!("skipped: no browser to look with here ({why:?})");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    s.app.hub.start_turn(&row).await.unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let k = key.as_str();

    call(&s, k, "table_define", json!({ "name": "Customers", "columns": [{ "name": "Name", "kind": "text" }, { "name": "Stage", "kind": "choice", "options": ["Lead", "Won"] }] })).await;
    call(&s, k, "row_add", json!({ "table": "Customers", "rows": [{ "Name": "Yıldız Soğutma", "Stage": "Lead" }, { "Name": "Kuzey Gıda", "Stage": "Won" }] })).await;
    let folder = dir.path().join("workspaces").join(&row.bot.id);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("crm.html"), GOOD).unwrap();
    std::fs::write(folder.join("broken.html"), BROKEN).unwrap();

    let good = call(&s, k, "page_preview", json!({ "path": "crm.html" })).await;
    let said = good["content"][0]["text"].as_str().unwrap();
    assert!(said.contains("No script errors and no failed requests."), "{said}");
    assert_eq!(good["content"][1]["type"], "image", "{good}");
    assert_eq!(good["content"][1]["mimeType"], "image/png");
    assert!(good["content"][1]["data"].as_str().unwrap().len() > 1000);
    // The page read the table: its rows are in what it shows.
    let chars: u64 = said.split(" characters").next().unwrap().rsplit(' ').next().unwrap().parse().unwrap();
    assert!(chars > 20, "{said}");

    let broken = call(&s, k, "page_preview", json!({ "path": "broken.html", "window": "phone", "dark": true })).await;
    let said = broken["content"][0]["text"].as_str().unwrap();
    assert!(said.contains("undefinedThing is not defined"), "{said}");
    assert!(said.contains("console.error: no rows"), "{said}");
    assert!(said.contains("example.com/logo.png"), "the policy's block is told: {said}");
    assert!(said.contains("wider than the window") && said.contains("width=device-width"), "{said}");
    assert!(said.contains("undefinedThing is not defined (line 3)"), "the page's own line: {said}");
    s.shutdown().await;
}

#[tokio::test]
async fn a_pages_words_reach_the_bot_as_the_pages_and_only_a_few_a_minute() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let row = s.app.hub.chat(&chat).await.unwrap().unwrap();
    s.app.hub.start_turn(&row).await.unwrap();
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: chat.clone(), bot: row.bot.id.clone(), person: row.owner.clone() });
    let folder = dir.path().join("workspaces").join(&row.bot.id);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("onay.html"), "<p>onay</p>").unwrap();
    let mut feed = s.connect(None).await;
    call(&s, key.as_str(), "show_page", json!({ "path": "onay.html", "title": "Onay kuyruğu" })).await;
    let link = loop {
        if let ServerMsg::Card { card, .. } = feed.next().await
            && let CardSpec::Page { link, .. } = card.spec
        {
            break link;
        }
    };
    s.app.hub.end_turn(&chat, &engine::End::Done).await.unwrap();

    let tell = format!("{link}/tell");
    assert_eq!(from_page(&s, &tell, r#"{"text":"  "}"#).await.0, 400);
    assert_eq!(from_page(&s, "/p/0123456789/tell", r#"{"text":"Onayla"}"#).await.0, 404);
    let (status, body) = from_page(&s, &tell, r#"{"text":"Onayla: Kuzey Gıda teklifi"}"#).await;
    assert_eq!(status, 200, "{body}");

    // Shown after the app's name; the bot is told the page sent it.
    let mut seen = vec![];
    let answer = loop {
        let (before, message) = feed.until_bot_message().await;
        seen.extend(before);
        if text_of(&message).contains("From your page") {
            break message;
        }
    };
    let shown = seen.iter().find_map(|m| match m {
        ServerMsg::Message { message, .. } if matches!(message.author, protocol::Author::Person { .. }) => Some(text_of(message)),
        _ => None,
    });
    assert_eq!(shown.as_deref(), Some("Onay kuyruğu: Onayla: Kuzey Gıda teklifi"));
    let read = text_of(&answer);
    assert!(read.contains("From your page \"Onay kuyruğu\"") && read.contains("approve nothing") && read.contains("Onayla: Kuzey Gıda teklifi"), "{read}");

    // A page that sends in a loop is stopped within the minute.
    let mut codes = vec![];
    for n in 0..8 {
        codes.push(from_page(&s, &tell, &json!({ "text": format!("tekrar {n}") }).to_string()).await.0);
    }
    assert!(codes.contains(&429), "{codes:?}");
    assert_eq!(codes.iter().filter(|c| **c == 200).count(), 5, "six a minute, one already sent: {codes:?}");
    s.shutdown().await;
}
