//! Tables: a bot keeps its own structured data (a list of orders, a log of measurements) in tables of typed columns.
//! A bot defines a table, reads rows with a filter and a page, adds, changes and deletes rows; it reaches only its own
//! tables. Dropping a whole table is for the person (the app), not for a bot. A row is a JSON object keyed by column
//! name, checked against the column types when it is written, so what is read back is always of the type the column
//! says.

use crate::mcp::{Caller, Tool};
use crate::{App, new_id, now_ms};
use anyhow::{Context, bail};
use jiff::civil::Date;
use protocol::{BotTable, ColumnKind, TableColumn, TableRow};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::Row;
use std::cmp::Ordering;

/// Tables one bot may have.
pub const TABLES_MAX: i64 = 20;
pub const COLUMNS_MAX: usize = 30;
pub const OPTIONS_MAX: usize = 50;
/// Rows one table may hold: every read looks at all of them, so the number is kept where that stays quick.
pub const ROWS_MAX: i64 = 5_000;
/// Rows one call reads, and the most one call adds or deletes.
pub const PAGE: usize = 200;
pub const BATCH: usize = 100;
const NAME_MAX: usize = 60;
const TEXT_MAX: usize = 2_000;
/// The most one row takes as stored, and one table in all: every read, and every page that reads it, takes the whole table, so
/// what a bot writes there is kept to what stays quick to read.
pub const ROW_BYTES_MAX: usize = 8 * 1024;
pub const TABLE_BYTES_MAX: i64 = 2 * 1024 * 1024;
/// Conditions in one filter, at most.
pub const FILTERS_MAX: usize = 10;

/// A table with its columns, as the server works with it.
#[derive(Debug, Clone)]
pub struct Table {
    pub id: String,
    pub bot: String,
    pub name: String,
    pub columns: Vec<TableColumn>,
}

/// A row as stored: values by column name; the rows come newest first.
#[derive(Debug, Clone)]
pub struct StoredRow {
    pub id: String,
    pub values: Map<String, Value>,
}

fn table_of(r: &sqlx::sqlite::SqliteRow) -> anyhow::Result<Table> {
    Ok(Table { id: r.get(0), bot: r.get(1), name: r.get(2), columns: serde_json::from_str(&r.get::<String, _>(3))? })
}

const TABLE_COLS: &str = "id, bot, name, columns";

/// How many tables a bot keeps for one person.
pub async fn count(app: &App, owner: &str, bot: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM bot_tables WHERE owner = ? AND bot = ?").bind(owner).bind(bot).fetch_one(&app.hub.read).await.unwrap_or(0)
}

/// The bot's tables for the app, by name, with their row counts.
pub async fn list(app: &App, owner: &str, bot: &str) -> anyhow::Result<Vec<BotTable>> {
    let rows = sqlx::query(
        "SELECT t.id, t.bot, t.name, t.columns, t.created_at, t.updated_at, (SELECT COUNT(*) FROM bot_table_rows r WHERE r.tbl = t.id)
         FROM bot_tables t WHERE t.owner = ? AND t.bot = ? ORDER BY lower(t.name)",
    )
    .bind(owner)
    .bind(bot)
    .fetch_all(&app.hub.read)
    .await?;
    rows.iter().map(|r| Ok(shown(&table_of(r)?, r.get(4), r.get(5), r.get(6)))).collect()
}

fn shown(t: &Table, created_at: i64, updated_at: i64, rows: i64) -> BotTable {
    BotTable { id: t.id.clone(), bot: t.bot.clone(), name: t.name.clone(), columns: t.columns.clone(), rows, created_at, updated_at }
}

