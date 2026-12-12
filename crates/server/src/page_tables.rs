//! A bot's page reaches the bot's tables: it reads their rows, adds a row, changes one and deletes one, so a page made for the
//! person (a payments list, a tracker) works on the same data the bot keeps, rather than on a copy in its own storage.
//!
//! The routes sit under the page's own address and take its token as their only key, as `/p/<token>/state` does. The
//! token reaches the tables of the bot that made the page, kept for the person the page belongs to, and nothing else.
//! Every write goes through the same checks and limits a bot's `row_add`, `row_update` and `row_delete` do. A page makes and
//! deletes no table: that stays with the bot and the person.
//!
//! The page runs in an opaque origin and this server answers no preflight, so each call is one the browser sends
//! without asking first: a `GET`, or a `POST` of JSON as plain text. Each answer lets any origin read it, since the
//! token, not the origin, is what is checked.

use crate::App;
use crate::apps::{page_owner, plain};
use crate::tables::{self, Table};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

/// Script put in the page's helper, inside its function: `T`, which the helper spreads into `window.openrustbot`.
/// Each call gives a promise; a refused call rejects with the server's reason, so the page can show it.
pub const HELPER: &str = r#"const b=location.pathname.replace(/\/+$/,'');
const call=(p,body)=>fetch(b+p,body===undefined?{}:{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify(body)}).then((r)=>r.json().catch(()=>({})).then((j)=>{if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j}));
const T={tables:()=>call('/tables').then((j)=>j.tables),rows:(t)=>call('/rows?table='+encodeURIComponent(String(t))).then((j)=>j.rows),table:(t)=>call('/rows?table='+encodeURIComponent(String(t))).then((j)=>({name:j.table,columns:j.columns,rows:j.rows})),
tell:(text)=>navigator.userActivation&&!navigator.userActivation.isActive?Promise.reject(new Error('A page tells its bot only when the person presses something.')):call('/tell',{text:String(text)}).then(()=>undefined),addRow:(t,values)=>call('/rows/add',{table:String(t),values:values||{}}).then((j)=>j.id),updateRow:(t,id,values)=>call('/rows/update',{table:String(t),id:String(id),values:values||{}}).then(()=>undefined),deleteRow:(t,id)=>call('/rows/delete',{table:String(t),id:String(id)}).then(()=>undefined)};"#;

pub(crate) fn answer(status: StatusCode, body: Value) -> Response {
    let mut r = (status, axum::Json(body)).into_response();
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    r
}

pub(crate) fn refused(status: StatusCode, why: impl Into<String>) -> Response {
    answer(status, json!({ "error": why.into() }))
}

/// The person and bot the token stands for, or the answer that refuses the call.
pub(crate) async fn scope(app: &App, headers: &HeaderMap, token: &str) -> Result<(String, String), Response> {
    if !crate::api::host_allowed(app, headers) {
        return Err(plain(StatusCode::FORBIDDEN, "Unknown host."));
    }
    match page_owner(app, token).await {
        Ok(Some((owner, Some(bot)))) => Ok((owner, bot)),
        Ok(Some((_, None))) => Err(refused(StatusCode::NOT_FOUND, "The bot that made this page is not here any more.")),
        Ok(None) => Err(refused(StatusCode::NOT_FOUND, "This page is not here any more.")),
        Err(e) => {
            tracing::error!("cannot read a page: {e:#}");
            Err(refused(StatusCode::INTERNAL_SERVER_ERROR, "The page cannot be read now."))
        }
    }
}

/// The bot's table the page names, by its name (any case) or id.
async fn table(app: &App, owner: &str, bot: &str, name: Option<&str>) -> Result<Table, Response> {
    let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) else {
        return Err(refused(StatusCode::BAD_REQUEST, "Name the table."));
    };
    match tables::find(app, owner, bot, name).await {
        Ok(Some(t)) => Ok(t),
        Ok(None) => Err(refused(StatusCode::NOT_FOUND, format!("The bot has no table {name}."))),
        Err(e) => Err(failed(e)),
    }
}

/// A write refused by the checks says why; a failure of the database does not, and is logged instead.
fn failed(e: anyhow::Error) -> Response {
    if e.downcast_ref::<sqlx::Error>().is_some() || e.downcast_ref::<serde_json::Error>().is_some() {
        tracing::error!("a page's table call failed: {e:#}");
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "Not done now; try again.");
    }
    refused(StatusCode::BAD_REQUEST, e.to_string())
}

/// The body as a JSON object; none when it is anything else, which `not_an_object` answers.
fn body_json(body: &str) -> Option<Value> {
    serde_json::from_str::<Value>(body).ok().filter(Value::is_object)
}

