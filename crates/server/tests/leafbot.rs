//! Import from a Leaf Bot backup. No real backup is opened here: the test writes one in Leaf Bot's format (as its
//! `services/backup.ts` writes it), with text sealed at rest the way its `db/sealed.ts` seals it.

mod common;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use base64::Engine;
use common::*;
use protocol::{MessageStatus, Part, ServerMsg};
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;

const PASSWORD: &str = "eski bot yedeğim 2026";
const VAULT: [u8; 32] = [7u8; 32];
const OWNER: &str = "u-owner";
const MEMBER: &str = "u-member";

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Text sealed at rest: `yb1:iv:tag:data`, AES-256-GCM with HKDF-SHA256(vault key, no salt, "leafbot content at rest").
fn sealed(text: &str) -> String {
    let mut key = [0u8; 32];
    hkdf::Hkdf::<sha2::Sha256>::new(Some(&[]), &VAULT).expand(b"leafbot content at rest", &mut key).unwrap();
    let iv = [3u8; 12];
    let out = aes_gcm::Aes256Gcm::new(&key.into()).encrypt(&iv.into(), text.as_bytes()).unwrap();
    let (data, tag) = out.split_at(out.len() - 16);
    format!("yb1:{}:{}:{}", b64(&iv), b64(tag), b64(data))
}

fn record(out: &mut Vec<u8>, header: Value, body: &[u8]) {
    let h = serde_json::to_vec(&header).unwrap();
    out.extend_from_slice(&(h.len() as u32).to_be_bytes());
    out.extend_from_slice(&h);
    out.extend_from_slice(body);
}

fn tables() -> Vec<(&'static str, Value)> {
    let t = |at: &str| format!("2026-11-0{at}T10:00:00.000Z");
    vec![
        ("users", json!([
            { "id": OWNER, "username": "erhan", "displayName": "Erhan", "role": "owner", "createdAt": t("1") },
            { "id": MEMBER, "username": "ada", "displayName": "Ada", "role": "member", "createdAt": t("1") }
        ])),
        ("groups", json!([
            { "id": "g-own", "name": "İş", "position": 2, "ownerUserId": OWNER, "kind": "secret" },
            { "id": "g-team", "name": "Ekip", "position": 0, "ownerUserId": null, "kind": "open" },
            { "id": "g-other", "name": "Ada'nın", "position": 1, "ownerUserId": MEMBER, "kind": "secret" }
        ])),
        ("bots", json!([
            { "id": "b-claude", "name": "Yazar", "instructions": "Kısa yaz.", "engine": "claude", "model": "haiku",
              "groupId": "g-own", "avatar": "object:circle", "ownerUserId": OWNER, "archivedAt": null, "createdAt": t("1") },
            { "id": "b-pi", "name": "Hesap", "instructions": "", "engine": "pi", "model": "", "groupId": "g-team",
              "avatar": "🧮", "ownerUserId": OWNER, "archivedAt": t("5"), "createdAt": t("2") },
            { "id": "b-ada", "name": "Ada'nın botu", "engine": "claude", "groupId": "g-other", "ownerUserId": MEMBER, "createdAt": t("2") }
        ])),
        ("threads", json!([
            { "id": "t-main", "botId": "b-claude", "title": sealed("Plan ışığı"), "kind": "user", "userId": OWNER, "createdAt": t("3") },
            { "id": "t-room", "botId": "b-pi", "title": "", "kind": "room", "userId": OWNER, "createdAt": t("3") },
            { "id": "t-routine", "botId": "b-claude", "title": "Sabah", "kind": "routine", "userId": null, "createdAt": t("3") },
            { "id": "t-ada", "botId": "b-ada", "title": "Ada", "kind": "user", "userId": MEMBER, "createdAt": t("3") }
        ])),
        ("messages", json!([
            { "id": "m1", "threadId": "t-main", "role": "user", "author": "user", "userId": OWNER, "text": sealed("Merhaba İzmir"), "clientId": "c1", "createdAt": "2026-11-04T10:00:00.000Z" },
            { "id": "m2", "threadId": "t-main", "role": "assistant", "author": "bot:b-claude", "text": "Selam!", "createdAt": "2026-11-04T10:00:05.500Z" },
            { "id": "m3", "threadId": "t-main", "role": "marker", "author": "system", "text": "compacted", "createdAt": "2026-11-04T10:01:00.000Z" },
            { "id": "m4", "threadId": "t-main", "role": "error", "author": "bot:b-claude", "text": "Model overloaded", "createdAt": "2026-11-04T10:02:00.000Z" },
            { "id": "m5", "threadId": "t-room", "role": "assistant", "author": "bot:b-ada", "text": "Odadan selam", "createdAt": "2026-11-04T10:03:00.000Z" },
            { "id": "m6", "threadId": "t-routine", "role": "assistant", "author": "bot:b-claude", "text": "Rapor", "createdAt": "2026-11-04T10:04:00.000Z" },
            { "id": "m7", "threadId": "t-ada", "role": "user", "author": "user", "userId": MEMBER, "text": "Ada'nın sırrı", "createdAt": "2026-11-04T10:05:00.000Z" }
        ])),
    ]
}