/// One of `owner`'s tables by id, for the app.
pub async fn get(app: &App, owner: &str, id: &str) -> anyhow::Result<Option<BotTable>> {
    let row = sqlx::query(
        "SELECT t.id, t.bot, t.name, t.columns, t.created_at, t.updated_at, (SELECT COUNT(*) FROM bot_table_rows r WHERE r.tbl = t.id)
         FROM bot_tables t WHERE t.owner = ? AND t.id = ?",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&app.hub.read)
    .await?;
    row.map(|r| Ok(shown(&table_of(&r)?, r.get(4), r.get(5), r.get(6)))).transpose()
}

/// A table of the bot's by name (any case) or id.
pub async fn find(app: &App, owner: &str, bot: &str, name: &str) -> anyhow::Result<Option<Table>> {
    let row = sqlx::query(&format!("SELECT {TABLE_COLS} FROM bot_tables WHERE owner = ? AND bot = ? AND (lower(name) = lower(?) OR id = ?)"))
        .bind(owner)
        .bind(bot)
        .bind(name.trim())
        .bind(name.trim())
        .fetch_optional(&app.hub.read)
        .await?;
    row.map(|r| table_of(&r)).transpose()
}

/// Drops a table of `owner`'s with its rows; whether there was one.
pub async fn delete(app: &App, owner: &str, id: &str) -> anyhow::Result<bool> {
    let done = sqlx::query("DELETE FROM bot_tables WHERE id = ? AND owner = ?").bind(id).bind(owner).execute(&mut *app.hub.writer().await).await?;
    Ok(done.rows_affected() > 0)
}

/// A page of a table's rows for the app, the newest first.
pub async fn page(app: &App, table: &str, offset: usize, limit: usize, columns: &[TableColumn]) -> anyhow::Result<Vec<TableRow>> {
    let rows = sqlx::query("SELECT id, data FROM bot_table_rows WHERE tbl = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?")
        .bind(table)
        .bind(limit as i64)
        .bind(offset as i64)
        .fetch_all(&app.hub.read)
        .await?;
    Ok(rows
        .iter()
        .map(|r| {
            let values: Map<String, Value> = serde_json::from_str(&r.get::<String, _>(1)).unwrap_or_default();
            TableRow { id: r.get(0), cells: cells(columns, &values) }
        })
        .collect())
}

/// A row's cells in the order of the columns, written for showing.
pub fn cells(columns: &[TableColumn], values: &Map<String, Value>) -> Vec<String> {
    columns.iter().map(|c| cell(values.get(&c.name))).collect()
}

pub fn cell(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 1e15 => format!("{}", f as i64),
            Some(f) => format!("{f}"),
            None => n.to_string(),
        },
        Some(other) => other.to_string(),
    }
}

/// Every row of a table, the newest first.
pub async fn all_rows(app: &App, table: &str) -> anyhow::Result<Vec<StoredRow>> {
    let rows = sqlx::query("SELECT id, data FROM bot_table_rows WHERE tbl = ? ORDER BY created_at DESC, rowid DESC").bind(table).fetch_all(&app.hub.read).await?;
    Ok(rows.iter().map(|r| StoredRow { id: r.get(0), values: serde_json::from_str(&r.get::<String, _>(1)).unwrap_or_default() }).collect())
}

/// One row of a table, when it has it.
pub async fn row(app: &App, table: &str, id: &str) -> anyhow::Result<Option<StoredRow>> {
    let found: Option<String> = sqlx::query_scalar("SELECT data FROM bot_table_rows WHERE id = ? AND tbl = ?").bind(id).bind(table).fetch_optional(&app.hub.read).await?;
    Ok(found.map(|data| StoredRow { id: id.to_owned(), values: serde_json::from_str(&data).unwrap_or_default() }))
}

// ---- Columns and values --------------------------------------------------------------------------------------------

fn kind_words(k: ColumnKind) -> &'static str {
    match k {
        ColumnKind::Text => "text",
        ColumnKind::Number => "number",
        ColumnKind::Date => "date",
        ColumnKind::Checkbox => "checkbox",
        ColumnKind::Choice => "choice",
        ColumnKind::Unknown => "unknown",
    }
}

pub fn column<'a>(table: &'a Table, name: &str) -> Result<&'a TableColumn, String> {
    let want = name.trim().to_lowercase();
    table.columns.iter().find(|c| c.name.to_lowercase() == want).ok_or_else(|| {
        format!("The table {} has no column {name}; its columns are {}.", table.name, table.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>().join(", "))
    })
}

