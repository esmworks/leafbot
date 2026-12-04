//! Provider keys: sealed at rest, never sent back, checked when given, and what a codezal bot says when its key or
//! model is missing.

mod common;

use common::*;
use protocol::MessageStatus;
use serde_json::json;
use sqlx::Row;

async fn providers(s: &Server) -> Vec<protocol::Provider> {
    let (status, body) = s.http("GET", "/api/providers", None, &[]).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

async fn put(s: &Server, provider: &str, body: serde_json::Value) -> (u16, String) {
    s.http("PUT", &format!("/api/providers/{provider}"), Some(&body.to_string()), &[]).await
}

async fn codezal_bot(s: &Server, model: &str) -> (u16, String) {
    let body = json!({ "name": "Hesap", "engine": "codezal", "model": model }).to_string();
    s.http("POST", "/api/bots", Some(&body), &[]).await
}

async fn failed_answer(s: &Server, feed: &mut Feed, chat: &str, nonce: &str) -> String {
    s.send(chat, nonce, "merhaba").await;
    loop {
        let (_, m) = feed.until_bot_message().await;
        if m.chat == chat && m.turn.is_some() {
            assert_eq!(m.status, MessageStatus::Failed);
            return m.error.unwrap();
        }
    }
}

#[tokio::test]
async fn keys_are_sealed_never_sent_back_and_checked() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let list = providers(&s).await;
    assert!(list.iter().any(|p| p.id == "openrouter") && list.iter().all(|p| !p.set));

    let secret = "sk-or-v1-very-secret";
    let (status, body) = put(&s, "openrouter", json!({ "key": secret })).await;
    assert_eq!(status, 200, "{body}");
    assert!(!body.contains(secret));
    let (_, listed) = s.http("GET", "/api/providers", None, &[]).await;
    assert!(!listed.contains(secret));
    assert!(providers(&s).await.iter().any(|p| p.id == "openrouter" && p.set));
    let sealed: Vec<u8> = sqlx::query("SELECT sealed FROM provider_keys").fetch_one(&s.app.hub.read).await.unwrap().get(0);
    assert!(!sealed.windows(secret.len()).any(|w| w == secret.as_bytes()), "the key is sealed in the database");

    for (provider, body, want) in [
        ("nope", json!({ "key": "k" }), 404),
        ("openrouter", json!({}), 400),
        ("openrouter", json!({ "key": "two words" }), 400),
        ("openai", json!({ "key": "k", "baseUrl": "https://example.com/v1" }), 400),
        ("custom", json!({ "key": "k" }), 400),
        ("custom", json!({ "baseUrl": "file:///etc/passwd" }), 400),
    ] {
        let (status, body) = put(&s, provider, body).await;
        assert_eq!(status, want, "{provider}: {body}");
    }
    // An endpoint of the person's own may need no key.
    let (status, body) = put(&s, "custom", json!({ "baseUrl": "http://127.0.0.1:11434/v1" })).await;
    assert_eq!(status, 200, "{body}");
    let custom = providers(&s).await.into_iter().find(|p| p.id == "custom").unwrap();
    assert!(custom.set);
    assert_eq!(custom.base_url.as_deref(), Some("http://127.0.0.1:11434/v1"));

    let (status, _) = s.http("DELETE", "/api/providers/openrouter", None, &[]).await;
    assert_eq!(status, 200);
    assert!(providers(&s).await.iter().any(|p| p.id == "openrouter" && !p.set));
    s.shutdown().await;

    // A key sealed under another secret key (a restore without it) reads as not set; nothing breaks.
    put_raw_key(dir.path()).await;
    let s = Server::start(dir.path()).await;
    assert!(providers(&s).await.iter().any(|p| p.id == "xai" && !p.set));
    s.shutdown().await;
}

/// Writes an xAI key sealed under a key other than the server's.
async fn put_raw_key(dir: &std::path::Path) {
    let other = tempfile::tempdir().unwrap();
    let sealer = server::secrets::Sealer::load(other.path(), None).unwrap();
    let s = Server::start(dir).await;
    let owner = s.app.owner.id.clone();
    let sealed = sealer.seal("xai-key", &server::secrets::provider_bound(&owner, "xai"));
    s.app.hub.put_provider_key(&owner, "xai", &sealed, None).await.unwrap();
    s.shutdown().await;
}

#[tokio::test]
async fn a_codezal_bot_says_what_it_needs() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (status, body) = codezal_bot(&s, "haiku").await;
    assert_eq!(status, 400, "a codezal model names its provider: {body}");
    let (status, body) = codezal_bot(&s, "deepseek/deepseek-flash").await;
    assert_eq!(status, 200, "{body}");
    let created: protocol::Created = serde_json::from_str(&body).unwrap();
    let (status, _) = s
        .http("PATCH", &format!("/api/bots/{}", created.bot.id), Some(&json!({ "model": "gpt-4o" }).to_string()), &[])
        .await;
    assert_eq!(status, 400);

    let mut feed = s.connect(None).await;
    let why = failed_answer(&s, &mut feed, &created.chat.id, "n1").await;
    assert!(why.contains("Add an API key for DeepSeek"), "{why}");

    // With a key the bot starts codezal; this server has none installed, and says so.
    let (status, _) = put(&s, "deepseek", json!({ "key": "ds-key" })).await;
    assert_eq!(status, 200);
    let why = failed_answer(&s, &mut feed, &created.chat.id, "n2").await;
    assert!(why.contains("/nonexistent/codezal is not there"), "{why}");
    assert!(!why.contains("ds-key"));
    s.shutdown().await;
}

#[tokio::test]
async fn a_subscription_provider_asks_for_its_own_key() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    assert!(providers(&s).await.iter().any(|p| p.id == "opencode-go" && !p.set));
    let (status, body) = codezal_bot(&s, "opencode-go/kimi-k3.1-pro").await;
    assert_eq!(status, 200, "{body}");
    let created: protocol::Created = serde_json::from_str(&body).unwrap();
    let mut feed = s.connect(None).await;
    let why = failed_answer(&s, &mut feed, &created.chat.id, "n1").await;
    assert!(why.contains("Add an API key for OpenCode Go"), "{why}");
    s.shutdown().await;
}