/// A `LEAFBK2` file as Leaf Bot writes it (with a low scrypt cost, so the test is quick).
fn write_backup(path: &Path, schema: u64, password: &str) {
    let mut plain = vec![];
    record(&mut plain, json!({ "type": "manifest", "format": "leafbot-backup", "version": 1, "schema": schema, "createdAt": "2026-12-01T00:00:00.000Z", "size": 0 }), &[]);
    for (name, rows) in tables() {
        let data = serde_json::to_vec(&rows).unwrap();
        record(&mut plain, json!({ "type": "table", "name": name, "size": data.len() }), &data);
    }
    let vault = b64(&VAULT);
    for (file, body) in [
        ("vault.key", vault.as_bytes()),
        ("workspaces/b-claude/notes/plan.md", b"# Plan\n".as_slice()),
        ("workspaces/b-ada/secret.txt", b"not mine".as_slice()),
    ] {
        record(&mut plain, json!({ "type": "file", "path": file, "size": body.len(), "mode": 0o600 }), body);
    }
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(&plain).unwrap();
    let packed = gz.finish().unwrap();

    let (log_n, r, p) = (10u8, 8u8, 1u8);
    let salt = [5u8; 16];
    let iv = [9u8; 12];
    let mut head = b"LEAFBK2".to_vec();
    head.extend_from_slice(&[log_n, r, p]);
    head.extend_from_slice(&salt);
    head.extend_from_slice(&iv);
    let params = scrypt::Params::new(log_n, r.into(), p.into(), 32).unwrap();
    let mut key = [0u8; 32];
    scrypt::scrypt(password.as_bytes(), &salt, &params, &mut key).unwrap();
    let sealed = aes_gcm::Aes256Gcm::new(&key.into()).encrypt(&iv.into(), Payload { msg: &packed, aad: &head }).unwrap();
    let mut out = head;
    out.extend_from_slice(&sealed);
    std::fs::write(path, out).unwrap();
}

fn text(parts: &[Part]) -> String {
    parts.iter().filter_map(|p| if let Part::Text { text } = p { Some(text.as_str()) } else { None }).collect()
}