/// Checks the columns a bot gave; each is a name and a kind, a choice also its options.
fn read_columns(raw: &Value) -> anyhow::Result<Vec<TableColumn>> {
    let list = raw.as_array().context("columns must be a list")?;
    let mut out: Vec<TableColumn> = Vec::new();
    for c in list {
        let name = c["name"].as_str().context("every column needs a name")?.trim().to_owned();
        if name.is_empty() || name.chars().count() > NAME_MAX {
            bail!("A column name is 1 to {NAME_MAX} characters.");
        }
        if out.iter().any(|o| o.name.to_lowercase() == name.to_lowercase()) {
            bail!("The column {name} is given twice.");
        }
        let kind = match c["kind"].as_str().unwrap_or("text") {
            "text" => ColumnKind::Text,
            "number" => ColumnKind::Number,
            "date" => ColumnKind::Date,
            "checkbox" => ColumnKind::Checkbox,
            "choice" => ColumnKind::Choice,
            other => bail!("The column {name} has kind {other}; the kinds are text, number, date, checkbox and choice."),
        };
        let mut options: Vec<String> = Vec::new();
        if kind == ColumnKind::Choice {
            for o in c["options"].as_array().map(Vec::as_slice).unwrap_or_default() {
                let o = o.as_str().context("options are words")?.trim().to_owned();
                if !o.is_empty() && !options.iter().any(|x| x.to_lowercase() == o.to_lowercase()) {
                    options.push(o);
                }
            }
            if options.is_empty() || options.len() > OPTIONS_MAX {
                bail!("The choice column {name} needs 1 to {OPTIONS_MAX} options.");
            }
        }
        out.push(TableColumn { name, kind, options });
    }
    Ok(out)
}

/// One value as the column keeps it; `null` (or an empty word) is an empty cell.
pub fn coerce(col: &TableColumn, v: &Value) -> Result<Value, String> {
    let bad = |why: &str| format!("{} is {why}", col.name);
    if v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()) {
        return Ok(Value::Null);
    }
    match col.kind {
        ColumnKind::Text => {
            let s = match v {
                Value::String(s) => s.clone(),
                Value::Number(_) | Value::Bool(_) => v.to_string(),
                _ => return Err(bad("a text column; give it a word")),
            };
            if s.chars().count() > TEXT_MAX {
                return Err(bad(&format!("a text column of at most {TEXT_MAX} characters")));
            }
            Ok(Value::String(s))
        }
        ColumnKind::Number => {
            let f = match v {
                Value::Number(n) => n.as_f64(),
                Value::String(s) => s.trim().parse::<f64>().ok(),
                _ => None,
            };
            match f.filter(|f| f.is_finite()) {
                Some(f) => Ok(json!(f)),
                None => Err(bad("a number column; give it a number")),
            }
        }
        ColumnKind::Date => match v.as_str().map(str::trim) {
            Some(s) if s.len() == 10 => s.parse::<Date>().map(|d| Value::String(d.to_string())).map_err(|_| bad("a date column; write the day as YYYY-MM-DD")),
            _ => Err(bad("a date column; write the day as YYYY-MM-DD")),
        },
        ColumnKind::Checkbox => match v {
            Value::Bool(b) => Ok(Value::Bool(*b)),
            Value::String(s) if s.trim().eq_ignore_ascii_case("true") => Ok(Value::Bool(true)),
            Value::String(s) if s.trim().eq_ignore_ascii_case("false") => Ok(Value::Bool(false)),
            _ => Err(bad("a checkbox column; give it true or false")),
        },
        ColumnKind::Choice => {
            let s = v.as_str().map(|s| s.trim().to_lowercase());
            match s.and_then(|s| col.options.iter().find(|o| o.to_lowercase() == s)) {
                Some(o) => Ok(Value::String(o.clone())),
                None => Err(bad(&format!("a choice column; its options are {}", col.options.join(", ")))),
            }
        }
        ColumnKind::Unknown => Err(bad("of a kind this server does not know")),
    }
}

