//! A link the person asks about is read once from its page's head, through the same guards as a routine's fetch.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::extract::State;
use common::*;
use protocol::LinkPreview;

#[tokio::test]
async fn a_link_is_previewed_from_its_head_once_for_a_while() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let reads = Arc::new(AtomicUsize::new(0));
    const PAGE: &str = "<html><head><title>Bahçe</title><meta property=\"og:description\" content=\"Kesme çiçek &amp; saksı\"></head><body>x</body></html>";
    let site = axum::Router::new()
        .route(
            "/shop",
            axum::routing::get(|State(n): State<Arc<AtomicUsize>>| async move {
                n.fetch_add(1, Ordering::SeqCst);
                ([(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")], PAGE)
            }),
        )
        .route("/old", axum::routing::get(|| async { axum::response::Redirect::permanent("/shop") }))
        .route("/file", axum::routing::get(|| async { ([(axum::http::header::CONTENT_TYPE, "application/zip")], "PK") }))
        .with_state(reads.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, site).await.unwrap() });

    let ask = |url: String| {
        let s = &s;
        async move { s.http("GET", &format!("/api/link-preview?url={}", urlencoding(&url)), None, &[]).await }
    };
    let (status, body) = ask(format!("{base}/old")).await;
    assert_eq!(status, 200, "{body}");
    let p: LinkPreview = serde_json::from_str(&body).unwrap();
    assert_eq!(p.url, format!("{base}/shop"), "the address it was sent on to");
    assert_eq!((p.title.as_deref(), p.description.as_deref(), p.site.as_str()), (Some("Bahçe"), Some("Kesme çiçek & saksı"), "127.0.0.1"));
    ask(format!("{base}/old")).await;
    assert_eq!(reads.load(Ordering::SeqCst), 1, "kept for a while");

    assert_eq!(ask(format!("{base}/file")).await.0, 502, "not text");
    assert_eq!(ask("file:///etc/passwd".into()).await.0, 400);
    s.shutdown().await;
}

fn urlencoding(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}
