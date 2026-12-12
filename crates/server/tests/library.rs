//! A bot's library: the files and pages of one person's chats with it and the files of the bot's folder they may see,
//! and none of another person's who uses the same bot.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{FileInfo, Library, LibraryKind};
use sha2::Digest;

async fn upload(s: &Server, key: &str, name: &str, body: &[u8]) -> FileInfo {
    let url = format!("http://127.0.0.1:{}/api/files?name={name}", s.addr.port());
    let res = reqwest::Client::new()
        .post(url)
        .bearer_auth(key)
        .header("Content-Type", "text/plain")
        .body(body.to_vec())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    serde_json::from_str(&res.text().await.unwrap()).unwrap()
}

/// A second person, signed in with a device session of their own.
async fn another_person(s: &Server, data: &std::path::Path) -> String {
    s.app.hub.add_imported_person("p-ada", "Ada", 0, None).await.unwrap();
    let hash: String = sha2::Sha256::digest(b"ada-secret").iter().map(|b| format!("{b:02x}")).collect();
    let mut conn = db(data).await;
    sqlx::query("INSERT INTO device_sessions (id, person, secret_hash, device, created_at, last_seen_at) VALUES ('d-ada', 'p-ada', ?, 'Mac', 0, 0)")
        .bind(hash)
        .execute(&mut conn)
        .await
        .unwrap();
    "d-ada.ada-secret".into()
}

async fn db(data: &std::path::Path) -> sqlx::SqliteConnection {
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(data.join("openrustbot.sqlite"));
    <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await.unwrap()
}