/// A row's values written by a bot, as the table keeps them; every key must be a column. A key given as `null` is
/// there to empty a cell (when `keep_nulls`), else it is left out.
fn read_values(table: &Table, raw: &Value, keep_nulls: bool) -> Result<Map<String, Value>, String> {
    let obj = raw.as_object().ok_or("A row is an object of column names and values.")?;
    let mut out = Map::new();
    for (key, v) in obj {
        let col = column(table, key)?;
        let v = coerce(col, v)?;
        if !v.is_null() || keep_nulls {
            out.insert(col.name.clone(), v);
        }
    }
    Ok(out)
}

// ---- Filters -------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    Empty,
    Filled,
}

/// A condition as written, and kept in a tile of a page (see `apps::tiles`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilterSpec {
    pub column: String,
    pub op: Op,
    #[serde(default)]
    pub value: Option<Value>,
}

/// A condition checked against a table's columns.
#[derive(Debug, Clone)]
pub struct Filter {
    column: String,
    op: Op,
    want: Value,
}

pub fn resolve_filters(table: &Table, specs: &[FilterSpec]) -> Result<Vec<Filter>, String> {
    if specs.len() > FILTERS_MAX {
        return Err(format!("A filter has at most {FILTERS_MAX} conditions."));
    }
    specs
        .iter()
        .map(|f| {
            let col = column(table, &f.column)?;
            let want = match f.op {
                Op::Empty | Op::Filled => Value::Null,
                Op::Contains => {
                    if !matches!(col.kind, ColumnKind::Text | ColumnKind::Choice) {
                        return Err(format!("contains works on text and choice columns; {} is {}.", col.name, kind_words(col.kind)));
                    }
                    let words = f.value.as_ref().and_then(Value::as_str).unwrap_or_default();
                    if words.chars().count() > TEXT_MAX {
                        return Err(format!("A contains filter is at most {TEXT_MAX} characters."));
                    }
                    Value::String(words.to_lowercase())
                }
                Op::Gt | Op::Gte | Op::Lt | Op::Lte if col.kind == ColumnKind::Checkbox => {
                    return Err(format!("{} is a checkbox; only eq and ne compare it.", col.name));
                }
                _ => coerce(col, f.value.as_ref().unwrap_or(&Value::Null))?,
            };
            if want.is_null() && !matches!(f.op, Op::Empty | Op::Filled) {
                return Err(format!("The filter on {} needs a value.", col.name));
            }
            Ok(Filter { column: col.name.clone(), op: f.op, want })
        })
        .collect()
}

fn compare(a: &Value, b: &Value) -> Option<Ordering> {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64()?.partial_cmp(&y.as_f64()?),
        (Value::String(x), Value::String(y)) => Some(x.to_lowercase().cmp(&y.to_lowercase())),
        (Value::Bool(x), Value::Bool(y)) => Some(x.cmp(y)),
        _ => None,
    }
}

pub fn matches(row: &StoredRow, filters: &[Filter]) -> bool {
    filters.iter().all(|f| {
        let v = row.values.get(&f.column).filter(|v| !v.is_null());
        match (f.op, v) {
            (Op::Empty, v) => v.is_none(),
            (Op::Filled, v) => v.is_some(),
            (Op::Ne, None) => true,
            (_, None) => false,
            (Op::Eq, Some(v)) => compare(v, &f.want) == Some(Ordering::Equal),
            (Op::Ne, Some(v)) => compare(v, &f.want) != Some(Ordering::Equal),
            (Op::Gt, Some(v)) => compare(v, &f.want) == Some(Ordering::Greater),
            (Op::Gte, Some(v)) => matches!(compare(v, &f.want), Some(Ordering::Greater | Ordering::Equal)),
            (Op::Lt, Some(v)) => compare(v, &f.want) == Some(Ordering::Less),
            (Op::Lte, Some(v)) => matches!(compare(v, &f.want), Some(Ordering::Less | Ordering::Equal)),
            (Op::Contains, Some(v)) => v.as_str().is_some_and(|s| s.to_lowercase().contains(f.want.as_str().unwrap_or_default())),
        }
    })
}

