//! The earlier Leaf Bot's bot tables and the dashboards drawn from them.
//!
//! A table comes over to its bot's person with its rows, each value checked as a bot's write is checked here, so every
//! tile that reads the table can work it out. A dashboard there was one page by name for the whole server, with tiles
//! from any bot; here a dashboard is one bot's, so each bot with tiles on it gets a dashboard of that name. A tile
//! comes over only when it can be drawn the same here: a card a bot wrote, a smallest or largest value, and a period
//! of 90 days or a quarter have nothing to stand for them, so those tiles are named in the report instead of being
//! shown differently. A tile that only changes how it is drawn (a line as bars, a chart's split by a second column
//! dropped) comes over and is named too.

use super::{Opener, Unpacked, millis, str_of};
use crate::dashboards::{self, Bucket, Period, Span_, Spec};
use crate::tables::{self, FilterSpec, Op, Table};
use protocol::{Aggregate, ColumnKind, TableColumn, TileShow};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};

/// Leaf Bot's table and column names ran to 80 and 60 characters; this server's to 60.
const NAME_MAX: usize = 60;
const TEXT_MAX: usize = 2_000;

#[derive(Debug)]
pub struct ImportTable {
    pub id: String,
    pub bot: String,
    pub name: String,
    pub columns: Vec<TableColumn>,
    pub created_at: i64,
    pub updated_at: i64,
    pub rows: Vec<ImportRow>,
}

#[derive(Debug)]
pub struct ImportRow {
    pub id: String,
    /// The row's values as a JSON object, already checked against the columns.
    pub data: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug)]
pub struct ImportDashboard {
    pub id: String,
    pub bot: String,
    pub name: String,
    pub tiles: Vec<Spec>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A tile by its dashboard and title, with what happened to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TileNote {
    pub dashboard: String,
    pub title: String,
    pub why: &'static str,
}

/// Tables and dashboards by whose they are, as the person's id in Leaf Bot.
#[derive(Debug, Default)]
pub struct Panels {
    pub tables: Vec<(String, ImportTable)>,
    pub dashboards: Vec<(String, ImportDashboard)>,
    /// Tiles that do not come over.
    pub tiles_left_out: Vec<TileNote>,
    /// Tiles that come over drawn a little differently.
    pub tiles_changed: Vec<TileNote>,
    /// Cells and rows a table here could not hold: a value of the wrong kind, a row or table over the size limits.
    pub cells_left_out: usize,
    pub rows_left_out: usize,
}

/// What `write` added.
#[derive(Debug, Default)]
pub struct Written {
    pub tables: usize,
    pub rows: usize,
    pub dashboards: usize,
    pub tiles: usize,
}

/// A sealed JSON value as Leaf Bot kept it: the object itself, or its text sealed when sealing was on.
fn json_of(open: &Opener, v: Option<&Value>) -> Option<Value> {
    match v? {
        Value::String(_) => serde_json::from_str(&open.text(v)?).ok(),
        Value::Null => None,
        other => Some(other.clone()),
    }
}

fn kind_of(leaf: &str) -> ColumnKind {
    match leaf {
        "number" => ColumnKind::Number,
        "date" => ColumnKind::Date,
        "bool" => ColumnKind::Checkbox,
        // text, longtext, url and link all read as words.
        _ => ColumnKind::Text,
    }
}

fn short(name: &str) -> String {
    name.trim().chars().take(NAME_MAX).collect()
}

/// One cell as a table here keeps it, or None when it cannot hold it. A date written with a time keeps its day.
fn cell(col: &TableColumn, v: &Value) -> Option<Value> {
    let v = match (col.kind, v) {
        (ColumnKind::Date, Value::String(s)) if s.len() > 10 && s.is_char_boundary(10) => Value::String(s[..10].to_owned()),
        (ColumnKind::Text, Value::String(s)) if s.chars().count() > TEXT_MAX => Value::String(s.chars().take(TEXT_MAX).collect()),
        _ => v.clone(),
    };
    tables::coerce(col, &v).ok()
}

fn read_table(open: &Opener, t: &Map<String, Value>, rows: Vec<&Map<String, Value>>, panels: &mut Panels) -> Option<ImportTable> {
    let id = str_of(t, "id")?;
    let bot = str_of(t, "botId")?;
    let name = short(&str_of(t, "name")?);
    if name.is_empty() {
        return None;
    }
    let mut columns: Vec<TableColumn> = Vec::new();
    for c in t.get("columns").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
        let Some(cname) = c.get("name").and_then(Value::as_str).map(short).filter(|n| !n.is_empty()) else { continue };
        if columns.len() == tables::COLUMNS_MAX || columns.iter().any(|o| o.name.to_lowercase() == cname.to_lowercase()) {
            continue;
        }
        columns.push(TableColumn { name: cname, kind: kind_of(c.get("type").and_then(Value::as_str).unwrap_or("text")), options: vec![] });
    }
    let created_at = millis(t.get("createdAt")).unwrap_or_else(crate::now_ms);
    let table = Table { id: id.clone(), bot: bot.clone(), name: name.clone(), columns: columns.clone() };
    let mut out = Vec::new();
    let mut bytes = 0i64;
    for r in rows {
        let Some(row_id) = str_of(r, "id") else { continue };
        let Some(Value::Object(values)) = json_of(open, r.get("values")) else {
            panels.rows_left_out += 1;
            continue;
        };
        let mut data = Map::new();
        for (key, v) in &values {
            if v.is_null() {
                continue;
            }
            match tables::column(&table, key).ok().and_then(|col| cell(col, v).map(|v| (col.name.clone(), v))) {
                Some((_, Value::Null)) => {}
                Some((k, v)) => {
                    data.insert(k, v);
                }
                None => panels.cells_left_out += 1,
            }
        }
        let data = Value::Object(data).to_string();
        if out.len() as i64 >= tables::ROWS_MAX || data.len() > tables::ROW_BYTES_MAX || bytes + data.len() as i64 > tables::TABLE_BYTES_MAX {
            panels.rows_left_out += 1;
            continue;
        }
        bytes += data.len() as i64;
        let row_created = millis(r.get("createdAt")).unwrap_or(created_at);
        out.push(ImportRow { id: row_id, data, created_at: row_created, updated_at: millis(r.get("updatedAt")).unwrap_or(row_created) });
    }
    Some(ImportTable { id, bot, name, columns, created_at, updated_at: millis(t.get("updatedAt")).unwrap_or(created_at), rows: out })
}

