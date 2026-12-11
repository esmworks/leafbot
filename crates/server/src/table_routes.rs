//! The person's own hands on a bot's tables: read a page of rows (or the rows holding some words), add one, change
//! one, delete one, and take the whole table as CSV. A bot keeps the table; the person can still put a wrong row
//! right without asking it. Every write goes through the same checks and limits a bot's `row_add`, `row_update` and
//! `row_delete` do.

use crate::App;
use crate::api::{Body, Failure, bad, body};
use crate::tables::{self, Table};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use i18n::Key;
use protocol::{BotTable, ColumnKind, ErrorCode, RowAdded, RowCells, TableRows};
use serde_json::{Map, Value};
use std::sync::Arc;

type Me = axum::Extension<protocol::Person>;

fn no_such_table() -> Failure {
    Failure(StatusCode::NOT_FOUND, ErrorCode::NotFound, Key::NoSuchTable.into())
}

fn no_such_row() -> Failure {
    Failure(StatusCode::NOT_FOUND, ErrorCode::NotFound, Key::NoSuchRow.into())
}

/// One of the person's tables by id.
async fn table_of(app: &App, person: &str, id: &str) -> Result<BotTable, Failure> {
    tables::get(app, person, id).await?.ok_or_else(no_such_table)
}

/// A write the checks refused says why, in the words the checks use; a failure of the database stays a failure.
fn refused(e: anyhow::Error) -> Failure {
    if e.downcast_ref::<sqlx::Error>().is_some() || e.downcast_ref::<serde_json::Error>().is_some() {
        return e.into();
    }
    bad(i18n::Text::Raw(e.to_string()))
}

/// The cells as the values a row is written with, by column name: an empty cell as `null`, so a change empties it and
/// an added row leaves it out.
fn values_of(table: &BotTable, cells: &[String]) -> Result<Value, Failure> {
    if cells.len() != table.columns.len() {
        return Err(bad(i18n::Text::with(Key::RowCellCount, [("count", table.columns.len().to_string())])));
    }
    let mut out = Map::new();
    for (c, v) in table.columns.iter().zip(cells) {
        let v = v.trim();
        out.insert(c.name.clone(), if v.is_empty() { Value::Null } else { Value::String(v.to_owned()) });
    }
    Ok(Value::Object(out))
}

#[derive(serde::Deserialize)]
pub struct RowsPage {
    offset: Option<usize>,
    limit: Option<usize>,
    #[serde(default)]
    q: String,
}

/// `GET /api/tables/{id}/rows?offset=&limit=&q=`: a page of a table's rows (200 at most), the newest first; with `q`,
/// of the rows whose cells hold every word of it, without regard to case or diacritics.
pub async fn rows(State(app): State<Arc<App>>, axum::Extension(me): Me, Path(id): Path<String>, Query(page): Query<RowsPage>) -> Result<Json<TableRows>, Failure> {
    let table = table_of(&app, &me.id, &id).await?;
    let limit = page.limit.unwrap_or(tables::PAGE).clamp(1, tables::PAGE);
    let offset = page.offset.unwrap_or(0);
    let words: Vec<String> = crate::search::loose(&page.q).split_whitespace().map(str::to_owned).collect();
    if words.is_empty() {
        let rows = tables::page(&app, &table.id, offset, limit, &table.columns).await?;
        return Ok(Json(TableRows { table, rows, found: None }));
    }
    let all = tables::all_rows(&app, &table.id).await?;
    let hits: Vec<_> = all.iter().filter(|r| tables::holds(&table.columns, r, &words)).collect();
    let found = hits.len() as i64;
    let rows = hits
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|r| protocol::TableRow { id: r.id.clone(), cells: tables::cells(&table.columns, &r.values) })
        .collect();
    Ok(Json(TableRows { table, rows, found: Some(found) }))
}

/// `POST /api/tables/{id}/rows` with [`RowCells`]: adds a row; its id comes back.
pub async fn add(State(app): State<Arc<App>>, axum::Extension(me): Me, Path(id): Path<String>, given: Body<RowCells>) -> Result<Json<RowAdded>, Failure> {
    let given = body(given)?;
    let table = table_of(&app, &me.id, &id).await?;
    let values = values_of(&table, &given.cells)?;
    let ids = tables::add_checked(&app, &Table::from(&table), std::slice::from_ref(&values)).await.map_err(refused)?;
    let id = ids.into_iter().next().unwrap_or_default();
    // Only the person's own hands start routines: a bot's row writes and its pages' do not, so no bot starts itself.
    crate::routine_triggers::table_row(&app, &me.id, &table, &id).await;
    Ok(Json(RowAdded { id }))
}