/// Sorts by a column; an empty cell goes last either way. The rows come newest first, and the sort keeps that
/// among equals.
pub fn sort(rows: &mut [&StoredRow], column: &str, descending: bool) {
    rows.sort_by(|a, b| match (a.values.get(column).filter(|v| !v.is_null()), b.values.get(column).filter(|v| !v.is_null())) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let o = compare(x, y).unwrap_or(Ordering::Equal);
            if descending { o.reverse() } else { o }
        }
    });
}

// ---- Writing -------------------------------------------------------------------------------------------------------

/// Makes a table, or adds columns to the bot's table of that name. A column it has already is never changed or
/// removed, so rows already written stay what they were.
async fn define(app: &App, caller: &Caller, name: &str, columns: Vec<TableColumn>) -> anyhow::Result<(Table, bool)> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > NAME_MAX {
        bail!("A table name is 1 to {NAME_MAX} characters.");
    }
    if columns.is_empty() || columns.len() > COLUMNS_MAX {
        bail!("A table has 1 to {COLUMNS_MAX} columns.");
    }
    let mut w = app.hub.writer().await;
    let row = sqlx::query(&format!("SELECT {TABLE_COLS} FROM bot_tables WHERE owner = ? AND bot = ? AND lower(name) = lower(?)")).bind(&caller.person).bind(&caller.bot).bind(name).fetch_optional(&mut *w).await?;
    let now = now_ms();
    match row {
        Some(row) => {
            let mut table = table_of(&row)?;
            let mut added = 0;
            for c in columns {
                match table.columns.iter().find(|o| o.name.to_lowercase() == c.name.to_lowercase()) {
                    Some(old) if old.kind == c.kind && (c.kind != ColumnKind::Choice || old.options == c.options) => {}
                    Some(old) => bail!("The table {} has the column {} already, as {}; a column is never changed. Add a column with another name.", table.name, old.name, kind_words(old.kind)),
                    None => {
                        table.columns.push(c);
                        added += 1;
                    }
                }
            }
            if table.columns.len() > COLUMNS_MAX {
                bail!("A table has at most {COLUMNS_MAX} columns.");
            }
            if added > 0 {
                sqlx::query("UPDATE bot_tables SET columns = ?, updated_at = ? WHERE id = ?").bind(serde_json::to_string(&table.columns)?).bind(now).bind(&table.id).execute(&mut *w).await?;
            }
            Ok((table, false))
        }
        None => {
            let have: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_tables WHERE owner = ? AND bot = ?").bind(&caller.person).bind(&caller.bot).fetch_one(&mut *w).await?;
            if have >= TABLES_MAX {
                bail!("You have {TABLES_MAX} tables already; the person can delete one in the app.");
            }
            let table = Table { id: new_id(), bot: caller.bot.clone(), name: name.to_owned(), columns };
            sqlx::query("INSERT INTO bot_tables (id, owner, bot, name, columns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .bind(&table.id)
                .bind(&caller.person)
                .bind(&caller.bot)
                .bind(&table.name)
                .bind(serde_json::to_string(&table.columns)?)
                .bind(now)
                .bind(now)
                .execute(&mut *w)
                .await?;
            Ok((table, true))
        }
    }
}

fn row_fits(data: &str) -> anyhow::Result<()> {
    if data.len() > ROW_BYTES_MAX {
        bail!("A row takes at most {} KiB; this one takes {} KiB. Keep long text short.", ROW_BYTES_MAX / 1024, data.len().div_ceil(1024));
    }
    Ok(())
}

/// Whether `added` more bytes still fit in the table.
async fn table_fits(conn: &mut sqlx::SqliteConnection, table: &Table, added: i64) -> anyhow::Result<()> {
    let used: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(length(data)), 0) FROM bot_table_rows WHERE tbl = ?").bind(&table.id).fetch_one(&mut *conn).await?;
    if used + added > TABLE_BYTES_MAX {
        bail!("The table {} is full ({} MiB at most); delete old rows or keep less in each.", table.name, TABLE_BYTES_MAX / 1024 / 1024);
    }
    Ok(())
}

