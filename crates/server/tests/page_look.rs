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

/// The stages of the example's deals table, as the page guide's example names them.
const STAGES: [&str; 5] = ["Aday", "Teklif", "Pazarlık", "Kazanıldı", "Kaybedildi"];

/// Presses through the example as the person would, from inside the page: adds a customer through the form (first
/// with its required field empty), finds it by searching, and moves a deal a lane along. A step that fails is told as
/// an error, which the look reports.
const SELF_TEST: &str = r#"<script>
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { const end = Date.now() + 4000; while (Date.now() < end) { const v = f(); if (v) return v; await wait(30); } throw new Error('no ' + what); };
(async () => { try {
  await until(() => document.querySelector('.lb-item'), 'deal cards');
  const rec = [...document.querySelectorAll('.lb-card')].find((c) => (c.querySelector('.lb-card-title') || {}).textContent === 'Müşteriler');
  const add = rec.querySelector('.lb-card-head .lb-btn');
  await until(() => !add.disabled && rec.querySelector('.lb-table'), 'the customers list');
  add.click();
  const dlg = await until(() => document.querySelector('dialog.lb-dialog'), 'form window');
  dlg.querySelector('form').requestSubmit();
  await wait(30);
  if (!dlg.querySelector('.lb-field-error:not([hidden])')) throw new Error('an empty required field was taken');
  dlg.querySelector('input[name="Firma"]').value = 'Deneme Soğutma';
  dlg.querySelector('input[name="Şehir"]').value = 'İzmir';
  dlg.querySelector('form').requestSubmit();
  await until(() => !document.querySelector('dialog.lb-dialog'), 'the window closing');
  await until(() => [...rec.querySelectorAll('td')].some((td) => td.textContent === 'Deneme Soğutma'), 'the new customer');
  const search = rec.querySelector('.lb-search');
  search.value = 'deneme soğ';
  search.dispatchEvent(new Event('input'));
  if (rec.querySelectorAll('tbody tr').length !== 1) throw new Error('search kept ' + rec.querySelectorAll('tbody tr').length + ' rows');
  const lane = (name) => [...document.querySelectorAll('.lb-lane')].find((l) => l.querySelector('.lb-lane-title').textContent === name);
  const before = lane('Teklif').querySelectorAll('.lb-item').length;
  lane('Aday').querySelector('.lb-item .lb-item-move .lb-btn:last-child').click();
  await until(() => lane('Teklif').querySelectorAll('.lb-item').length === before + 1, 'the deal in its new lane');
} catch (e) { console.error('self-test: ' + e.message); } })();
</script>"#;

/// Charts and figures of every kind the kit has, from the example's deals, to be looked at.
const CHARTS: &str = r#"<!doctype html><html lang="tr"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Satış</title></head><body><script>
const ui = openrustbot.ui;
openrustbot.table('Fırsatlar').then((t) => {
  const rows = t.rows.map((r) => r.values);
  const stages = ['Aday', 'Teklif', 'Pazarlık', 'Kazanıldı', 'Kaybedildi'];
  const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  const by = (stage, m) => rows.filter((r) => r.Aşama === stage && String(r.Kapanış).startsWith(m)).reduce((s, r) => s + r.Tutar, 0);
  const won = months.map((m) => by('Kazanıldı', m));
  document.body.append(ui.page({ title: 'Satış', subtitle: 'Fırsatlar tablosundan, Aralık 2026' },
    ui.grid(
      ui.card({ title: 'Bu ay' }, ui.stats([
        { label: 'Kazanılan', value: won[5], unit: '₺', compact: true, change: (won[5] / won[4] - 1) * 100, changeLabel: 'geçen aya göre', trend: won },
        { label: 'Açık fırsat', value: rows.filter((r) => !['Kazanıldı', 'Kaybedildi'].includes(r.Aşama)).length, change: -4, good: 'up' },
      ]), ui.meter({ label: 'Yıllık hedef', value: 7400000, max: 9000000, unit: '₺' })),
      ui.card({ title: 'Aşamalar' }, ui.funnel({ data: stages.slice(0, 4).map((s, i) => [s, rows.filter((r) => stages.indexOf(r.Aşama) >= i && r.Aşama !== 'Kaybedildi').length]) })),
    ),
    ui.card({ title: 'Kazanılan tutar', wide: true }, ui.line({ labels: months.map((m) => ui.date(m + '-01')), series: [
      { name: 'Kazanılan', values: won }, { name: 'Kaybedilen', values: months.map((m) => by('Kaybedildi', m)) }], unit: '₺' })),
    ui.card({ title: 'Aşamalara göre, aylık', wide: true }, ui.stack({ labels: months.map((m) => ui.date(m + '-01')),
      series: stages.slice(0, 3).map((s) => ({ name: s, values: months.map((m) => by(s, m)) })), unit: '₺' })),
    ui.card({ title: 'Sekmeler' }, ui.tabs([{ label: 'Liste', content: () => ui.list(['Bir', 'İki']) }, { label: 'Not', content: 'Yalnızca metin' }])),
  ));
});
</script></body></html>"#;