/// Leaf Bot's filter, one condition a line: `column=value`, `column!=value`, `column~=words`, or a bare column for one
/// that is filled. None when a line is none of these.
fn filters(text: &str) -> Option<Vec<FilterSpec>> {
    let mut out = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        let at = line.find(['=', '!', '~']);
        let spec = match at {
            None => FilterSpec { column: line.to_owned(), op: Op::Filled, value: None },
            Some(i) => {
                let (column, rest) = line.split_at(i);
                let (op, value) = if let Some(v) = rest.strip_prefix("!=") {
                    (Op::Ne, v)
                } else if let Some(v) = rest.strip_prefix("~=") {
                    (Op::Contains, v)
                } else if let Some(v) = rest.strip_prefix('=') {
                    (Op::Eq, v)
                } else {
                    return None;
                };
                FilterSpec { column: column.trim().to_owned(), op, value: Some(Value::String(value.trim().to_owned())) }
            }
        };
        out.push(spec);
    }
    Some(out)
}

/// A tile as this server keeps it, with a note when it is drawn differently; Err with why it cannot come over.
fn tile(raw: &Value, tables_of_bot: &[&ImportTable]) -> Result<(Spec, Option<&'static str>), &'static str> {
    let s = |k: &str| raw.get(k).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let title: String = s("title").ok_or("it has no title")?.chars().take(80).collect();
    let show = s("show").unwrap_or("number");
    if show == "card" {
        return Err("it was a card its bot wrote, which a tile here cannot hold");
    }
    let table_name = s("table").ok_or("it read no table")?;
    let found = tables_of_bot.iter().find(|t| t.name.to_lowercase() == short(table_name).to_lowercase()).ok_or("its table is gone")?;
    let table = Table { id: found.id.clone(), bot: found.bot.clone(), name: found.name.clone(), columns: found.columns.clone() };
    let aggregate = match s("measure").unwrap_or("count") {
        "count" => Aggregate::Count,
        "sum" => Aggregate::Sum,
        "avg" => Aggregate::Avg,
        _ => return Err("it showed a smallest or largest value, which a tile here does not work out"),
    };
    let date_column = s("dateColumn").map(str::to_owned);
    let span = match s("period").unwrap_or("all") {
        "all" => None,
        "today" => Some(Span_::Today),
        "7d" => Some(Span_::Last7Days),
        "30d" => Some(Span_::Last30Days),
        "month" => Some(Span_::Month),
        "year" => Some(Span_::Year),
        _ => return Err("it counted a period (90 days or a quarter) a tile here does not have"),
    };
    let period = match (span, &date_column) {
        (None, _) => None,
        (Some(span), Some(column)) => Some(Period { column: column.clone(), span }),
        (Some(_), None) => return Err("it had a period but no date column"),
    };
    let filter = match s("filter") {
        Some(text) => filters(text).ok_or("its filter is not one a tile here reads")?,
        None => vec![],
    };
    let mut note = None;
    let mut spec = Spec {
        title,
        table: table.name.clone(),
        show: TileShow::Number,
        aggregate,
        column: s("column").map(str::to_owned),
        filter,
        period,
        goal: raw.get("goal").and_then(Value::as_f64),
        group_by: None,
        bucket: None,
        columns: vec![],
        limit: None,
        order_by: None,
        descending: false,
    };
    let bucket = match s("bucket") {
        Some("week") => Some(Bucket::Week),
        Some("month") => Some(Bucket::Month),
        Some(_) => Some(Bucket::Day),
        None => None,
    };
    match show {
        "number" => {}
        "progress" => {
            if spec.goal.is_none() {
                return Err("it was a progress bar without a goal");
            }
        }
        "bar" | "line" | "area" => {
            spec.show = TileShow::Bar;
            let over_time = bucket.is_some() || show != "bar";
            if over_time {
                spec.group_by = Some(date_column.clone().ok_or("it was a chart over time without a date column")?);
                spec.bucket = Some(bucket.unwrap_or(Bucket::Day));
                if s("groupBy").is_some() {
                    note = Some("it shows the total for each day, without the split by its second column");
                } else if show != "bar" {
                    note = Some("it is drawn as bars");
                }
            } else {
                spec.group_by = Some(s("groupBy").ok_or("it was a bar chart without a column to group by")?.to_owned());
            }
        }
        "rows" => {
            spec.show = TileShow::Rows;
            spec.columns = raw.get("columns").and_then(Value::as_array).map(|c| c.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default();
            spec.limit = raw.get("limit").and_then(Value::as_u64).map(|l| l as usize);
            if let Some(d) = &date_column {
                spec.order_by = Some(d.clone());
                spec.descending = true;
            }
        }
        _ => return Err("it was drawn in a way a tile here is not"),
    }
    dashboards::check(&spec, &table).map_err(|_| "it names a column its table does not have here")?;
    Ok((spec, note))
}

pub(super) fn read(unpacked: &Unpacked, open: &Opener, bot_owner: &HashMap<String, String>) -> anyhow::Result<Panels> {
    let mut panels = Panels::default();
    let rows = unpacked.rows("bot_table_rows")?;
    let mut rows_of: HashMap<String, Vec<&Map<String, Value>>> = HashMap::new();
    for r in &rows {
        if let Some(t) = str_of(r, "tableId") {
            rows_of.entry(t).or_default().push(r);
        }
    }
    let mut per_bot: HashMap<String, usize> = HashMap::new();
    for t in unpacked.rows("bot_tables")? {
        let Some(whose) = str_of(&t, "botId").and_then(|b| bot_owner.get(&b).cloned()) else { continue };
        let mut table_rows = rows_of.remove(&str_of(&t, "id").unwrap_or_default()).unwrap_or_default();
        // Newest kept first, as a full table here holds its latest rows.
        table_rows.sort_by_key(|r| std::cmp::Reverse(millis(r.get("createdAt")).unwrap_or(0)));
        let Some(table) = read_table(open, &t, table_rows, &mut panels) else { continue };
        let n = per_bot.entry(table.bot.clone()).or_default();
        if *n as i64 >= tables::TABLES_MAX {
            panels.rows_left_out += table.rows.len();
            continue;
        }
        *n += 1;
        panels.tables.push((whose, table));
    }

    let names: HashMap<String, (String, i64, i64)> = unpacked
        .rows("dashboards")?
        .iter()
        .filter_map(|d| {
            let created = millis(d.get("createdAt")).unwrap_or_else(crate::now_ms);
            Some((str_of(d, "id")?, (str_of(d, "name")?.trim().chars().take(80).collect(), created, millis(d.get("updatedAt")).unwrap_or(created))))
        })
        .collect();
    let mut tiles = unpacked.rows("dashboard_tiles")?;
    tiles.sort_by_key(|t| t.get("position").and_then(Value::as_i64).unwrap_or(0));
    // One dashboard here for each bot with tiles on a dashboard there, in the order the dashboards were made.
    let mut made: BTreeMap<(String, String), ImportDashboard> = BTreeMap::new();
    for t in &tiles {
        let (Some(dash), Some(bot)) = (str_of(t, "dashboardId"), str_of(t, "botId")) else { continue };
        let Some((name, created_at, updated_at)) = names.get(&dash) else { continue };
        let title = t.get("spec").and_then(|s| s.get("title")).and_then(Value::as_str).or_else(|| t.get("title").and_then(Value::as_str)).unwrap_or_default();
        let note = |why| TileNote { dashboard: name.clone(), title: title.to_owned(), why };
        let Some(whose) = bot_owner.get(&bot) else {
            panels.tiles_left_out.push(note("its bot did not come over"));
            continue;
        };
        let bot_tables: Vec<&ImportTable> = panels.tables.iter().filter(|(w, tb)| w == whose && tb.bot == bot).map(|(_, tb)| tb).collect();
        let spec = t.get("spec").cloned().unwrap_or(Value::Null);
        match tile(&spec, &bot_tables) {
            Err(why) => panels.tiles_left_out.push(note(why)),
            Ok((spec, changed)) => {
                let d = made.entry((dash.clone(), bot.clone())).or_insert_with(|| ImportDashboard {
                    // The bot's part of a dashboard keeps one id however often it is imported.
                    id: format!("{dash}:{bot}"),
                    bot: bot.clone(),
                    name: name.clone(),
                    tiles: vec![],
                    created_at: *created_at,
                    updated_at: *updated_at,
                });
                if d.tiles.len() == dashboards::TILES_MAX {
                    panels.tiles_left_out.push(note("its dashboard here is full"));
                    continue;
                }
                if let Some(why) = changed {
                    panels.tiles_changed.push(note(why));
                }
                d.tiles.push(spec);
            }
        }
    }
    let mut dashboards: Vec<ImportDashboard> = made.into_values().collect();
    dashboards.sort_by_key(|d| d.created_at);
    for d in dashboards {
        let whose = bot_owner[&d.bot].clone();
        panels.dashboards.push((whose, d));
    }
    Ok(panels)
}

/// Writes one person's tables and dashboards; one whose id or name is here already is left as it is, rows and all.
pub(super) async fn write(app: &crate::App, owner: &str, tables: &[&ImportTable], dashboards: &[&ImportDashboard]) -> anyhow::Result<Written> {
    let mut written = Written::default();
    let mut w = app.hub.writer().await;
    for t in tables {
        let done = sqlx::query("INSERT OR IGNORE INTO bot_tables (id, owner, bot, name, columns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(&t.id)
            .bind(owner)
            .bind(&t.bot)
            .bind(&t.name)
            .bind(serde_json::to_string(&t.columns)?)
            .bind(t.created_at)
            .bind(t.updated_at)
            .execute(&mut *w)
            .await?;
        if done.rows_affected() == 0 {
            continue;
        }
        written.tables += 1;
        for r in &t.rows {
            let done = sqlx::query("INSERT OR IGNORE INTO bot_table_rows (id, tbl, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
                .bind(&r.id)
                .bind(&t.id)
                .bind(&r.data)
                .bind(r.created_at)
                .bind(r.updated_at)
                .execute(&mut *w)
                .await?;
            written.rows += done.rows_affected() as usize;
        }
    }
    for d in dashboards {
        let have: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM dashboards WHERE owner = ? AND bot = ?").bind(owner).bind(&d.bot).fetch_one(&mut *w).await?;
        if have >= dashboards::DASHBOARDS_MAX {
            continue;
        }
        let done = sqlx::query("INSERT OR IGNORE INTO dashboards (id, owner, bot, name, tiles, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(&d.id)
            .bind(owner)
            .bind(&d.bot)
            .bind(&d.name)
            .bind(serde_json::to_string(&d.tiles)?)
            .bind(d.created_at)
            .bind(d.updated_at)
            .execute(&mut *w)
            .await?;
        if done.rows_affected() > 0 {
            written.dashboards += 1;
            written.tiles += d.tiles.len();
        }
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaf_bot_filters_read_as_conditions() {
        let f = filters("Durum=Düşmedi\nNot~=acil\nTür!=Çek\n# a note\nMüşteri").unwrap();
        let got: Vec<(&str, Op, Option<&str>)> = f.iter().map(|f| (f.column.as_str(), f.op, f.value.as_ref().and_then(Value::as_str))).collect();
        assert_eq!(got, vec![
            ("Durum", Op::Eq, Some("Düşmedi")),
            ("Not", Op::Contains, Some("acil")),
            ("Tür", Op::Ne, Some("Çek")),
            ("Müşteri", Op::Filled, None),
        ]);
        assert!(filters("a!b").is_none());
    }

    #[test]
    fn a_date_written_with_its_time_keeps_its_day() {
        let col = TableColumn { name: "Tarih".into(), kind: ColumnKind::Date, options: vec![] };
        assert_eq!(cell(&col, &Value::from("2026-12-01T09:00:00.000Z")), Some(Value::from("2026-12-01")));
        assert_eq!(cell(&col, &Value::from("dün")), None);
    }
}
