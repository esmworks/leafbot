//! The record of who changed who may do what on the server: a bot's access and sharing, people's roles, invites
//! and limits, the server's settings and connections. A line holds who, what and when, the target's name and the
//! names of the fields that changed, never a value, message text or secret, so it can be shown to the server's
//! managers as it is. Kept ninety days, and five thousand lines at most.

use crate::App;
use protocol::{AccessChange, AccessChanges};

/// The most lines one page gives, and the most kept.
const PAGE: i64 = 50;
const KEEP: i64 = 5000;
/// How long a line is kept, however few there are: as long as what bots did (`bot_actions`).
const KEEP_MS: i64 = crate::bot_actions::KEEP_DAYS * 86_400_000;

/// Writes one line; a failure to write is logged and never stops the change.
pub async fn record(app: &App, actor: Option<&protocol::Person>, action: &str, target: &str, name: Option<&str>, fields: &[String]) {
    let fields: Vec<&String> = fields.iter().take(40).collect();
    let mut w = app.hub.writer().await;
    let result = sqlx::query("INSERT INTO access_log (at, actor, actor_name, action, target, name, fields) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(crate::now_ms())
        .bind(actor.map(|a| a.id.as_str()))
        .bind(actor.map(|a| a.name.as_str()))
        .bind(action)
        .bind(target)
        .bind(name)
        .bind(serde_json::to_string(&fields).unwrap_or_else(|_| "[]".into()))
        .execute(&mut *w)
        .await;
    if let Err(e) = result {
        tracing::warn!(action, "cannot write the access log: {e}");
        return;
    }
    let _ = sqlx::query("DELETE FROM access_log WHERE id <= (SELECT MAX(id) FROM access_log) - ? OR at < ?").bind(KEEP).bind(crate::now_ms() - KEEP_MS).execute(&mut *w).await;
}

/// A line as kept: id, at, actor, actor's name, action, target, name, fields.
type Row = (i64, i64, Option<String>, Option<String>, String, String, Option<String>, String);

/// Newest first, older than `before` when given.
pub async fn list(app: &App, before: Option<i64>) -> anyhow::Result<AccessChanges> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, at, actor, actor_name, action, target, name, fields FROM access_log WHERE id < ? ORDER BY id DESC LIMIT ?",
    )
    .bind(before.unwrap_or(i64::MAX))
    .bind(PAGE + 1)
    .fetch_all(&app.hub.read)
    .await?;
    let more = rows.len() as i64 > PAGE;
    let changes = rows
        .into_iter()
        .take(PAGE as usize)
        .map(|(id, at, actor, actor_name, action, target, name, fields)| AccessChange {
            id,
            at,
            actor,
            actor_name,
            action,
            target,
            name,
            fields: serde_json::from_str(&fields).unwrap_or_default(),
        })
        .collect();
    Ok(AccessChanges { changes, more })
}

/// The names of the fields an edit sets: the keys of its JSON that are not empty.
pub fn fields_of(edit: &impl serde::Serialize) -> Vec<String> {
    match serde_json::to_value(edit) {
        Ok(serde_json::Value::Object(map)) => map.into_iter().filter(|(_, v)| !v.is_null()).map(|(k, _)| k).collect(),
        _ => vec![],
    }
}