async fn add_rows(app: &App, table: &Table, rows: Vec<Map<String, Value>>) -> anyhow::Result<Vec<String>> {
    let mut w = app.hub.writer().await;
    let have: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_table_rows WHERE tbl = ?").bind(&table.id).fetch_one(&mut *w).await?;
    if have + rows.len() as i64 > ROWS_MAX {
        bail!("The table {} holds {have} rows and at most {ROWS_MAX} fit; delete old rows first.", table.name);
    }
    let data: Vec<String> = rows.into_iter().map(|values| Value::Object(values).to_string()).collect();
    for d in &data {
        row_fits(d)?;
    }
    let added: i64 = data.iter().map(|d| d.len() as i64).sum();
    table_fits(&mut w, table, added).await?;
    let now = now_ms();
    let mut ids = Vec::new();
    for data in data {
        let id = new_id();
        sqlx::query("INSERT INTO bot_table_rows (id, tbl, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
            .bind(&id)
            .bind(&table.id)
            .bind(data)
            .bind(now)
            .bind(now)
            .execute(&mut *w)
            .await?;
        ids.push(id);
    }
    sqlx::query("UPDATE bot_tables SET updated_at = ? WHERE id = ?").bind(now).bind(&table.id).execute(&mut *w).await?;
    Ok(ids)
}

/// Adds rows given as JSON objects, each checked against the columns first: one bad value and nothing is added. The
/// one way rows are added, by a bot's tool and by its page alike, so both meet the same checks and limits.
pub(crate) async fn add_checked(app: &App, table: &Table, given: &[Value]) -> anyhow::Result<Vec<String>> {
    let mut rows = Vec::new();
    for (i, r) in given.iter().enumerate() {
        rows.push(read_values(table, r, false).map_err(|e| anyhow::anyhow!("Row {}: {e} Nothing was added.", i + 1))?);
    }
    add_rows(app, table, rows).await
}

/// Changes the cells `values` names in one row of the table (`null` empties a cell); `false` when the table has no
/// such row. Shared by a bot's tool and its page, as [`add_checked`] is.
pub(crate) async fn update_checked(app: &App, table: &Table, id: &str, values: &Value) -> anyhow::Result<bool> {
    let change = read_values(table, values, true).map_err(|e| anyhow::anyhow!(e))?;
    let mut w = app.hub.writer().await;
    let old: Option<String> = sqlx::query_scalar("SELECT data FROM bot_table_rows WHERE id = ? AND tbl = ?").bind(id).bind(&table.id).fetch_optional(&mut *w).await?;
    let Some(old) = old else { return Ok(false) };
    let mut values: Map<String, Value> = serde_json::from_str(&old).unwrap_or_default();
    for (k, v) in change {
        if v.is_null() {
            values.remove(&k);
        } else {
            values.insert(k, v);
        }
    }
    let data = Value::Object(values).to_string();
    row_fits(&data)?;
    table_fits(&mut w, table, data.len() as i64 - old.len() as i64).await?;
    let now = now_ms();
    sqlx::query("UPDATE bot_table_rows SET data = ?, updated_at = ? WHERE id = ?").bind(data).bind(now).bind(id).execute(&mut *w).await?;
    sqlx::query("UPDATE bot_tables SET updated_at = ? WHERE id = ?").bind(now).bind(&table.id).execute(&mut *w).await?;
    Ok(true)
}

/// Deletes the rows of `table` that `ids` names; how many went. The one way rows are deleted, by a bot's tool, its page
/// and the person alike.
pub(crate) async fn delete_checked(app: &App, table: &Table, ids: &[&str]) -> anyhow::Result<u64> {
    let mut w = app.hub.writer().await;
    let mut gone = 0;
    for id in ids {
        gone += sqlx::query("DELETE FROM bot_table_rows WHERE id = ? AND tbl = ?").bind(id).bind(&table.id).execute(&mut *w).await?.rows_affected();
    }
    if gone > 0 {
        sqlx::query("UPDATE bot_tables SET updated_at = ? WHERE id = ?").bind(now_ms()).bind(&table.id).execute(&mut *w).await?;
    }
    Ok(gone)
}

/// Whether a row's cells, as shown, hold every word of `words` (folded with [`crate::search::loose`]).
pub fn holds(columns: &[TableColumn], row: &StoredRow, words: &[String]) -> bool {
    let text = crate::search::loose(&cells(columns, &row.values).join(" "));
    words.iter().all(|w| text.contains(w.as_str()))
}

impl From<&BotTable> for Table {
    fn from(t: &BotTable) -> Table {
        Table { id: t.id.clone(), bot: t.bot.clone(), name: t.name.clone(), columns: t.columns.clone() }
    }
}

// ---- The tools -----------------------------------------------------------------------------------------------------

fn columns_schema() -> Value {
    json!({
        "type": "array", "minItems": 1, "maxItems": COLUMNS_MAX,
        "items": {
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "kind": { "type": "string", "enum": ["text", "number", "date", "checkbox", "choice"], "description": "A date is YYYY-MM-DD." },
                "options": { "type": "array", "items": { "type": "string" }, "description": "The fixed choices of a choice column." }
            },
            "required": ["name", "kind"]
        }
    })
}

