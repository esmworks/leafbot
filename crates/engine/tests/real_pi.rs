//! Turns against the real `pi` CLI, with a model and an MCP server faked in this test (no provider, no cost).
//! Ignored by default because they need the binary:
//!
//! ```sh
//! ORB_PI_BIN=/path/to/pi ORB_RECORD=/tmp/pi.jsonl cargo test -p engine --test real_pi -- --ignored --nocapture
//! ```

use engine::pi::{Pi, PiConfig, Provider};
use engine::{ChatSetup, Driver, End, Event, McpEndpoint};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

/// What the fake servers saw: the `Authorization` header of every model request, and every MCP call.
#[derive(Default)]
struct Seen {
    model_auth: Vec<String>,
    mcp: Vec<String>,
}

const MCP_KEY: &str = "mcp-key-for-this-process";

async fn serve() -> (u16, Arc<Mutex<Seen>>) {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let s = seen.clone();
    tokio::spawn(async move {
        while let Ok((conn, _)) = listener.accept().await {
            tokio::spawn(answer(conn, s.clone()));
        }
    });
    (port, seen)
}

async fn answer(conn: TcpStream, seen: Arc<Mutex<Seen>>) {
    let mut conn = BufReader::new(conn);
    let mut head = String::new();
    let (mut path, mut auth, mut len) = (String::new(), String::new(), 0usize);
    loop {
        head.clear();
        if conn.read_line(&mut head).await.unwrap_or(0) == 0 {
            return;
        }
        let line = head.trim_end();
        if line.is_empty() {
            break;
        }
        if path.is_empty() {
            path = line.split(' ').nth(1).unwrap_or("").to_owned();
        } else if let Some((k, v)) = line.split_once(':') {
            match k.trim().to_ascii_lowercase().as_str() {
                "authorization" => auth = v.trim().to_owned(),
                "content-length" => len = v.trim().parse().unwrap_or(0),
                _ => {}
            }
        }
    }
    let mut body = vec![0; len];
    if conn.read_exact(&mut body).await.is_err() {
        return;
    }
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let mut conn = conn.into_inner();
    if path.ends_with("/mcp") {
        return mcp(&mut conn, &auth, &body, &seen).await;
    }
    seen.lock().unwrap().model_auth.push(auth);
    let messages = body["messages"].as_array().cloned().unwrap_or_default();
    let last = messages.last().cloned().unwrap_or(Value::Null);
    let text = match &last["content"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect(),
        _ => String::new(),
    };
    if last["role"] == "user" && text == "REJECT" {
        let body = r#"{"error":{"message":"Incorrect API key provided","type":"invalid_request_error","code":"invalid_api_key"}}"#;
        let _ = conn
            .write_all(format!("HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes())
            .await;
        return;
    }
    let _ = conn.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n").await;
    let chunk = |delta: Value, finish: Value| {
        json!({ "id": "c1", "object": "chat.completion.chunk", "created": 0, "model": "mock",
                "choices": [{ "index": 0, "delta": delta, "finish_reason": finish }] })
    };
    let (chunks, pause): (Vec<Value>, u64) = if last["role"] == "tool" {
        let said: String = match &last["content"] {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        (say(&format!("tool said: {said}"), chunk), 5)
    } else if let Some(t) = text.strip_prefix("MCP: ") {
        let call = json!({ "index": 0, "id": "call_1", "type": "function", "function": { "name": "mcp__openrustbot__echo", "arguments": "" } });
        (
            vec![
                chunk(json!({ "role": "assistant", "tool_calls": [call] }), Value::Null),
                chunk(json!({ "tool_calls": [{ "index": 0, "function": { "arguments": json!({ "text": t }).to_string() } }] }), Value::Null),
                chunk(json!({}), json!("tool_calls")),
            ],
            5,
        )
    } else if text == "SLOW" {
        ((1..=400).map(|i| chunk(json!({ "content": format!("{i}\n") }), Value::Null)).collect(), 30)
    } else {
        (say(&format!("ok: {text}"), chunk), 5)
    };
    for c in chunks {
        tokio::time::sleep(Duration::from_millis(pause)).await;
        if conn.write_all(format!("data: {c}\n\n").as_bytes()).await.is_err() {
            return;
        }
    }
    let _ = conn.write_all(b"data: [DONE]\n\n").await;
}

fn say(text: &str, chunk: impl Fn(Value, Value) -> Value) -> Vec<Value> {
    let mut out = vec![chunk(json!({ "role": "assistant", "content": "" }), Value::Null)];
    let chars: Vec<char> = text.chars().collect();
    for piece in chars.chunks(chars.len().div_ceil(3).max(1)) {
        out.push(chunk(json!({ "content": piece.iter().collect::<String>() }), Value::Null));
    }
    out.push(chunk(json!({}), json!("stop")));
    out
}

async fn mcp(conn: &mut TcpStream, auth: &str, msg: &Value, seen: &Mutex<Seen>) {
    seen.lock().unwrap().mcp.push(format!("{} {}", auth == format!("Bearer {MCP_KEY}"), msg["method"]));
    let reply = |status: &str, body: String| format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    if auth != format!("Bearer {MCP_KEY}") {
        let _ = conn.write_all(reply("401 Unauthorized", "{}".into()).as_bytes()).await;
        return;
    }
    let Some(id) = msg.get("id").cloned() else {
        let _ = conn.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        return;
    };
    let result = match msg["method"].as_str().unwrap_or("") {
        "initialize" => json!({ "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                                "capabilities": { "tools": {} }, "serverInfo": { "name": "fake", "version": "0" } }),
        "tools/list" => json!({ "tools": [{ "name": "echo", "description": "Echo text.",
                                "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] } }] }),
        "tools/call" => json!({ "content": [{ "type": "text", "text": format!("echo:{}", msg["params"]["arguments"]["text"].as_str().unwrap_or("")) }] }),
        "ping" => json!({}),
        other => {
            let body = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("method not found: {other}") } });
            let _ = conn.write_all(reply("200 OK", body.to_string()).as_bytes()).await;
            return;
        }
    };
    let body = json!({ "jsonrpc": "2.0", "id": id, "result": result });
    let _ = conn.write_all(reply("200 OK", body.to_string()).as_bytes()).await;
}

fn config() -> PiConfig {
    PiConfig {
        bin: std::env::var_os("ORB_PI_BIN").map(Into::into).unwrap_or_else(|| "pi".into()),
        transcript: std::env::var_os("ORB_RECORD").map(Into::into),
    }
}

fn setup(dir: &std::path::Path, model: &str, port: u16) -> ChatSetup {
    ChatSetup {
        workdir: dir.join("work"),
        private_dir: dir.join("private"),
        session_id: uuid::Uuid::new_v4().to_string(),
        resume: false,
        model: Some(model.into()),
        instructions: Some("Answer briefly.".into()),
        mcp: Some(McpEndpoint { url: format!("http://127.0.0.1:{port}/mcp"), key: MCP_KEY.into() }),
    }
}

/// Runs a turn to its end, stopping it after `stop_after` text events when given.
async fn turn(driver: &mut Driver, text: &str, stop_after: Option<usize>) -> (String, Vec<String>, End) {
    driver.start_turn(text).await.unwrap();
    let (mut said, mut tools, mut texts) = (String::new(), vec![], 0);
    loop {
        let event = tokio::time::timeout(Duration::from_secs(120), driver.next_event()).await.expect("turn ends").unwrap();
        match event {
            Event::Text(t) => {
                said.push_str(&t);
                texts += 1;
                if stop_after == Some(texts) {
                    driver.stop().await.unwrap();
                }
            }
            Event::ToolStarted { name, .. } => tools.push(name),
            Event::ToolEnded { failed, .. } => assert!(!failed, "a tool failed"),
            Event::Ended(end) => return (said, tools, end),
        }
    }
}

#[tokio::test]
#[ignore = "needs the pi binary (ORB_PI_BIN)"]
async fn own_endpoint_answers_uses_tools_fails_on_a_bad_key_and_stops() {
    let dir = tempfile::tempdir().unwrap();
    let (port, seen) = serve().await;
    // A key with the characters Pi would otherwise read as a variable and a command.
    let key = "!mock-$HOME-key";
    let provider = Provider { id: "custom".into(), api_key: key.into(), base_url: Some(format!("http://127.0.0.1:{port}/v1")) };
    let mut driver = Driver::Pi(Box::new(Pi::new(config(), setup(dir.path(), "custom/mock", port), provider)));

    let (said, _, end) = turn(&mut driver, "hello one", None).await;
    assert_eq!(end, End::Done);
    assert_eq!(said, "ok: hello one");
    assert_eq!(seen.lock().unwrap().model_auth, [format!("Bearer {key}")], "the key reached the model as written");

    let (said, tools, end) = turn(&mut driver, "MCP: ping", None).await;
    assert_eq!(end, End::Done);
    assert_eq!(tools, ["mcp__openrustbot__echo"]);
    assert!(said.contains("echo:ping"), "{said}");
    assert!(seen.lock().unwrap().mcp.iter().all(|c| c.starts_with("true ")), "{:?}", seen.lock().unwrap().mcp);

    let (said, _, end) = turn(&mut driver, "REJECT", None).await;
    println!("REJECT -> {end:?} {said:?}");
    assert!(matches!(&end, End::Failed(why) if why.contains("401") || why.to_lowercase().contains("key")), "{end:?}");

    let (said, _, end) = turn(&mut driver, "SLOW", Some(5)).await;
    assert_eq!(end, End::Stopped, "{said}");
    assert!(!said.contains("400"), "the answer stopped early");

    let (said, _, end) = turn(&mut driver, "after the stop", None).await;
    assert_eq!((said.as_str(), end), ("ok: after the stop", End::Done));
    driver.close().await;

    // The process is gone, and the session is kept: a new process picks it up.
    let sessions = std::fs::read_dir(dir.path().join("private/pi-sessions")).map(|d| d.count()).unwrap_or(0);
    assert!(sessions > 0, "the session was saved");
}

/// A provider Pi knows itself, given the key in memory and pointed at the fake model.
#[tokio::test]
#[ignore = "needs the pi binary (ORB_PI_BIN)"]
async fn a_known_provider_takes_the_key_from_memory() {
    let dir = tempfile::tempdir().unwrap();
    let (port, seen) = serve().await;
    let provider = Provider { id: "deepseek".into(), api_key: "ds-test-key".into(), base_url: Some(format!("http://127.0.0.1:{port}/v1")) };
    let mut driver = Driver::Pi(Box::new(Pi::new(config(), setup(dir.path(), "deepseek/deepseek-flash", port), provider)));
    let (said, _, end) = turn(&mut driver, "hello", None).await;
    println!("deepseek -> {end:?} {said:?}");
    assert_eq!(end, End::Done);
    assert_eq!(seen.lock().unwrap().model_auth, ["Bearer ds-test-key"]);
    driver.close().await;
}