/// `PATCH /api/tables/{id}/rows/{row}` with [`RowCells`]: writes the row's cells anew; an empty one empties its cell.
pub async fn update(State(app): State<Arc<App>>, axum::Extension(me): Me, Path((id, row)): Path<(String, String)>, given: Body<RowCells>) -> Result<StatusCode, Failure> {
    let given = body(given)?;
    let table = table_of(&app, &me.id, &id).await?;
    let values = values_of(&table, &given.cells)?;
    if !tables::update_checked(&app, &Table::from(&table), &row, &values).await.map_err(refused)? {
        return Err(no_such_row());
    }
    crate::routine_triggers::table_row(&app, &me.id, &table, &row).await;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/tables/{id}/rows/{row}`: the row goes.
pub async fn delete(State(app): State<Arc<App>>, axum::Extension(me): Me, Path((id, row)): Path<(String, String)>) -> Result<StatusCode, Failure> {
    let table = table_of(&app, &me.id, &id).await?;
    if tables::delete_checked(&app, &Table::from(&table), &[row.as_str()]).await? > 0 { Ok(StatusCode::NO_CONTENT) } else { Err(no_such_row()) }
}

/// `GET /api/tables/{id}/csv`: the whole table as CSV, the oldest row first, for a spreadsheet.
pub async fn csv(State(app): State<Arc<App>>, axum::Extension(me): Me, Path(id): Path<String>) -> Result<Response, Failure> {
    let table = table_of(&app, &me.id, &id).await?;
    let mut rows = tables::all_rows(&app, &table.id).await?;
    rows.reverse();
    let text = csv_text(&table, &rows);
    let mut r = text.into_response();
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/csv; charset=utf-8"));
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(r)
}

/// The table as CSV: a header of the column names, then a line a row. It starts with a byte-order mark, so a
/// spreadsheet reads the letters as UTF-8, and a text cell that a spreadsheet would run as a formula gets a `'` first.
pub fn csv_text(table: &BotTable, rows: &[tables::StoredRow]) -> String {
    let mut out = String::from("\u{feff}");
    let line = |out: &mut String, cells: Vec<String>| {
        let cells: Vec<String> = cells.iter().map(|c| quoted(c)).collect();
        out.push_str(&cells.join(","));
        out.push_str("\r\n");
    };
    line(&mut out, table.columns.iter().map(|c| safe(&c.name)).collect());
    for r in rows {
        let cells = tables::cells(&table.columns, &r.values);
        line(
            &mut out,
            table.columns.iter().zip(cells).map(|(c, v)| if matches!(c.kind, ColumnKind::Text | ColumnKind::Choice) { safe(&v) } else { v }).collect(),
        );
    }
    out
}

/// A cell a spreadsheet would take for a formula, kept as text.
pub(crate) fn safe(cell: &str) -> String {
    if cell.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{cell}") } else { cell.to_owned() }
}

pub(crate) fn quoted(cell: &str) -> String {
    if cell.contains([',', '"', '\n', '\r']) { format!("\"{}\"", cell.replace('"', "\"\"")) } else { cell.to_owned() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::TableColumn;
    use serde_json::json;

    #[test]
    fn csv_quotes_what_needs_it_and_keeps_formulas_as_text() {
        let col = |name: &str, kind| TableColumn { name: name.into(), kind, options: vec![] };
        let table = BotTable {
            id: "t".into(),
            bot: "b".into(),
            name: "Ödemeler".into(),
            columns: vec![col("Ad", ColumnKind::Text), col("Tutar", ColumnKind::Number), col("Ödendi", ColumnKind::Checkbox)],
            rows: 2,
            created_at: 0,
            updated_at: 0,
        };
        let row = |v: Value| tables::StoredRow { id: "r".into(), values: v.as_object().unwrap().clone() };
        let rows = [row(json!({"Ad": "Kira, Aralık", "Tutar": -1500.5, "Ödendi": true})), row(json!({"Ad": "=HYPERLINK(\"x\")"}))];
        let text = csv_text(&table, &rows);
        assert_eq!(text, "\u{feff}Ad,Tutar,Ödendi\r\n\"Kira, Aralık\",-1500.5,true\r\n\"'=HYPERLINK(\"\"x\"\")\",,\r\n");
    }
}
