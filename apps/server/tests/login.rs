//! `login` with the real server program: the person types their email and the emailed code, and the running server
//! ends up linked to their account under its name, with the sign-in it used for that ended again. The account is a
//! stand-in that answers the sign-in, install-code and host routes as the real one does.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use std::io::Write as _;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};

const BIN: &str = env!("CARGO_BIN_EXE_openrustbot-server");
const EMAIL: &str = "ada@example.com";
const CODE: &str = "123456";
const TOKEN: &str = "session-token-ada";
const INSTALL_CODE: &str = "ABCDE-FGHJK-MNPQR-STUVW";

#[derive(Default)]
struct Seen {
    codes_mailed: Vec<String>,
    /// The names install codes were made for, by a signed-in caller.
    install_names: Vec<String>,
    claimed: Option<String>,
    signed_out: bool,
}

type Shared = Arc<Mutex<Seen>>;

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "))
}

async fn start(State(seen): State<Shared>, Json(body): Json<Value>) -> StatusCode {
    seen.lock().unwrap().codes_mailed.push(body["email"].as_str().unwrap_or_default().to_owned());
    StatusCode::NO_CONTENT
}

async fn verify(Json(body): Json<Value>) -> (StatusCode, Json<Value>) {
    if body["code"] != CODE {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_code" })));
    }
    (StatusCode::OK, Json(json!({ "user": { "id": "account-ada", "email": EMAIL }, "sessionId": "session-1", "token": TOKEN })))
}

async fn install_code(State(seen): State<Shared>, headers: HeaderMap, Json(body): Json<Value>) -> (StatusCode, Json<Value>) {
    if bearer(&headers) != Some(TOKEN) {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "unauthorized" })));
    }
    seen.lock().unwrap().install_names.push(body["name"].as_str().unwrap_or_default().to_owned());
    (StatusCode::CREATED, Json(json!({ "code": INSTALL_CODE, "expiresAt": 0 })))
}

async fn claim(State(seen): State<Shared>, Json(body): Json<Value>) -> (StatusCode, Json<Value>) {
    if body["code"] != INSTALL_CODE {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_code" })));
    }
    let id = body["hostId"].as_str().unwrap_or_default().to_owned();
    seen.lock().unwrap().claimed = Some(id.clone());
    (StatusCode::CREATED, Json(json!({ "hostId": id, "machineToken": "machine-token", "credentialId": "credential-1", "ownerId": "account-ada" })))
}

async fn host_ticket() -> Json<Value> {
    Json(json!({ "ticket": "host-ticket", "expiresAt": 0, "epoch": 0 }))
}

async fn jwks() -> Json<ticket::Jwks> {
    static SIGNER: std::sync::LazyLock<ticket::Signer> = std::sync::LazyLock::new(ticket::Signer::generate);
    Json(ticket::Jwks { keys: vec![SIGNER.jwk()] })
}

async fn sign_out(State(seen): State<Shared>, headers: HeaderMap) -> StatusCode {
    if bearer(&headers) == Some(TOKEN) {
        seen.lock().unwrap().signed_out = true;
    }
    StatusCode::NO_CONTENT
}

async fn stand_in() -> (String, Shared) {
    let seen = Shared::default();
    let app = Router::new()
        .route("/v1/auth/email/start", post(start))
        .route("/v1/auth/email/verify", post(verify))
        .route("/v1/servers/install-codes", post(install_code))
        .route("/v1/host/claim", post(claim))
        .route("/v1/host/ticket", post(host_ticket))
        .route("/v1/auth/signout", post(sign_out))
        .route("/.well-known/jwks.json", get(jwks))
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

/// Runs `login` with `typed` as what the person types, and its output.
async fn login(data: &std::path::Path, server: &str, account: &str, typed: &'static str) -> std::process::Output {
    let (data, server, account) = (data.to_owned(), server.to_owned(), account.to_owned());
    tokio::task::spawn_blocking(move || {
        let mut child = Command::new(BIN)
            .args(["login", "--name", "Test box", "--server", &server, "--account", &account, "--data-dir"])
            .arg(&data)
            .env_remove("OPENRUSTBOT_PUBLIC_URL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(typed.as_bytes()).unwrap();
        child.wait_with_output().unwrap()
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn login_links_the_running_server_with_the_persons_email_and_code() {
    let (account, seen) = stand_in().await;
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let mut server = Command::new(BIN)
        .args(["--engine", "script", "--listen", "127.0.0.1:0", "--data-dir"])
        .arg(&data)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    let running = loop {
        if let Some(local) = client::local::joined(&data).await {
            break local;
        }
        assert!(Instant::now() < deadline, "the server answers");
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let base = running.endpoint.base.clone();

    // A wrong code is asked again; the right one links the server.
    let out = login(&data, &base, &account, "ada@example.com\n000000\n123456\n").await;
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{said}{}", String::from_utf8_lossy(&out.stderr));
    assert!(said.contains("not right") && said.contains("connected to ada@example.com's account"), "{said}");
    {
        let seen = seen.lock().unwrap();
        assert_eq!(seen.codes_mailed, [EMAIL]);
        assert_eq!(seen.install_names, ["Test box"]);
        assert!(seen.claimed.is_some(), "the server claimed itself with the code");
        assert!(seen.signed_out, "the sign-in made for the code is ended");
    }
    let status = client::Api::new(running.endpoint.clone()).link_status().await.unwrap();
    assert!(status.linked && status.server == seen.lock().unwrap().claimed, "{status:?}");

    // Run again, it says so and asks nothing.
    let again = login(&data, &base, &account, "").await;
    assert!(again.status.success() && String::from_utf8_lossy(&again.stdout).contains("already linked"));
    assert_eq!(seen.lock().unwrap().codes_mailed.len(), 1);

    client::local::stop(server.id());
    server.wait().unwrap();
}
