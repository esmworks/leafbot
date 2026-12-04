//! More than one person on a server: linking it to an account service, people coming in with tickets and paired
//! devices, nobody reaching another person's bots, chats, notes or routines, and access ending when the account
//! service says so.

mod common;

use common::*;
use openrustbot_account::mail::Memory;
use protocol::account::*;
use protocol::{DeviceToken, ServerMsg};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Accounts {
    addr: std::net::SocketAddr,
    mail: Arc<Memory>,
    _dir: tempfile::TempDir,
}

impl Accounts {
    async fn start() -> Accounts {
        let dir = tempfile::tempdir().unwrap();
        let mail = Arc::new(Memory::default());
        let app = openrustbot_account::open(openrustbot_account::Config {
            data_dir: dir.path().to_owned(),
            issuer: "https://account.example.com".into(),
            mailer: mail.clone(),
            clock: openrustbot_account::system_clock(),
        })
        .await
        .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(openrustbot_account::serve(app, listener, std::future::pending()));
        Accounts { addr, mail, _dir: dir }
    }

    fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    async fn http(&self, method: &str, path: &str, token: Option<&str>, body: Option<Value>) -> (u16, String) {
        let body = body.map(|b| b.to_string()).unwrap_or_default();
        let mut req = format!("{method} {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n", body.len());
        if let Some(t) = token {
            req.push_str(&format!("Authorization: Bearer {t}\r\n"));
        }
        req.push_str("\r\n");
        req.push_str(&body);
        let mut stream = tokio::net::TcpStream::connect(self.addr).await.unwrap();
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut out = String::new();
        stream.read_to_string(&mut out).await.unwrap();
        (out[9..12].parse().unwrap(), out.split_once("\r\n\r\n").map(|(_, b)| b.to_owned()).unwrap_or_default())
    }

    async fn ok<T: serde::de::DeserializeOwned>(&self, method: &str, path: &str, token: &str, body: Option<Value>) -> T {
        let (status, text) = self.http(method, path, Some(token), body).await;
        assert!(status == 200, "{method} {path}: {status} {text}");
        serde_json::from_str(&text).unwrap()
    }

    async fn sign_in(&self, address: &str) -> SignedIn {
        assert_eq!(self.http("POST", "/v1/signin/start", None, Some(json!({ "email": address }))).await.0, 204);
        let code = self.mail.last_to(address).unwrap().subject.split(' ').next().unwrap().to_owned();
        let (status, text) = self.http("POST", "/v1/signin/finish", None, Some(json!({ "email": address, "code": code, "device": "Mac" }))).await;
        assert_eq!(status, 200, "{text}");
        serde_json::from_str(&text).unwrap()
    }

    /// Has `who` invited to the server and accept.
    async fn join(&self, server: &str, by: &str, who: &SignedIn, person: Option<&str>) {
        let invite: Invite = self.ok("POST", &format!("/v1/servers/{server}/invites"), by, Some(json!({ "email": who.account.email, "role": "member", "person": person }))).await;
        let _: AccountServer = self.ok("POST", &format!("/v1/invites/{}/accept", invite.id), &who.token, None).await;
    }
}

/// A request to the server as whoever `token` is; an empty token sends none.
async fn as_(s: &Server, token: &str, method: &str, path: &str, body: Option<Value>) -> (u16, String) {
    let auth = if token.is_empty() { String::new() } else { format!("Bearer {token}") };
    let body = body.map(|b| b.to_string());
    s.http(method, path, body.as_deref(), &[("Authorization", &auth)]).await
}

/// A device session on the server for someone signed in to the account service.
async fn device(s: &Server, a: &Accounts, server: &str, who: &SignedIn, device: &str) -> DeviceToken {
    let t: Ticket = a.ok("POST", &format!("/v1/servers/{server}/tickets"), &who.token, None).await;
    let (status, text) = as_(s, "", "POST", "/api/sessions/ticket", Some(json!({ "ticket": t.token, "device": device }))).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

async fn until<F: AsyncFnMut() -> bool>(what: &str, mut check: F) {
    for _ in 0..100 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{what} did not happen in time");
}

async fn call(s: &Server, key: &str, tool: &str, args: Value) -> (bool, String) {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } });
    let (status, text) = s.http("POST", "/mcp", Some(&body.to_string()), &[("Authorization", &format!("Bearer {key}"))]).await;
    assert_eq!(status, 200, "{text}");
    let r: Value = serde_json::from_str(&text).unwrap();
    (r["result"]["isError"] == true, r["result"]["content"][0]["text"].as_str().unwrap_or_default().to_owned())
}

