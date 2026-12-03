//! HTTP routes and the WebSocket.
//!
//! Every `/api` route but `/api/health` needs `Authorization: Bearer <access key>`; the key is never read
//! from the URL. `Host` must be a name the server answers to, so a web page cannot reach it through DNS
//! rebinding; a request with an `Origin` header must come from such a name too (`Origin: null` is refused).
//! Native clients send no `Origin`.

use crate::App;
use crate::runner::Command;
use axum::extract::ws::{Message as WsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use protocol::{ApiError, ClientMsg, ErrorCode, Person, SendMessage, ServerMsg};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

type AppState = Arc<App>;

pub fn router(app: AppState) -> Router {
    let api = Router::new()
        .route("/api/state", get(state))
        .route("/api/chats/{chat}/messages", post(send_message))
        .route("/api/chats/{chat}/stop", post(stop))
        .route("/api/chats/{chat}/continue", post(continue_turn))
        .route(protocol::WS_PATH, get(ws))
        .route_layer(middleware::from_fn_with_state(app.clone(), authenticate));
    Router::new()
        .route("/api/health", get(health))
        .merge(api)
        .layer(middleware::from_fn_with_state(app.clone(), check_host))
        .with_state(app)
}

pub struct Failure(StatusCode, ErrorCode, String);

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(ApiError { code: self.1, message: self.2 })).into_response()
    }
}

impl From<anyhow::Error> for Failure {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!("request failed: {e:#}");
        Failure(StatusCode::INTERNAL_SERVER_ERROR, ErrorCode::Internal, "Something went wrong on the server.".into())
    }
}

fn not_found() -> Failure {
    Failure(StatusCode::NOT_FOUND, ErrorCode::NotFound, "No such chat.".into())
}

async fn check_host(State(app): State<AppState>, req: Request, next: Next) -> Response {
    let allowed = |host: &str| {
        let name = host_name(host);
        matches!(name, "127.0.0.1" | "localhost" | "[::1]") || app.config.extra_hosts.iter().any(|h| h == name)
    };
    let headers = req.headers();
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    if !allowed(host) {
        return Failure(StatusCode::FORBIDDEN, ErrorCode::Forbidden, "Unknown host.".into()).into_response();
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let origin = origin.to_str().unwrap_or("null");
        let host_part = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"));
        if !host_part.is_some_and(allowed) {
            return Failure(StatusCode::FORBIDDEN, ErrorCode::Forbidden, "Requests from web pages are not accepted.".into())
                .into_response();
        }
    }
    next.run(req).await
}

/// `example.com:8080` → `example.com`; `[::1]:8080` → `[::1]`.
fn host_name(host: &str) -> &str {
    if host.starts_with('[') {
        return host.find(']').map(|i| &host[..=i]).unwrap_or(host);
    }
    host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host)
}

/// Checks the bearer key and passes the person it belongs to on to the handler.
async fn authenticate(State(app): State<AppState>, mut req: Request, next: Next) -> Response {
    let given = bearer(req.headers());
    if !given.is_some_and(|k| same(k.as_bytes(), app.access_key.as_bytes())) {
        return Failure(StatusCode::UNAUTHORIZED, ErrorCode::Unauthorized, "A valid access key is needed.".into())
            .into_response();
    }
    // The access key belongs to the owner; per-device sessions for other people come later.
    req.extensions_mut().insert(app.owner.clone());
    next.run(req).await
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")
}

/// Compares without stopping at the first difference, so the time taken says nothing about the key.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "version": env!("CARGO_PKG_VERSION"), "protocol": protocol::PROTOCOL_VERSION }))
}

async fn state(State(app): State<AppState>, axum::Extension(me): axum::Extension<Person>) -> Result<Json<protocol::ServerState>, Failure> {
    Ok(Json(protocol::ServerState {
        bots: app.hub.bots(&me.id).await?,
        chats: app.hub.chats(&me.id).await?,
        me,
        server_version: env!("CARGO_PKG_VERSION").into(),
    }))
}

async fn visible_chat(app: &App, me: &Person, chat: &str) -> Result<crate::hub::ChatRow, Failure> {
    match app.hub.chat(chat).await? {
        Some(c) if c.owner == me.id => Ok(c),
        _ => Err(not_found()),
    }
}