fn not_an_object() -> Response {
    refused(StatusCode::BAD_REQUEST, "The body is a JSON object.")
}

/// `GET /p/{token}/tables`: the bot's tables, with their columns and row counts.
pub async fn list(State(app): State<Arc<App>>, headers: HeaderMap, UrlPath(token): UrlPath<String>) -> Response {
    let (owner, bot) = match scope(&app, &headers, &token).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    match tables::list(&app, &owner, &bot).await {
        Ok(list) => {
            let out: Vec<Value> = list.iter().map(|t| json!({ "name": t.name, "rows": t.rows, "columns": t.columns.iter().map(tables::column_json).collect::<Vec<_>>() })).collect();
            answer(StatusCode::OK, json!({ "tables": out }))
        }
        Err(e) => failed(e),
    }
}

/// `GET /p/{token}/rows?table=<name>`: every row of one of the bot's tables, the newest first, each as its id and its
/// values by column name. A table holds at most `ROWS_MAX` rows of at most `TABLE_BYTES_MAX` in all, so it comes whole.
pub async fn rows(State(app): State<Arc<App>>, headers: HeaderMap, UrlPath(token): UrlPath<String>, Query(q): Query<HashMap<String, String>>) -> Response {
    let (owner, bot) = match scope(&app, &headers, &token).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let t = match table(&app, &owner, &bot, q.get("table").map(String::as_str)).await {
        Ok(t) => t,
        Err(r) => return r,
    };
    match tables::all_rows(&app, &t.id).await {
        Ok(rows) => {
            let rows: Vec<Value> = rows.into_iter().map(|r| json!({ "id": r.id, "values": r.values })).collect();
            answer(StatusCode::OK, json!({ "table": t.name, "columns": t.columns.iter().map(tables::column_json).collect::<Vec<_>>(), "rows": rows }))
        }
        Err(e) => failed(e),
    }
}

/// `POST /p/{token}/rows/add` with `{table, values}`: adds one row; its id comes back.
pub async fn add(State(app): State<Arc<App>>, headers: HeaderMap, UrlPath(token): UrlPath<String>, body: String) -> Response {
    let (owner, bot) = match scope(&app, &headers, &token).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let Some(body) = body_json(&body) else { return not_an_object() };
    let t = match table(&app, &owner, &bot, body.get("table").and_then(Value::as_str)).await {
        Ok(t) => t,
        Err(r) => return r,
    };
    match tables::add_checked(&app, &t, std::slice::from_ref(body.get("values").unwrap_or(&Value::Null))).await {
        Ok(ids) => answer(StatusCode::OK, json!({ "id": ids.first() })),
        Err(e) => failed(e),
    }
}

/// `POST /p/{token}/rows/update` with `{table, id, values}`: changes the cells named in one row.
pub async fn update(State(app): State<Arc<App>>, headers: HeaderMap, UrlPath(token): UrlPath<String>, body: String) -> Response {
    let (owner, bot) = match scope(&app, &headers, &token).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let Some(body) = body_json(&body) else { return not_an_object() };
    let t = match table(&app, &owner, &bot, body.get("table").and_then(Value::as_str)).await {
        Ok(t) => t,
        Err(r) => return r,
    };
    let Some(id) = body.get("id").and_then(Value::as_str).filter(|i| !i.is_empty()) else {
        return refused(StatusCode::BAD_REQUEST, "Name the row by its id.");
    };
    match tables::update_checked(&app, &t, id, body.get("values").unwrap_or(&Value::Null)).await {
        Ok(true) => answer(StatusCode::OK, json!({})),
        Ok(false) => refused(StatusCode::NOT_FOUND, format!("The table {} has no row {id}.", t.name)),
        Err(e) => failed(e),
    }
}

/// `POST /p/{token}/rows/delete` with `{table, id}`: deletes one row.
pub async fn delete(State(app): State<Arc<App>>, headers: HeaderMap, UrlPath(token): UrlPath<String>, body: String) -> Response {
    let (owner, bot) = match scope(&app, &headers, &token).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let Some(body) = body_json(&body) else { return not_an_object() };
    let t = match table(&app, &owner, &bot, body.get("table").and_then(Value::as_str)).await {
        Ok(t) => t,
        Err(r) => return r,
    };
    let Some(id) = body.get("id").and_then(Value::as_str).filter(|i| !i.is_empty()) else {
        return refused(StatusCode::BAD_REQUEST, "Name the row by its id.");
    };
    match tables::delete_checked(&app, &t, &[id]).await {
        Ok(0) => refused(StatusCode::NOT_FOUND, format!("The table {} has no row {id}.", t.name)),
        Ok(_) => answer(StatusCode::OK, json!({})),
        Err(e) => failed(e),
    }
}
