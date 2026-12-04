//! Our own tools for the agents, served over MCP (Streamable HTTP, JSON answers) at `/mcp`.
//!
//! Each agent process gets its own key when its runner starts it; the key names the chat, bot and person the
//! process works for, so a tool never takes those from its arguments. The key reaches the CLI in a 0600 file
//! (never on the command line) and is forgotten when the process closes. The access key of the server does not
//! open `/mcp`, and a process key opens nothing else.

use crate::App;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rand::RngCore;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, RwLock};

pub const PATH: &str = "/mcp";

/// Whom a process key speaks for.
#[derive(Debug, Clone)]
pub struct Caller {
    pub chat: String,
    pub bot: String,
    pub person: String,
}

/// The process keys in use. In memory only: a restart starts new processes with new keys.
#[derive(Default)]
pub struct Keys(RwLock<HashMap<String, Caller>>);

impl Keys {
    /// A new key for a process that will work for `caller`.
    pub fn issue(&self, caller: Caller) -> String {
        let mut bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut bytes);
        let key: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        self.0.write().unwrap().insert(key.clone(), caller);
        key
    }

    pub fn revoke(&self, key: &str) {
        self.0.write().unwrap().remove(key);
    }

    fn find(&self, given: &str) -> Option<Caller> {
        // Compared whole for every key, so the time taken says nothing about any key.
        let keys = self.0.read().unwrap();
        let mut found = None;
        for (k, c) in keys.iter() {
            if crate::api::same(k.as_bytes(), given.as_bytes()) {
                found = Some(c.clone());
            }
        }
        found
    }
}

/// A tool an agent can call.
pub struct Tool {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
}

pub async fn handle(State(app): State<Arc<App>>, headers: HeaderMap, body: String) -> Response {
    let given = headers.get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|h| h.strip_prefix("Bearer "));
    let Some(caller) = given.and_then(|k| app.mcp_keys.find(k)) else {
        return (StatusCode::UNAUTHORIZED, "A process key is needed.").into_response();
    };
    let msg: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => return rpc_error(Value::Null, -32700, &format!("parse error: {e}")),
    };
    if msg.is_array() {
        return rpc_error(Value::Null, -32600, "batches are not supported");
    }
    // A notification or a response from the client needs no answer.
    let Some(id) = msg.get("id").cloned() else { return StatusCode::ACCEPTED.into_response() };
    if msg.get("method").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    let method = msg["method"].as_str().unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(json!({}));
    let result = match method {
        "initialize" => json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "openrustbot", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Tools of the openrustbot server this bot runs on.",
        }),
        "ping" => json!({}),
        "tools/list" => {
            let tools: Vec<Value> = crate::tools::list()
                .into_iter()
                .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": t.input_schema }))
                .collect();
            json!({ "tools": tools })
        }
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match crate::tools::call(&app, &caller, name, args).await {
                Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
                Err(e) => {
                    tracing::info!(tool = name, chat = caller.chat, "tool failed: {e:#}");
                    json!({ "content": [{ "type": "text", "text": format!("{e:#}") }], "isError": true })
                }
            }
        }
        // `server/discover` and anything newer: the CLI falls back to `initialize` on "method not found".
        other => return rpc_error(id, -32601, &format!("method not found: {other}")),
    };
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

fn rpc_error(id: Value, code: i64, message: &str) -> Response {
    Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })).into_response()
}