async fn send_message(
    State(app): State<AppState>,
    axum::Extension(me): axum::Extension<Person>,
    Path(chat): Path<String>,
    body: Result<Json<SendMessage>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<protocol::Sent>, Failure> {
    let Json(body) = body.map_err(|e| Failure(StatusCode::BAD_REQUEST, ErrorCode::BadRequest, e.body_text()))?;
    let text = body.text.trim();
    if text.is_empty() || body.client_nonce.is_empty() || body.client_nonce.len() > 100 {
        return Err(Failure(StatusCode::BAD_REQUEST, ErrorCode::BadRequest, "Text and clientNonce are needed.".into()));
    }
    let chat = visible_chat(&app, &me, &chat).await?;
    let sent = app.hub.add_person_message(&chat.id, &me, &body.client_nonce, text).await?;
    if sent.created {
        app.runners.send(&chat, Command::Message(text.to_owned())).await;
    }
    Ok(Json(sent))
}

async fn stop(State(app): State<AppState>, axum::Extension(me): axum::Extension<Person>, Path(chat): Path<String>) -> Result<StatusCode, Failure> {
    let chat = visible_chat(&app, &me, &chat).await?;
    app.runners.send(&chat, Command::Stop).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn continue_turn(
    State(app): State<AppState>,
    axum::Extension(me): axum::Extension<Person>,
    Path(chat): Path<String>,
) -> Result<StatusCode, Failure> {
    let chat = visible_chat(&app, &me, &chat).await?;
    if app.hub.chats(&me.id).await?.iter().any(|c| c.id == chat.id && c.running_turn.is_some()) {
        return Err(Failure(StatusCode::CONFLICT, ErrorCode::Busy, "A turn is already running.".into()));
    }
    app.runners.send(&chat, Command::Continue).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn ws(State(app): State<AppState>, axum::Extension(me): axum::Extension<Person>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.on_upgrade(move |socket| async move {
        if let Err(e) = stream(app, me, socket).await {
            tracing::debug!("socket closed: {e:#}");
        }
    })
}

/// Waits for `subscribe`, sends `hello` with the backlog and running turns, then the live feed.
async fn stream(app: AppState, me: Person, mut socket: WebSocket) -> anyhow::Result<()> {
    let since = loop {
        let first = tokio::time::timeout(Duration::from_secs(10), socket.recv()).await?;
        match first {
            Some(Ok(WsMessage::Text(t))) => match serde_json::from_str::<ClientMsg>(t.as_str())? {
                ClientMsg::Subscribe { since } => break since,
            },
            Some(Ok(WsMessage::Ping(_) | WsMessage::Pong(_))) => continue,
            _ => anyhow::bail!("expected subscribe"),
        }
    };
    let visible: HashSet<String> = app.hub.chats(&me.id).await?.into_iter().map(|c| c.id).collect();
    let shows = |msg: &ServerMsg| match chat_of(msg) {
        Some(chat) => visible.contains(chat),
        None => true,
    };
    let (first, mut feed) = app.hub.subscribe(since).await?;
    for msg in first.iter().filter(|m| shows(m)) {
        socket.send(WsMessage::Text(serde_json::to_string(msg)?.into())).await?;
    }
    let mut ping = tokio::time::interval(Duration::from_secs(25));
    ping.tick().await;
    let mut stopping = app.stopping.subscribe();
    loop {
        tokio::select! {
            _ = async { stopping.wait_for(|s| *s).await.map(|_| ()) } => {
                let _ = socket.send(WsMessage::Close(None)).await;
                return Ok(());
            }
            msg = feed.recv() => match msg {
                Ok(msg) => {
                    if shows(&msg) {
                        socket.send(WsMessage::Text(serde_json::to_string(&*msg)?.into())).await?;
                    }
                }
                // Too slow to keep up: close, and the client catches up with `since` on reconnect.
                Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => anyhow::bail!("client lagged by {n} events"),
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return Ok(()),
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(WsMessage::Close(_))) | None => return Ok(()),
                Some(Err(e)) => return Err(e.into()),
                Some(Ok(_)) => {}
            },
            _ = ping.tick() => socket.send(WsMessage::Ping(Vec::new().into())).await?,
        }
    }
}

fn chat_of(msg: &ServerMsg) -> Option<&str> {
    match msg {
        ServerMsg::Message { message, .. } => Some(&message.chat),
        ServerMsg::TurnStarted { chat, .. }
        | ServerMsg::Delta { chat, .. }
        | ServerMsg::Tool { chat, .. }
        | ServerMsg::TurnSnapshot { chat, .. } => Some(chat),
        ServerMsg::Hello { .. } | ServerMsg::Unknown => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_names_drop_the_port() {
        assert_eq!(host_name("127.0.0.1:7420"), "127.0.0.1");
        assert_eq!(host_name("[::1]:7420"), "[::1]");
        assert_eq!(host_name("localhost"), "localhost");
    }

    #[test]
    fn keys_compare_whole() {
        assert!(same(b"abc", b"abc"));
        assert!(!same(b"abc", b"abd"));
        assert!(!same(b"abc", b"ab"));
    }
}