#[tokio::test]
async fn people_on_one_server_see_only_their_own() {
    let a = Accounts::start().await;
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start_with(dir.path(), |c| {
        c.public_url = Some("https://bots.example.com".into());
        c.access_poll = Duration::from_millis(100);
    })
    .await;
    let ada = a.sign_in("ada@example.com").await;
    let bob = a.sign_in("bob@example.com").await;
    let carol = a.sign_in("carol@example.com").await;
    let link: LinkToken = a.ok("POST", "/v1/servers", &ada.token, Some(json!({ "name": "Home" }))).await;
    let server = link.server.clone();

    // Only the owner links; the link names the owner's person, so the account's owner is the server's owner.
    let (status, text) = as_(&s, KEY, "POST", "/api/link", Some(json!({ "service": a.url(), "token": link.token }))).await;
    assert_eq!(status, 200, "{text}");
    let st: protocol::LinkStatus = serde_json::from_str(&text).unwrap();
    assert!(st.linked && st.server.as_deref() == Some(server.as_str()) && st.url.as_deref() == Some("https://bots.example.com"), "{st:?}");
    let servers: AccountServers = a.ok("GET", "/v1/servers", &ada.token, None).await;
    assert_eq!(servers.servers[0].url.as_deref(), Some("https://bots.example.com"));
    let owner = s.app.owner.id.clone();
    let ada_dev = device(&s, &a, &server, &ada, "Mac").await;
    assert_eq!(ada_dev.me.id, owner);
    assert!(ada_dev.expires_at.is_some());

    // Bob is invited; an invite naming the owner's person still makes Carol a person of her own.
    a.join(&server, &ada.token, &bob, None).await;
    a.join(&server, &ada.token, &carol, Some(&owner)).await;
    let bob_dev = device(&s, &a, &server, &bob, "Mac").await;
    let carol_dev = device(&s, &a, &server, &carol, "Mac").await;
    assert!(bob_dev.me.id != owner && carol_dev.me.id != owner && bob_dev.me.id != carol_dev.me.id);
    let (b, c) = (bob_dev.token.as_str(), carol_dev.token.as_str());
    let (status, text) = as_(&s, b, "GET", "/api/state", None).await;
    assert_eq!(status, 200, "{text}");
    let state: protocol::ServerState = serde_json::from_str(&text).unwrap();
    assert_eq!(state.me.id, bob_dev.me.id);
    assert!(state.bots.is_empty() && state.chats.is_empty());
    let roles: Vec<_> = state.people.iter().map(|p| (p.id == owner, p.role)).collect();
    assert_eq!(roles, vec![(true, Role::Owner), (false, Role::Member), (false, Role::Member)]);

    // What the owner has.
    let ada_chat = s.chat().await;
    let ada_bot = s.app.hub.chat(&ada_chat).await.unwrap().unwrap().bot.id.clone();
    let (_, text) = as_(&s, KEY, "POST", "/api/groups", Some(json!({ "name": "Work" }))).await;
    let ada_group = serde_json::from_str::<Value>(&text).unwrap()["id"].as_str().unwrap().to_owned();
    let (_, text) = as_(&s, KEY, "POST", "/api/notes", Some(json!({ "text": "Ada likes tea." }))).await;
    let ada_note = serde_json::from_str::<Value>(&text).unwrap()["id"].as_str().unwrap().to_owned();
    let routine = json!({ "name": "Morning", "prompt": "Hello", "schedule": { "type": "daily", "time": "08:00" }, "timezone": "UTC" });
    let (status, text) = as_(&s, KEY, "POST", &format!("/api/bots/{ada_bot}/routines"), Some(routine.clone())).await;
    assert_eq!(status, 200, "{text}");
    let ada_routine = serde_json::from_str::<Value>(&text).unwrap()["id"].as_str().unwrap().to_owned();
    let mut ada_feed = s.connect(None).await;
    s.send(&ada_chat, "n-ada", "a secret of Ada").await;
    ada_feed.until_bot_message().await;

    // Bob reaches none of it, by any route.
    let tries: Vec<(&str, String, Option<Value>)> = vec![
        ("POST", format!("/api/chats/{ada_chat}/messages"), Some(json!({ "clientNonce": "x", "text": "hi" }))),
        ("POST", format!("/api/chats/{ada_chat}/stop"), None),
        ("POST", format!("/api/chats/{ada_chat}/continue"), None),
        ("PATCH", format!("/api/chats/{ada_chat}"), Some(json!({ "title": "Mine" }))),
        ("PATCH", format!("/api/bots/{ada_bot}"), Some(json!({ "name": "Mine" }))),
        ("POST", format!("/api/bots/{ada_bot}/chats"), Some(json!({}))),
        ("GET", format!("/api/bots/{ada_bot}/notes"), None),
        ("POST", format!("/api/bots/{ada_bot}/notes"), Some(json!({ "text": "x" }))),
        ("POST", format!("/api/bots/{ada_bot}/routines"), Some(routine.clone())),
        ("PATCH", format!("/api/notes/{ada_note}"), Some(json!({ "text": "changed" }))),
        ("DELETE", format!("/api/notes/{ada_note}"), None),
        ("PATCH", format!("/api/groups/{ada_group}"), Some(json!({ "name": "Mine" }))),
        ("DELETE", format!("/api/groups/{ada_group}"), None),
        ("PATCH", format!("/api/routines/{ada_routine}"), Some(json!({ "name": "Mine" }))),
        ("DELETE", format!("/api/routines/{ada_routine}"), None),
        ("POST", format!("/api/routines/{ada_routine}/run"), None),
        ("GET", format!("/api/routines/{ada_routine}/runs"), None),
        ("GET", "/api/link".into(), None),
        ("POST", "/api/link".into(), Some(json!({ "service": a.url(), "token": "x.y" }))),
        ("DELETE", "/api/link".into(), None),
    ];
    for (method, path, body) in tries {
        let (status, text) = as_(&s, b, method, &path, body).await;
        assert!((400..500).contains(&status) && status != 401, "{method} {path}: {status} {text}");
    }
    let (_, text) = as_(&s, b, "GET", "/api/notes", None).await;
    assert!(!text.contains("tea"), "{text}");
    let (_, text) = as_(&s, b, "GET", "/api/routines", None).await;
    assert_eq!(text, "[]");
    let (_, text) = as_(&s, b, "GET", "/api/providers", None).await;
    assert!(!text.contains("\"set\":true"), "{text}");

    // Bob's own bot works, and his feed carries nothing of Ada's, from the start or live.
    let (status, text) = as_(&s, b, "POST", "/api/bots", Some(json!({ "name": "Bobbot" }))).await;
    assert_eq!(status, 200, "{text}");
    let created: protocol::Created = serde_json::from_str(&text).unwrap();
    let mut bob_feed = s.connect_as(b, None).await;
    s.send(&ada_chat, "n-ada-2", "another secret").await;
    let (status, text) = as_(&s, b, "POST", &format!("/api/chats/{}/messages", created.chat.id), Some(json!({ "clientNonce": "n-bob", "text": "hello" }))).await;
    assert_eq!(status, 200, "{text}");
    let (seen, answer) = bob_feed.until_bot_message().await;
    assert_eq!(answer.chat, created.chat.id);
    let all = serde_json::to_string(&seen).unwrap();
    assert!(!all.contains(&ada_chat) && !all.contains(&ada_bot) && !all.contains("secret") && !all.contains(&ada_routine), "{all}");

    // Bob's agent sees only Bob's bots, and cannot reach Ada's.
    let key = s.app.mcp_keys.issue(server::mcp::Caller { chat: created.chat.id.clone(), bot: created.bot.id.clone(), person: bob_dev.me.id.clone() });
    let (_, list) = call(&s, &key, "bots_list", json!({})).await;
    assert!(!list.contains(&ada_bot) && !list.contains("Claude"), "{list}");
    let (failed, text) = call(&s, &key, "bot_send", json!({ "bot": ada_bot, "message": "hi" })).await;
    assert!(failed, "{text}");
    let (failed, text) = call(&s, &key, "bot_chats_read", json!({ "bot": ada_bot })).await;
    assert!(failed, "{text}");
    let (_, text) = call(&s, &key, "memory_search", json!({ "query": "tea" })).await;
    assert!(!text.contains("tea"), "{text}");
    let (_, text) = call(&s, &key, "routines_list", json!({})).await;
    assert!(!text.contains(&ada_routine), "{text}");

    // A phone pairs with a code from the QR code, once.
    let (status, text) = as_(&s, b, "POST", "/api/pair", None).await;
    assert_eq!(status, 200, "{text}");
    let code: PairCode = serde_json::from_str(&text).unwrap();
    assert_eq!((code.url.as_str(), code.server.as_deref()), ("https://bots.example.com", Some(server.as_str())));
    let pair = json!({ "code": code.code, "device": "iPhone" });
    let (status, text) = as_(&s, "", "POST", "/api/sessions/pair", Some(pair.clone())).await;
    assert_eq!(status, 200, "{text}");
    let phone: DeviceToken = serde_json::from_str(&text).unwrap();
    assert_eq!((phone.me.id.as_str(), phone.expires_at), (bob_dev.me.id.as_str(), None));
    assert_eq!(as_(&s, "", "POST", "/api/sessions/pair", Some(pair)).await.0, 401, "used");
    // The public address is a name the server answers to; others are not.
    assert_eq!(s.http("GET", "/api/health", None, &[("Host", "bots.example.com")]).await.0, 200);
    assert_eq!(s.http("GET", "/api/health", None, &[("Host", "evil.example.com")]).await.0, 403);

    // Each device has its session; ending one signs out that device only.
    let (_, text) = as_(&s, b, "GET", "/api/sessions", None).await;
    let list: protocol::ServerSessions = serde_json::from_str(&text).unwrap();
    assert_eq!(list.sessions.iter().map(|x| (x.device.as_str(), x.current)).collect::<Vec<_>>(), vec![("Mac", true), ("iPhone", false)]);
    assert_eq!(as_(&s, &phone.token, "DELETE", &format!("/api/sessions/{}", bob_dev.session), None).await.0, 204);
    assert_eq!(as_(&s, b, "GET", "/api/state", None).await.0, 401);
    assert_eq!(as_(&s, &phone.token, "GET", "/api/state", None).await.0, 200);
    // Bob's open feed closes with his session.
    loop {
        match tokio::time::timeout(Duration::from_secs(5), futures_util::StreamExt::next(&mut bob_feed.ws)).await.expect("feed closes") {
            None | Some(Err(_)) | Some(Ok(tokio_tungstenite::tungstenite::Message::Close(_))) => break,
            Some(Ok(_)) => {}
        }
    }

    // Signing a device out of the account ends the server session made from its ticket.
    assert_eq!(a.http("POST", "/v1/signout", Some(&carol.token), None).await.0, 204);
    until("Carol's session ends", async || as_(&s, c, "GET", "/api/state", None).await.0 == 401).await;

    // Removing Bob at the account service ends all his devices, the paired one too; his data stays.
    let members: Members = a.ok("GET", &format!("/v1/servers/{server}/members"), &ada.token, None).await;
    let bob_member = members.members.iter().find(|m| m.account == bob.account.id).unwrap().id.clone();
    assert_eq!(a.http("DELETE", &format!("/v1/servers/{server}/members/{bob_member}"), Some(&ada.token), None).await.0, 204);
    until("Bob is removed", async || as_(&s, &phone.token, "GET", "/api/state", None).await.0 == 401).await;
    assert!(s.app.hub.chat(&created.chat.id).await.unwrap().is_some());
    let (_, text) = as_(&s, &ada_dev.token, "GET", "/api/people", None).await;
    assert!(!text.contains(&bob_dev.me.id), "{text}");

    // Unlinking signs out everyone who came through the account; the access key stays.
    assert_eq!(as_(&s, KEY, "DELETE", "/api/link", None).await.0, 204);
    assert_eq!(as_(&s, &ada_dev.token, "GET", "/api/state", None).await.0, 401);
    assert_eq!(as_(&s, KEY, "GET", "/api/state", None).await.0, 200);
    let (status, text) = as_(&s, "", "POST", "/api/sessions/ticket", Some(json!({ "ticket": "a.b.c", "device": "Mac" }))).await;
    assert!(status == 400 && text.contains("not linked"), "{text}");
    drop(ada_feed);
    s.shutdown().await;
    let _ = ServerMsg::Unknown;
}