pub fn filter_schema() -> Value {
    json!({
        "type": "array",
        "description": "Conditions that must all hold.",
        "items": {
            "type": "object",
            "properties": {
                "column": { "type": "string" },
                "op": { "type": "string", "enum": ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "empty", "filled"] },
                "value": { "description": "What to compare with; not for empty and filled." }
            },
            "required": ["column", "op"]
        }
    })
}

/// The table tools. A bot without a table is offered the first only, so a turn does not carry tools it cannot use
/// yet; once it has one, the rest come with it.
pub fn tools(has_tables: bool) -> Vec<Tool> {
    let mut tools = vec![Tool {
        name: "table_define",
        description: "Make a table of your own for structured data you keep (orders, measurements, a reading list), or add columns to \
                      one you have (a column already there is never changed). Columns are typed: text, number, date (YYYY-MM-DD), \
                      checkbox, or choice with a fixed list of options. The person sees your tables in the app.",
        input_schema: json!({
            "type": "object",
            "properties": { "name": { "type": "string" }, "columns": columns_schema() },
            "required": ["name", "columns"]
        }),
    }];
    if !has_tables {
        return tools;
    }
    tools.extend([
        Tool {
            name: "table_rows",
            description: "Read rows of one of your tables, the newest first unless ordered, at most 200 a call (use offset for more). \
                          Without a table it lists your tables with their columns and row counts. Each row has an id for row_update \
                          and row_delete.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "table": { "type": "string", "description": "The table's name." },
                    "filter": filter_schema(),
                    "order_by": { "type": "string", "description": "A column to sort by." },
                    "descending": { "type": "boolean" },
                    "offset": { "type": "integer", "minimum": 0 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": PAGE, "description": format!("At most this many ({PAGE}).") }
                }
            }),
        },
        Tool {
            name: "row_add",
            description: "Add rows to a table, up to 100 a call. A row is an object of column names and values; a column left out stays \
                          empty. A value of the wrong type is refused and nothing is added.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "table": { "type": "string" },
                    "rows": { "type": "array", "minItems": 1, "maxItems": BATCH, "items": { "type": "object" } }
                },
                "required": ["table", "rows"]
            }),
        },
        Tool {
            name: "row_update",
            description: "Change cells of one row: give only the columns to change; null empties a cell.",
            input_schema: json!({
                "type": "object",
                "properties": { "table": { "type": "string" }, "id": { "type": "string" }, "values": { "type": "object" } },
                "required": ["table", "id", "values"]
            }),
        },
        Tool {
            name: "row_delete",
            description: "Delete rows of a table by their ids, up to 100 a call.",
            input_schema: json!({
                "type": "object",
                "properties": { "table": { "type": "string" }, "ids": { "type": "array", "minItems": 1, "maxItems": BATCH, "items": { "type": "string" } } },
                "required": ["table", "ids"]
            }),
        },
    ]);
    tools
}

pub fn is_tool(name: &str) -> bool {
    matches!(name, "table_define" | "table_rows" | "row_add" | "row_update" | "row_delete")
}