#[tokio::test]
async fn the_owners_bots_groups_chats_and_messages_come_over_once() {
    let dir = tempfile::tempdir().unwrap();
    let backup = dir.path().join("leaf.ybk");
    write_backup(&backup, server::leafbot::LEAFBOT_SCHEMA, PASSWORD);
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let mut feed = s.connect(None).await;

    let report = server::leafbot::import(&s.app, &backup, PASSWORD).await.unwrap();
    assert_eq!((report.groups, report.bots, report.chats, report.messages, report.files), (2, 2, 2, 4, 1), "{report:?}");
    assert_eq!(report.skipped_chats, vec![("routine".to_string(), 1), ("user".to_string(), 1)]);

    let (status, body) = s.http("GET", "/api/state", None, &[]).await;
    assert_eq!(status, 200);
    let state: protocol::ServerState = serde_json::from_str(&body).unwrap();
    assert_eq!(state.me.name, "Erhan");
    let groups = state.groups;
    assert_eq!(groups.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(), ["Ekip", "İş"]);
    let writer = state.bots.iter().find(|b| b.id == "b-claude").unwrap();
    assert_eq!(writer.group.as_deref(), Some("g-own"));
    assert_eq!(writer.instructions.as_deref(), Some("Kısa yaz."));
    assert_eq!(writer.model.as_deref(), Some("haiku"));
    assert_eq!(writer.avatar, None);
    let counter = state.bots.iter().find(|b| b.id == "b-pi").unwrap();
    assert_eq!(counter.engine.as_deref(), Some("pi"));
    assert_eq!(counter.archived, Some(true));
    assert_eq!(counter.avatar.as_deref(), Some("🧮"));
    assert!(!state.bots.iter().any(|b| b.id == "b-ada"), "another person's bot stays out");
    let main = state.chats.iter().find(|c| c.id == "t-main").unwrap();
    assert_eq!(main.title, "Plan ışığı", "the sealed title was opened");
    assert_eq!(state.chats.iter().find(|c| c.id == "t-room").unwrap().title, "Hesap");

    let rows: Vec<(String, String, String, Option<String>)> =
        sqlx::query_as("SELECT id, text, status, error FROM messages WHERE chat IN ('t-main', 't-room') ORDER BY created_at")
            .fetch_all(&s.app.hub.read)
            .await
            .unwrap();
    let ids: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    assert_eq!(ids, ["m1", "m2", "m4", "m5"]);
    assert_eq!(rows[0].1, "Merhaba İzmir");
    assert_eq!(rows[2].2, "failed");
    assert_eq!(rows[2].3.as_deref(), Some("Model overloaded"));
    let found = server::search::messages(&s.app.hub.read, "izmir", 5).await.unwrap();
    assert_eq!(found, ["m1"], "imported text is searchable");
    assert_eq!(std::fs::read_to_string(data.join("workspaces/b-claude/notes/plan.md")).unwrap(), "# Plan\n");
    assert!(!data.join("workspaces/b-ada").exists());

    // Connected clients see the import as events.
    let mut saw_message = false;
    for _ in 0..40 {
        if let ServerMsg::Message { message, .. } = feed.next().await
            && message.id == "m2"
        {
            assert_eq!(text(&message.parts), "Selam!");
            assert!(matches!(&message.author, protocol::Author::Bot { name, .. } if name == "Yazar"));
            saw_message = true;
            break;
        }
    }
    assert!(saw_message);

    let again = server::leafbot::import(&s.app, &backup, PASSWORD).await.unwrap();
    assert_eq!((again.groups, again.bots, again.chats, again.messages), (0, 0, 0, 0), "a second import adds nothing");

    // A chat goes on with a new session; a bot on an engine this server does not run says so.
    // Imported messages carry no turn; the answers below do.
    async fn next_answer(feed: &mut Feed) -> protocol::ChatMessage {
        loop {
            let (_, m) = feed.until_bot_message().await;
            if m.turn.is_some() {
                return m;
            }
        }
    }
    s.send("t-main", "n-after", "devam").await;
    let answer = next_answer(&mut feed).await;
    assert_eq!(answer.chat, "t-main");
    s.app.hub.update_bot("b-pi", &protocol::UpdateBot { archived: Some(false), ..Default::default() }).await.unwrap();
    s.send("t-room", "n-pi", "hesapla").await;
    let answer = next_answer(&mut feed).await;
    assert_eq!(answer.status, MessageStatus::Failed);
    // An imported Pi bot with no model says what it needs instead of failing obscurely.
    let why = answer.error.unwrap();
    assert!(why.contains("provider/model"), "{why}");
    s.shutdown().await;
}

#[tokio::test]
async fn a_wrong_password_a_changed_byte_or_another_leafbot_version_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let s = Server::start(&data).await;
    let backup = dir.path().join("leaf.ybk");
    write_backup(&backup, server::leafbot::LEAFBOT_SCHEMA, PASSWORD);

    let err = server::leafbot::import(&s.app, &backup, "başka bir uzun parola").await.unwrap_err();
    assert!(format!("{err:#}").contains("wrong password"), "{err:#}");
    let mut bytes = std::fs::read(&backup).unwrap();
    let at = bytes.len() / 2;
    bytes[at] ^= 0x40;
    std::fs::write(&backup, &bytes).unwrap();
    assert!(server::leafbot::import(&s.app, &backup, PASSWORD).await.is_err());

    write_backup(&backup, server::leafbot::LEAFBOT_SCHEMA + 1, PASSWORD);
    let err = server::leafbot::import(&s.app, &backup, PASSWORD).await.unwrap_err();
    assert!(format!("{err:#}").contains("Update Leaf Bot"), "{err:#}");

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bots").fetch_one(&s.app.hub.read).await.unwrap();
    assert_eq!(count, 1, "a refused import writes nothing");
    assert_eq!(std::fs::read_dir(&data).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(".leafbot")).count(), 0);
    s.shutdown().await;
}