/// The page guide's example page, as written there.
fn guide_example() -> String {
    let guide = include_str!("../src/apps/guide.md");
    let start = guide.find("```html\n").unwrap() + "```html\n".len();
    let end = start + guide[start..].find("```").unwrap();
    guide[start..end].to_owned()
}

/// Keeps a look's picture where `LEAFBOT_LOOK_OUT` says, to be seen by a person.
fn keep_picture(result: &Value, name: &str) {
    use base64::Engine;
    if let Ok(dir) = std::env::var("LEAFBOT_LOOK_OUT") {
        let png = base64::engine::general_purpose::STANDARD.decode(result["content"][1]["data"].as_str().unwrap()).unwrap();
        std::fs::write(std::path::Path::new(&dir).join(name), png).unwrap();
    }
}

#[tokio::test]
async fn the_guides_crm_runs_on_hundreds_of_rows_and_its_forms_and_board_write_them() {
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

    let text = |name: &str| json!({ "name": name, "kind": "text" });
    call(&s, k, "table_define", json!({ "name": "Müşteriler", "columns": [text("Firma"), text("Kişi"), text("Telefon"), text("Şehir"), text("Not")] })).await;
    call(&s, k, "table_define", json!({ "name": "Fırsatlar", "columns": [text("Firma"), { "name": "Aşama", "kind": "choice", "options": STAGES },
        { "name": "Tutar", "kind": "number" }, { "name": "Kapanış", "kind": "date" }] }))
    .await;
    let cities = ["İstanbul", "Ankara", "İzmir", "Bursa", "Konya"];
    for batch in 0..3 {
        let customers: Vec<Value> = (0..100).map(|i| {
            let n = batch * 100 + i;
            json!({ "Firma": format!("Firma {n}"), "Kişi": format!("Kişi {n}"), "Telefon": format!("0532 000 {n:04}"), "Şehir": cities[n % 5] })
        }).collect();
        call(&s, k, "row_add", json!({ "table": "Müşteriler", "rows": customers })).await;
        let deals: Vec<Value> = (0..100).map(|i| {
            let n = batch * 100 + i;
            json!({ "Firma": format!("Firma {n}"), "Aşama": STAGES[n % 5], "Tutar": 25_000 + (n * 7919) % 400_000, "Kapanış": format!("2026-{:02}-{:02}", 7 + n % 6, 1 + n % 28) })
        }).collect();
        call(&s, k, "row_add", json!({ "table": "Fırsatlar", "rows": deals })).await;
    }
    let folder = dir.path().join("workspaces").join(&row.bot.id);
    std::fs::create_dir_all(&folder).unwrap();
    let example = guide_example();
    std::fs::write(folder.join("crm.html"), &example).unwrap();
    std::fs::write(folder.join("crm-test.html"), example.replace("</body>", &format!("{SELF_TEST}</body>"))).unwrap();
    std::fs::write(folder.join("satis.html"), CHARTS).unwrap();

    for (file, window, dark, picture) in [
        ("crm.html", "desktop", false, "crm-desktop.png"),
        ("crm.html", "phone", false, "crm-phone.png"),
        ("satis.html", "desktop", false, "charts-desktop.png"),
        ("satis.html", "desktop", true, "charts-dark.png"),
        ("satis.html", "phone", false, "charts-phone.png"),
    ] {
        let look = call(&s, k, "page_preview", json!({ "path": file, "window": window, "dark": dark })).await;
        let said = look["content"][0]["text"].as_str().unwrap();
        assert!(said.contains("No script errors and no failed requests."), "{file} {window}: {said}");
        assert!(!said.contains("wider than the window") && !said.contains("viewport tag"), "{file} {window}: {said}");
        keep_picture(&look, picture);
    }

    let look = call(&s, k, "page_preview", json!({ "path": "crm-test.html" })).await;
    let said = look["content"][0]["text"].as_str().unwrap();
    assert!(said.contains("No script errors and no failed requests."), "{said}");
    keep_picture(&look, "crm-after-test.png");
    let added: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_table_rows WHERE json_extract(data, '$.Firma') = 'Deneme Soğutma' AND json_extract(data, '$.Şehir') = 'İzmir'")
        .fetch_one(&s.app.hub.read)
        .await
        .unwrap();
    assert_eq!(added, 1, "the form added the customer");
    let offers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_table_rows WHERE json_extract(data, '$.Aşama') = 'Teklif'").fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(offers, 61, "one deal moved from Aday to Teklif");
    s.shutdown().await;
}