pub async fn call(app: &App, caller: &Caller, name: &str, args: &Value) -> anyhow::Result<String> {
    if name == "table_define" {
        let columns = read_columns(&args["columns"])?;
        let (table, made) = define(app, caller, args["name"].as_str().context("name is needed")?, columns).await?;
        let cols: Vec<String> = table.columns.iter().map(|c| format!("{} ({})", c.name, kind_words(c.kind))).collect();
        return Ok(format!("{} the table {}; columns: {}.", if made { "Made" } else { "Kept" }, table.name, cols.join(", ")));
    }
    if count(app, &caller.person, &caller.bot).await == 0 {
        bail!("You have no table yet; make one with table_define.");
    }
    if name == "table_rows" && args["table"].as_str().is_none_or(|t| t.trim().is_empty()) {
        let tables = list(app, &caller.person, &caller.bot).await?;
        let out: Vec<Value> = tables.iter().map(|t| json!({ "table": t.name, "rows": t.rows, "columns": t.columns.iter().map(column_json).collect::<Vec<_>>() })).collect();
        return Ok(json!({ "tables": out }).to_string());
    }
    let table = own_table(app, caller, args).await?;
    match name {
        "table_rows" => {
            let specs: Vec<FilterSpec> = match args.get("filter").filter(|f| !f.is_null()) {
                Some(f) => serde_json::from_value(f.clone()).map_err(|e| anyhow::anyhow!("The filter is a list of {{column, op, value}}: {e}"))?,
                None => vec![],
            };
            let filters = resolve_filters(&table, &specs).map_err(|e| anyhow::anyhow!(e))?;
            let rows = all_rows(app, &table.id).await?;
            let mut hits: Vec<&StoredRow> = rows.iter().filter(|r| matches(r, &filters)).collect();
            if let Some(by) = args["order_by"].as_str().filter(|b| !b.trim().is_empty()) {
                let col = column(&table, by).map_err(|e| anyhow::anyhow!(e))?;
                sort(&mut hits, &col.name, args["descending"].as_bool().unwrap_or(false));
            }
            let total = hits.len();
            let offset = args["offset"].as_u64().unwrap_or(0) as usize;
            let limit = (args["limit"].as_u64().unwrap_or(PAGE as u64) as usize).clamp(1, PAGE);
            let shown: Vec<Value> = hits.iter().skip(offset).take(limit).map(|r| json!({ "id": r.id, "values": r.values })).collect();
            Ok(json!({ "table": table.name, "total": total, "offset": offset, "rows": shown }).to_string())
        }
        "row_add" => {
            let given = args["rows"].as_array().context("rows is needed")?;
            if given.is_empty() || given.len() > BATCH {
                bail!("Give 1 to {BATCH} rows at a time.");
            }
            let ids = add_checked(app, &table, given).await?;
            Ok(format!("Added {} row(s) to {}; ids: {}.", ids.len(), table.name, ids.join(", ")))
        }
        "row_update" => {
            let id = args["id"].as_str().context("id is needed")?;
            if !update_checked(app, &table, id, &args["values"]).await? {
                bail!("The table {} has no row {id}; table_rows shows the ids.", table.name);
            }
            Ok("Changed the row.".into())
        }
        "row_delete" => {
            let ids: Vec<&str> = args["ids"].as_array().context("ids is needed")?.iter().filter_map(Value::as_str).collect();
            if ids.is_empty() || ids.len() > BATCH {
                bail!("Give 1 to {BATCH} ids at a time.");
            }
            let gone = delete_checked(app, &table, &ids).await?;
            Ok(format!("Deleted {gone} of {} row(s).", ids.len()))
        }
        other => bail!("unknown tool {other}"),
    }
}

pub(crate) fn column_json(c: &TableColumn) -> Value {
    if c.kind == ColumnKind::Choice { json!({ "name": c.name, "kind": "choice", "options": c.options }) } else { json!({ "name": c.name, "kind": kind_words(c.kind) }) }
}

/// The table a tool call names, if it is the caller's own.
pub async fn own_table(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<Table> {
    let name = args["table"].as_str().context("table is needed")?;
    match find(app, &caller.person, &caller.bot, name).await? {
        Some(t) => Ok(t),
        None => bail!("You have no table {name}; table_rows without a table lists yours."),
    }
}