async fn library(s: &Server, bot: &str, auth: &[(&str, &str)]) -> Library {
    let (status, body) = s.http("GET", &format!("/api/bots/{bot}/library"), None, auth).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[tokio::test]
async fn a_library_lists_the_files_and_pages_of_ones_own_chats_only() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    assert!(library(&s, &bot, &[]).await.items.is_empty());

    // The owner sends a file, the bot answers with a picture it took, and shows a page twice.
    let mine = upload(&s, KEY, "plan.txt", b"plan").await;
    let mut feed = s.connect(None).await;
    let send = format!(r#"{{"clientNonce":"n1","text":"Bak","files":["{}"]}}"#, mine.id);
    assert_eq!(s.http("POST", &format!("/api/chats/{chat}/messages"), Some(&send), &[]).await.0, 200);
    feed.until_bot_message().await;
    let (_, the_bot) = s.app.hub.bot(&bot).await.unwrap().unwrap();
    let shot = upload(&s, KEY, "shot.png", b"png").await;
    s.app.hub.add_bot_file(&chat, &the_bot, &shot).await.unwrap();
    let mut conn = db(&data).await;
    for (id, at) in [("k1", 1), ("k2", 2)] {
        let spec = r#"{"kind":"page","title":"Rapor","app":"a1","link":"/apps/a1/"}"#;
        sqlx::query("INSERT INTO cards (id, chat, turn, bot, spec, state, created_at) VALUES (?, ?, 't', ?, ?, 'shown', ?)")
            .bind(id)
            .bind(&chat)
            .bind(&bot)
            .bind(spec)
            .bind(at)
            .execute(&mut conn)
            .await
            .unwrap();
    }

    // Shared with Ada, who sends a file of her own in a chat of her own.
    let ada = another_person(&s, &data).await;
    let as_ada = [("Authorization", format!("Bearer {ada}"))];
    let as_ada: Vec<(&str, &str)> = as_ada.iter().map(|(k, v)| (*k, v.as_str())).collect();
    assert_eq!(s.http("GET", &format!("/api/bots/{bot}/library"), None, &as_ada).await.0, 404, "not shared yet");
    let share = r#"{"shares":[{"person":"p-ada","level":"talk"}]}"#;
    assert_eq!(s.http("PUT", &format!("/api/bots/{bot}/shares"), Some(share), &[]).await.0, 200);
    let ada_chat = s.app.hub.add_chat("p-ada", protocol::Chat { id: "c-ada".into(), title: "Ada".into(), bot: bot.clone(), ..Default::default() }).await.unwrap();
    let hers = upload(&s, &ada, "onun.txt", b"hers").await;
    let send = format!(r#"{{"clientNonce":"n2","text":"x","files":["{}"]}}"#, hers.id);
    assert_eq!(s.http("POST", &format!("/api/chats/{}/messages", ada_chat.id), Some(&send), &as_ada).await.0, 200);

    let owner = library(&s, &bot, &[]).await.items;
    let names: Vec<(&str, LibraryKind, bool)> = owner.iter().map(|i| (i.name.as_str(), i.kind, i.by_bot)).collect();
    assert_eq!(
        names,
        [("shot.png", LibraryKind::File, true), ("plan.txt", LibraryKind::File, false), ("Rapor", LibraryKind::Page, true)],
        "newest first, a page shown twice once, nothing of Ada's"
    );
    assert_eq!(owner[1].file.as_ref().map(|f| f.id.as_str()), Some(mine.id.as_str()));
    assert_eq!(owner[2].link.as_deref(), Some("/apps/a1/"));
    assert!(owner.iter().all(|i| i.chat.as_deref() == Some(chat.as_str())));

    let hers_listed = library(&s, &bot, &as_ada).await.items;
    assert_eq!(hers_listed.len(), 1, "{hers_listed:?}");
    assert_eq!(hers_listed[0].file.as_ref().map(|f| f.id.as_str()), Some(hers.id.as_str()));
    s.shutdown().await;
}

#[tokio::test]
async fn the_bots_folder_shows_each_person_their_own_chats_and_its_changer_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let ada = another_person(&s, &data).await;
    let as_ada = [("Authorization", format!("Bearer {ada}"))];
    let as_ada: Vec<(&str, &str)> = as_ada.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let share = r#"{"shares":[{"person":"p-ada","level":"talk"}]}"#;
    assert_eq!(s.http("PUT", &format!("/api/bots/{bot}/shares"), Some(share), &[]).await.0, 200);
    s.app.hub.add_chat("p-ada", protocol::Chat { id: "c-ada".into(), title: "Ada".into(), bot: bot.clone(), ..Default::default() }).await.unwrap();

    let folder = data.join("workspaces").join(&bot);
    let put = |rel: &str, body: &str| {
        let path = folder.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    };
    put(&format!("threads/{chat}/rapor.md"), "rapor");
    put("threads/c-ada/onun.md", "hers");
    put("threads/c-gone/eski.md", "old");
    put("files/teklif.csv", "a,b");
    // Not listed: the tools' caches, a tool's long answer, a rebuilt folder, a sandbox's empty stub, a hidden file, a
    // cloned project.
    put("home/.cache/x", "cache");
    put(&format!("threads/{chat}/tool-results/r.txt"), "long");
    put(&format!("threads/{chat}/app/node_modules/x.js"), "js");
    put(&format!("threads/{chat}/package.json"), "");
    put(&format!("threads/{chat}/.env"), "SECRET=1");
    put(&format!("threads/{chat}/repo/.git/HEAD"), "ref");
    put(&format!("threads/{chat}/repo/src/main.rs"), "fn main() {}");
    #[cfg(unix)]
    std::os::unix::fs::symlink(folder.join("threads/c-ada/onun.md"), folder.join(format!("threads/{chat}/link.md"))).unwrap();

    let folder_names = |items: Vec<protocol::LibraryItem>| {
        let mut v: Vec<(String, Option<String>)> =
            items.into_iter().filter(|i| i.kind == LibraryKind::Folder).map(|i| (i.file.unwrap().id, i.chat)).collect();
        v.sort();
        v
    };
    assert_eq!(
        folder_names(library(&s, &bot, &[]).await.items),
        [
            ("files/teklif.csv".to_owned(), None),
            (format!("threads/{chat}/rapor.md"), Some(chat.clone())),
            ("threads/c-gone/eski.md".to_owned(), None),
        ],
        "the owner: their chat's folder and the rest of the bot's, not Ada's chat"
    );
    assert_eq!(folder_names(library(&s, &bot, &as_ada).await.items), [("threads/c-ada/onun.md".to_owned(), Some("c-ada".to_owned()))], "Ada: her chat only");

    let get = |path: String, auth: Vec<(&'static str, String)>| {
        let (s, bot) = (&s, &bot);
        async move {
            let auth: Vec<(&str, &str)> = auth.iter().map(|(k, v)| (*k, v.as_str())).collect();
            let q: String = path.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
            s.http("GET", &format!("/api/bots/{bot}/library/file?path={q}"), None, &auth).await
        }
    };
    let ada_auth = vec![("Authorization", format!("Bearer {ada}"))];
    assert_eq!(get(format!("threads/{chat}/rapor.md"), vec![]).await, (200, "rapor".to_owned()));
    assert_eq!(get("threads/c-ada/onun.md".into(), ada_auth.clone()).await, (200, "hers".to_owned()));
    for (path, auth, why) in [
        ("threads/c-ada/onun.md".to_owned(), vec![], "another person's chat"),
        (format!("threads/{chat}/link.md"), vec![], "a link into another person's chat"),
        (format!("threads/{chat}/../c-ada/onun.md"), vec![], "a way up"),
        (format!("threads/{chat}/.env"), vec![], "a hidden file"),
        ("home/.cache/x".to_owned(), vec![], "the tools' caches"),
        ("files/teklif.csv".to_owned(), ada_auth.clone(), "the bot's own files, to one who only talks with it"),
        (format!("threads/{chat}/rapor.md"), ada_auth.clone(), "the owner's chat, to Ada"),
    ] {
        assert_eq!(get(path, auth).await.0, 404, "{why}");
    }
    s.shutdown().await;
}

async fn folders(s: &Server, bot: &str, change: serde_json::Value, auth: &[(&str, &str)]) -> (u16, String) {
    s.http("POST", &format!("/api/bots/{bot}/library/folders"), Some(&change.to_string()), auth).await
}

#[tokio::test]
async fn a_person_sorts_the_library_into_folders_of_their_own() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let plan = upload(&s, KEY, "plan.txt", b"plan").await;
    let send = format!(r#"{{"clientNonce":"n1","text":"Bak","files":["{}"]}}"#, plan.id);
    assert_eq!(s.http("POST", &format!("/api/chats/{chat}/messages"), Some(&send), &[]).await.0, 200);

    // A folder made with the file in it, and one inside it.
    let (status, body) = folders(&s, &bot, json!({ "type": "create", "name": "  Teklifler ", "items": [plan.id] }), &[]).await;
    assert_eq!(status, 200, "{body}");
    let l: Library = serde_json::from_str(&body).unwrap();
    assert_eq!(l.folders.len(), 1);
    let top = l.folders[0].id.clone();
    assert_eq!(l.folders[0].name, "Teklifler");
    assert_eq!(l.placement.get(&plan.id), Some(&top));
    let (status, body) = folders(&s, &bot, json!({ "type": "create", "name": "İzmir", "parent": top }), &[]).await;
    assert_eq!(status, 200, "{body}");
    let l: Library = serde_json::from_str(&body).unwrap();
    let inner = l.folders.iter().find(|f| f.name == "İzmir").unwrap().id.clone();

    // A folder cannot go into one of its own; a file moves; nothing outside the library is placed; no empty names.
    assert_eq!(folders(&s, &bot, json!({ "type": "move", "folder": top, "parent": inner }), &[]).await.0, 400);
    assert_eq!(folders(&s, &bot, json!({ "type": "place", "items": ["not-an-entry"], "folder": inner }), &[]).await.0, 400);
    assert_eq!(folders(&s, &bot, json!({ "type": "rename", "folder": inner, "name": "  " }), &[]).await.0, 400);
    let (_, body) = folders(&s, &bot, json!({ "type": "place", "items": [plan.id], "folder": inner }), &[]).await;
    let l: Library = serde_json::from_str(&body).unwrap();
    assert_eq!(l.placement.get(&plan.id), Some(&inner));

    // Five levels at most.
    let mut parent = inner.clone();
    for (n, want) in [(3, 200), (4, 200), (5, 200), (6, 400)] {
        let (status, body) = folders(&s, &bot, json!({ "type": "create", "name": format!("level {n}"), "parent": parent }), &[]).await;
        assert_eq!(status, want, "level {n}: {body}");
        if status == 200 {
            let l: Library = serde_json::from_str(&body).unwrap();
            parent = l.folders.iter().find(|f| f.name == format!("level {n}")).unwrap().id.clone();
        }
    }

    // Another person who uses the bot sees none of it and cannot change it.
    let ada = another_person(&s, &data).await;
    let share = r#"{"shares":[{"person":"p-ada","level":"talk"}]}"#;
    assert_eq!(s.http("PUT", &format!("/api/bots/{bot}/shares"), Some(share), &[]).await.0, 200);
    let as_ada = [("Authorization", format!("Bearer {ada}"))];
    let as_ada: Vec<(&str, &str)> = as_ada.iter().map(|(k, v)| (*k, v.as_str())).collect();
    assert!(library(&s, &bot, &as_ada).await.folders.is_empty());
    assert_eq!(folders(&s, &bot, json!({ "type": "delete", "folder": top }), &as_ada).await.0, 400);

    // Deleting the top folder deletes those in it, and the file goes back to the top.
    let (_, body) = folders(&s, &bot, json!({ "type": "delete", "folder": top }), &[]).await;
    let l: Library = serde_json::from_str(&body).unwrap();
    assert!(l.folders.is_empty(), "{:?}", l.folders);
    assert!(l.placement.is_empty());
    assert_eq!(l.items.len(), 1);
    s.shutdown().await;
}

#[tokio::test]
async fn a_filed_entry_stays_in_its_folder_behind_many_newer_ones() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let plan = upload(&s, KEY, "plan.txt", b"plan").await;
    let send = format!(r#"{{"clientNonce":"n1","text":"Bak","files":["{}"]}}"#, plan.id);
    assert_eq!(s.http("POST", &format!("/api/chats/{chat}/messages"), Some(&send), &[]).await.0, 200);
    let (status, body) = folders(&s, &bot, json!({ "type": "create", "name": "Teklifler", "items": [plan.id] }), &[]).await;
    assert_eq!(status, 200, "{body}");
    let top = serde_json::from_str::<Library>(&body).unwrap().folders[0].id.clone();

    // Three hundred files sent after it, more than the library lists.
    let mut conn = db(&data).await;
    let after = server::now_ms() + 1000;
    for n in 0..300 {
        let parts = json!([{ "kind": "file", "id": format!("f-{n}"), "name": format!("{n}.txt"), "mime": "text/plain", "size": 1 }]);
        sqlx::query("INSERT INTO messages (id, chat, author_kind, author_id, parts, text, status, created_at, rev) VALUES (?, ?, 'person', ?, ?, '', 'done', ?, 0)")
            .bind(format!("m-{n}"))
            .bind(&chat)
            .bind(&s.app.owner.id)
            .bind(parts.to_string())
            .bind(after + n)
            .execute(&mut conn)
            .await
            .unwrap();
    }
    let l = library(&s, &bot, &[]).await;
    assert!(l.items.iter().any(|i| i.file.as_ref().is_some_and(|f| f.id == plan.id)), "the filed one is still listed");
    assert_eq!(l.placement.get(&plan.id), Some(&top));
    assert_eq!(l.items.len(), 301);
    s.shutdown().await;
}
