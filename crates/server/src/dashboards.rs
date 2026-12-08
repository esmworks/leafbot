//! Dashboards: a bot shows what its tables hold on dashboards of tiles, and the person sees them in the app. A tile
//! reads one table of the bot and shows a number (a count, sum or average, with a filter, a period and a goal), bars
//! (one for each group of a column, or each day, week or month of a date column) or a short list of rows. A tile is
//! stored as what it reads and how, never as numbers: the server works the numbers out whenever a dashboard is read,
//! so they are always the table's of the moment, and the app only draws them.

use crate::mcp::{Caller, Tool};
use crate::tables::{self, FilterSpec, StoredRow, Table};
use crate::{App, new_id, now_ms};
use anyhow::{Context, bail};
use jiff::civil::Date;
use jiff::{Span, tz::TimeZone};
use protocol::{Aggregate, ColumnKind, Dashboard, Tile, TileBar, TileShow};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;

/// Dashboards one bot may have, and tiles on one.
pub const DASHBOARDS_MAX: i64 = 20;
pub const TILES_MAX: usize = 12;
/// Bars a tile draws: the most of a text column, the latest of a date one.
const BARS_MAX: usize = 12;
const DATE_BARS_MAX: usize = 24;
const ROWS_DEFAULT: usize = 5;
const ROWS_MAX: usize = 20;
const NAME_MAX: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Bucket {
    Day,
    Week,
    Month,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Span_ {
    Today,
    Week,
    Month,
    Year,
    Last7Days,
    Last30Days,
}

/// Only rows whose date column falls in the span count. Spans are read in UTC days, Monday to Sunday for a week.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Period {
    pub column: String,
    pub span: Span_,
}

/// A tile as the bot wrote it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Spec {
    pub title: String,
    /// The name of the table it reads.
    pub table: String,
    pub show: TileShow,
    #[serde(default = "count")]
    pub aggregate: Aggregate,
    #[serde(default)]
    pub column: Option<String>,
    #[serde(default)]
    pub filter: Vec<FilterSpec>,
    #[serde(default)]
    pub period: Option<Period>,
    #[serde(default)]
    pub goal: Option<f64>,
    #[serde(default)]
    pub group_by: Option<String>,
    #[serde(default)]
    pub bucket: Option<Bucket>,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub order_by: Option<String>,
    #[serde(default)]
    pub descending: bool,
}

fn count() -> Aggregate {
    Aggregate::Count
}

// ---- Working a tile out --------------------------------------------------------------------------------------------

fn span_of(period: &Period, today: Date) -> Result<(Date, Date), String> {
    let days = |d: Date, n: i64| d.checked_sub(Span::new().days(n)).map_err(|e| e.to_string());
    Ok(match period.span {
        Span_::Today => (today, today),
        Span_::Week => {
            let monday = days(today, i64::from(today.weekday().to_monday_zero_offset()))?;
            (monday, monday.checked_add(Span::new().days(6)).map_err(|e| e.to_string())?)
        }
        Span_::Month => (today.first_of_month(), today.last_of_month()),
        Span_::Year => (today.first_of_year(), today.last_of_year()),
        Span_::Last7Days => (days(today, 6)?, today),
        Span_::Last30Days => (days(today, 29)?, today),
    })
}

/// A day written for the bars of a bucket: the day, the Monday of its week, or its month.
fn bucket_label(day: &str, bucket: Bucket) -> Option<String> {
    let d: Date = day.parse().ok()?;
    Some(match bucket {
        Bucket::Day => d.to_string(),
        Bucket::Week => d.checked_sub(Span::new().days(i64::from(d.weekday().to_monday_zero_offset()))).ok()?.to_string(),
        Bucket::Month => format!("{:04}-{:02}", d.year(), d.month()),
    })
}

/// Checks a tile against its table: every column it names is there and of a kind that fits.
pub fn check(spec: &Spec, table: &Table) -> Result<(), String> {
    if spec.title.trim().is_empty() || spec.title.chars().count() > NAME_MAX {
        return Err(format!("A tile's title is 1 to {NAME_MAX} characters."));
    }
    if matches!(spec.show, TileShow::Unknown) || matches!(spec.aggregate, Aggregate::Unknown) {
        return Err("show is number, bar or rows; aggregate is count, sum or avg.".into());
    }
    tables::resolve_filters(table, &spec.filter)?;
    if spec.columns.len() > tables::COLUMNS_MAX {
        return Err(format!("A tile shows at most {} columns.", tables::COLUMNS_MAX));
    }
    if let Some(p) = &spec.period {
        let c = tables::column(table, &p.column)?;
        if c.kind != ColumnKind::Date {
            return Err(format!("A period needs a date column; {} is not one.", c.name));
        }
    }
    let value_column = |need: bool| -> Result<(), String> {
        match (&spec.aggregate, &spec.column) {
            (Aggregate::Count, _) => Ok(()),
            (_, None) => Err("sum and avg need a column to work on.".into()),
            (_, Some(name)) => {
                let c = tables::column(table, name)?;
                if c.kind == ColumnKind::Number { Ok(()) } else if need { Err(format!("sum and avg need a number column; {} is not one.", c.name)) } else { Ok(()) }
            }
        }
    };
    match spec.show {
        TileShow::Number => value_column(true)?,
        TileShow::Bar => {
            value_column(true)?;
            let name = spec.group_by.as_deref().ok_or("A bar tile needs group_by, the column to group by.")?;
            let c = tables::column(table, name)?;
            if spec.bucket.is_some() && c.kind != ColumnKind::Date {
                return Err(format!("bucket groups a date column by day, week or month; {} is not a date.", c.name));
            }
        }
        TileShow::Rows => {
            if spec.limit.is_some_and(|l| l == 0 || l > ROWS_MAX) {
                return Err(format!("limit is 1 to {ROWS_MAX}."));
            }
            for name in &spec.columns {
                tables::column(table, name)?;
            }
            if let Some(by) = &spec.order_by {
                tables::column(table, by)?;
            }
        }
        TileShow::Unknown => {}
    }
    Ok(())
}

/// Works a tile out from the table's rows (newest first); `today` is the day periods are counted from.
pub fn compute(spec: &Spec, table: &Table, rows: &[StoredRow], today: Date) -> Result<Tile, String> {
    check(spec, table)?;
    let filters = tables::resolve_filters(table, &spec.filter)?;
    let range = match &spec.period {
        Some(p) => {
            let (from, to) = span_of(p, today)?;
            Some((tables::column(table, &p.column)?.name.clone(), from.to_string(), to.to_string()))
        }
        None => None,
    };
    let mut hits: Vec<&StoredRow> = rows
        .iter()
        .filter(|r| tables::matches(r, &filters))
        .filter(|r| match &range {
            Some((col, from, to)) => r.values.get(col).and_then(Value::as_str).is_some_and(|d| d >= from.as_str() && d <= to.as_str()),
            None => true,
        })
        .collect();
    let value_col = match (&spec.aggregate, &spec.column) {
        (Aggregate::Count, _) | (_, None) => None,
        (_, Some(name)) => Some(tables::column(table, name)?.name.clone()),
    };
    let mut tile = Tile {
        title: spec.title.clone(),
        show: spec.show,
        table: table.name.clone(),
        aggregate: spec.aggregate,
        column: value_col.clone().unwrap_or_default(),
        value: None,
        goal: spec.goal,
        bars: vec![],
        columns: vec![],
        rows: vec![],
        missing: false,
    };
    let figure = |sum: f64, numbers: usize, n: usize| match spec.aggregate {
        Aggregate::Count => Some(n as f64),
        Aggregate::Sum => Some(sum),
        Aggregate::Avg if numbers > 0 => Some(sum / numbers as f64),
        _ => None,
    };
    let number_of = |r: &StoredRow| value_col.as_ref().and_then(|c| r.values.get(c)).and_then(Value::as_f64);
    match spec.show {
        TileShow::Number => {
            let nums: Vec<f64> = hits.iter().filter_map(|r| number_of(r)).collect();
            tile.value = figure(nums.iter().sum(), nums.len(), hits.len());
        }
        TileShow::Bar => {
            let group = tables::column(table, spec.group_by.as_deref().unwrap_or_default())?;
            let bucket = (group.kind == ColumnKind::Date).then(|| spec.bucket.unwrap_or(Bucket::Day));
            // label -> (sum, numbers, rows)
            let mut groups: BTreeMap<String, (f64, usize, usize)> = BTreeMap::new();
            for r in &hits {
                let label = match (r.values.get(&group.name), bucket) {
                    (Some(Value::String(d)), Some(b)) => bucket_label(d, b).unwrap_or_default(),
                    (Some(v), _) => tables::cell(Some(v)),
                    (None, _) => String::new(),
                };
                let g = groups.entry(label).or_default();
                g.2 += 1;
                if let Some(x) = number_of(r) {
                    g.0 += x;
                    g.1 += 1;
                }
            }
            let mut bars: Vec<TileBar> = groups.into_iter().filter_map(|(label, (sum, nums, n))| figure(sum, nums, n).map(|value| TileBar { label, value })).collect();
            if bucket.is_some() {
                // Days run in order; a long stretch shows its latest.
                let skip = bars.len().saturating_sub(DATE_BARS_MAX);
                bars.drain(..skip);
            } else {
                bars.sort_by(|a, b| b.value.partial_cmp(&a.value).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.label.cmp(&b.label)));
                bars.truncate(BARS_MAX);
            }
            tile.bars = bars;
        }
        TileShow::Rows => {
            let names: Vec<String> = if spec.columns.is_empty() {
                table.columns.iter().take(4).map(|c| c.name.clone()).collect()
            } else {
                spec.columns.iter().map(|c| tables::column(table, c).map(|c| c.name.clone())).collect::<Result<_, _>>()?
            };
            if let Some(by) = &spec.order_by {
                tables::sort(&mut hits, &tables::column(table, by)?.name, spec.descending);
            }
            let limit = spec.limit.unwrap_or(ROWS_DEFAULT).clamp(1, ROWS_MAX);
            tile.rows = hits.iter().take(limit).map(|r| names.iter().map(|n| tables::cell(r.values.get(n))).collect()).collect();
            tile.columns = names;
        }
        TileShow::Unknown => {}
    }
    Ok(tile)
}

/// What a tile is when its table or a column of it is gone: nothing to show but its title.
fn gone(spec: &Spec) -> Tile {
    Tile {
        title: spec.title.clone(),
        show: spec.show,
        table: spec.table.clone(),
        aggregate: spec.aggregate,
        column: spec.column.clone().unwrap_or_default(),
        value: None,
        goal: spec.goal,
        bars: vec![],
        columns: vec![],
        rows: vec![],
        missing: true,
    }
}

fn today() -> Date {
    TimeZone::UTC.to_datetime(jiff::Timestamp::now()).date()
}

/// Works the tiles of a bot out, reading each table once.
async fn work_out(app: &App, owner: &str, bot: &str, specs: &[Spec]) -> anyhow::Result<Vec<Tile>> {
    let mut read: BTreeMap<String, Option<(Table, Vec<StoredRow>)>> = BTreeMap::new();
    let mut out = Vec::new();
    for spec in specs {
        let key = spec.table.to_lowercase();
        if !read.contains_key(&key) {
            let found = match tables::find(app, owner, bot, &spec.table).await? {
                Some(t) => {
                    let rows = tables::all_rows(app, &t.id).await?;
                    Some((t, rows))
                }
                None => None,
            };
            read.insert(key.clone(), found);
        }
        out.push(match read.get(&key).and_then(Option::as_ref) {
            Some((table, rows)) => compute(spec, table, rows, today()).unwrap_or_else(|_| gone(spec)),
            None => gone(spec),
        });
    }
    Ok(out)
}

// ---- Keeping them ----------------------------------------------------------------------------------------------------

struct Stored {
    id: String,
    bot: String,
    name: String,
    specs: Vec<Spec>,
    updated_at: i64,
}

fn stored(r: &sqlx::sqlite::SqliteRow) -> Stored {
    Stored { id: r.get(0), bot: r.get(1), name: r.get(2), specs: serde_json::from_str(&r.get::<String, _>(3)).unwrap_or_default(), updated_at: r.get(4) }
}

const COLS: &str = "id, bot, name, tiles, updated_at";

/// The person's dashboards with their tiles worked out now, by bot and name.
pub async fn list(app: &App, owner: &str) -> anyhow::Result<Vec<Dashboard>> {
    let rows = sqlx::query(&format!("SELECT {COLS} FROM dashboards WHERE owner = ? ORDER BY bot, lower(name)")).bind(owner).fetch_all(&app.hub.read).await?;
    let mut out = Vec::new();
    for d in rows.iter().map(stored) {
        let tiles = work_out(app, owner, &d.bot, &d.specs).await?;
        out.push(Dashboard { id: d.id, bot: d.bot, name: d.name, tiles, updated_at: d.updated_at });
    }
    Ok(out)
}

/// Deletes a dashboard of `owner`'s; its tables stay.
pub async fn delete(app: &App, owner: &str, id: &str) -> anyhow::Result<bool> {
    let done = sqlx::query("DELETE FROM dashboards WHERE id = ? AND owner = ?").bind(id).bind(owner).execute(&mut *app.hub.writer().await).await?;
    Ok(done.rows_affected() > 0)
}

async fn find(app: &App, caller: &Caller, name: &str) -> anyhow::Result<Option<Stored>> {
    let row = sqlx::query(&format!("SELECT {COLS} FROM dashboards WHERE owner = ? AND bot = ? AND lower(name) = lower(?)"))
        .bind(&caller.person)
        .bind(&caller.bot)
        .bind(name.trim())
        .fetch_optional(&app.hub.read)
        .await?;
    Ok(row.as_ref().map(stored))
}

// ---- The tools -----------------------------------------------------------------------------------------------------

pub fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "dashboards_read",
            description: "Read your dashboards. Without a name: each dashboard with its tile titles. With a name: that dashboard's \
                          tiles with their values worked out now from your tables.",
            input_schema: json!({ "type": "object", "properties": { "dashboard": { "type": "string" } } }),
        },
        Tool {
            name: "dashboard_tile_set",
            description: "Put a tile on one of your dashboards (made if it is not there), or replace the tile of the same title. A tile \
                          reads one of your tables. show=number: the aggregate (count, sum or avg of a number column) of the rows that \
                          pass the filter and fall in the period, optionally against a goal. show=bar: one bar for each value of \
                          group_by (for a date column, bucket it by day, week or month), each the count, sum or avg. show=rows: a \
                          short list of rows with the columns you choose. The numbers are worked out when the person looks.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "dashboard": { "type": "string", "description": "The dashboard's name." },
                    "title": { "type": "string", "description": "The tile's title; the same title replaces the tile." },
                    "table": { "type": "string" },
                    "show": { "type": "string", "enum": ["number", "bar", "rows"] },
                    "aggregate": { "type": "string", "enum": ["count", "sum", "avg"], "description": "count (the default) needs no column." },
                    "column": { "type": "string", "description": "The number column for sum and avg." },
                    "filter": tables::filter_schema(),
                    "period": {
                        "type": "object",
                        "description": "Only rows whose date column falls in the span (UTC days).",
                        "properties": {
                            "column": { "type": "string" },
                            "span": { "type": "string", "enum": ["today", "week", "month", "year", "last7_days", "last30_days"] }
                        },
                        "required": ["column", "span"]
                    },
                    "goal": { "type": "number", "description": "For a number tile: the figure it aims at." },
                    "group_by": { "type": "string", "description": "For a bar tile: the column to group by." },
                    "bucket": { "type": "string", "enum": ["day", "week", "month"], "description": "For a bar tile grouped by a date column (day by default)." },
                    "columns": { "type": "array", "items": { "type": "string" }, "description": "For a rows tile: the columns to show (the first four by default)." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": ROWS_MAX, "description": "For a rows tile: how many rows (5)." },
                    "order_by": { "type": "string", "description": "For a rows tile: sort by this column; else the newest rows." },
                    "descending": { "type": "boolean" }
                },
                "required": ["dashboard", "title", "table", "show"]
            }),
        },
        Tool {
            name: "dashboard_tile_remove",
            description: "Remove one of your tiles from a dashboard by its title.",
            input_schema: json!({
                "type": "object",
                "properties": { "dashboard": { "type": "string" }, "title": { "type": "string" } },
                "required": ["dashboard", "title"]
            }),
        },
    ]
}

pub fn is_tool(name: &str) -> bool {
    matches!(name, "dashboards_read" | "dashboard_tile_set" | "dashboard_tile_remove")
}

pub async fn call(app: &App, caller: &Caller, name: &str, args: &Value) -> anyhow::Result<String> {
    if tables::count(app, &caller.person, &caller.bot).await == 0 {
        bail!("You have no table yet; make one with table_define, then show it here.");
    }
    match name {
        "dashboards_read" => match args["dashboard"].as_str().map(str::trim).filter(|d| !d.is_empty()) {
            None => {
                let rows = sqlx::query(&format!("SELECT {COLS} FROM dashboards WHERE owner = ? AND bot = ? ORDER BY lower(name)")).bind(&caller.person).bind(&caller.bot).fetch_all(&app.hub.read).await?;
                let list: Vec<Value> = rows.iter().map(stored).map(|d| json!({ "dashboard": d.name, "tiles": d.specs.iter().map(|s| s.title.as_str()).collect::<Vec<_>>() })).collect();
                Ok(json!({ "dashboards": list }).to_string())
            }
            Some(n) => {
                let Some(d) = find(app, caller, n).await? else { bail!("You have no dashboard {n}; dashboards_read without a name lists yours.") };
                let tiles = work_out(app, &caller.person, &caller.bot, &d.specs).await?;
                Ok(json!({ "dashboard": d.name, "tiles": tiles }).to_string())
            }
        },
        "dashboard_tile_set" => {
            let dashboard = args["dashboard"].as_str().map(str::trim).filter(|d| !d.is_empty() && d.chars().count() <= NAME_MAX).context(format!("dashboard is a name of 1 to {NAME_MAX} characters"))?;
            let spec: Spec = serde_json::from_value(args.clone()).map_err(|e| anyhow::anyhow!("The tile is not valid: {e}"))?;
            let table = tables::own_table(app, caller, &json!({ "table": spec.table })).await?;
            check(&spec, &table).map_err(|e| anyhow::anyhow!(e))?;
            let spec = Spec { table: table.name.clone(), ..spec };
            let rows = tables::all_rows(app, &table.id).await?;
            let tile = compute(&spec, &table, &rows, today()).map_err(|e| anyhow::anyhow!(e))?;
            let now = now_ms();
            let mut w = app.hub.writer().await;
            let row = sqlx::query(&format!("SELECT {COLS} FROM dashboards WHERE owner = ? AND bot = ? AND lower(name) = lower(?)")).bind(&caller.person).bind(&caller.bot).bind(dashboard).fetch_optional(&mut *w).await?;
            let (id, name, mut specs) = match row.as_ref().map(stored) {
                Some(d) => (d.id, d.name, d.specs),
                None => {
                    let have: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM dashboards WHERE owner = ? AND bot = ?").bind(&caller.person).bind(&caller.bot).fetch_one(&mut *w).await?;
                    if have >= DASHBOARDS_MAX {
                        bail!("You have {DASHBOARDS_MAX} dashboards already; put the tile on one of them.");
                    }
                    let id = new_id();
                    sqlx::query("INSERT INTO dashboards (id, owner, bot, name, tiles, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?)")
                        .bind(&id)
                        .bind(&caller.person)
                        .bind(&caller.bot)
                        .bind(dashboard)
                        .bind(now)
                        .bind(now)
                        .execute(&mut *w)
                        .await?;
                    (id, dashboard.to_owned(), vec![])
                }
            };
            let same = |s: &Spec| s.title.trim().to_lowercase() == spec.title.trim().to_lowercase();
            let replaced = if let Some(slot) = specs.iter_mut().find(|s| same(s)) {
                *slot = spec;
                true
            } else {
                if specs.len() >= TILES_MAX {
                    bail!("The dashboard {name} has {TILES_MAX} tiles already; remove one first.");
                }
                specs.push(spec);
                false
            };
            sqlx::query("UPDATE dashboards SET tiles = ?, updated_at = ? WHERE id = ?").bind(serde_json::to_string(&specs)?).bind(now).bind(&id).execute(&mut *w).await?;
            Ok(format!("{} the tile on the dashboard {name}: {}", if replaced { "Replaced" } else { "Added" }, serde_json::to_string(&tile)?))
        }
        "dashboard_tile_remove" => {
            let n = args["dashboard"].as_str().context("dashboard is needed")?;
            let title = args["title"].as_str().context("title is needed")?.trim().to_lowercase();
            let mut w = app.hub.writer().await;
            let row = sqlx::query(&format!("SELECT {COLS} FROM dashboards WHERE owner = ? AND bot = ? AND lower(name) = lower(?)")).bind(&caller.person).bind(&caller.bot).bind(n.trim()).fetch_optional(&mut *w).await?;
            let Some(d) = row.as_ref().map(stored) else { bail!("You have no dashboard {n}; dashboards_read without a name lists yours.") };
            let mut specs = d.specs;
            let before = specs.len();
            specs.retain(|s| s.title.trim().to_lowercase() != title);
            if specs.len() == before {
                bail!("The dashboard {} has no tile {title}; dashboards_read shows its tiles.", d.name);
            }
            sqlx::query("UPDATE dashboards SET tiles = ?, updated_at = ? WHERE id = ?").bind(serde_json::to_string(&specs)?).bind(now_ms()).bind(&d.id).execute(&mut *w).await?;
            Ok("Removed the tile.".into())
        }
        other => bail!("unknown tool {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::TableColumn;
    use serde_json::Map;

    fn table() -> Table {
        let c = |name: &str, kind| TableColumn { name: name.into(), kind, options: vec![] };
        Table { id: "t".into(), bot: "b".into(), name: "Sales".into(), columns: vec![c("Item", ColumnKind::Text), c("Amount", ColumnKind::Number), c("Day", ColumnKind::Date)] }
    }

    fn row(item: &str, amount: f64, day: &str) -> StoredRow {
        let mut values = Map::new();
        values.insert("Item".into(), json!(item));
        values.insert("Amount".into(), json!(amount));
        values.insert("Day".into(), json!(day));
        StoredRow { id: item.into(), values }
    }

    fn spec(extra: Value) -> Spec {
        let mut base = json!({ "title": "t", "table": "Sales", "show": "number" });
        base.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    }

    fn rows() -> Vec<StoredRow> {
        vec![row("c", 5.0, "2026-12-09"), row("b", 20.0, "2026-12-02"), row("a", 10.0, "2026-11-30"), row("a", 30.0, "2026-11-01")]
    }

    #[test]
    fn a_number_counts_sums_and_averages_inside_its_period() {
        let today: Date = "2026-12-09".parse().unwrap(); // a Wednesday
        let t = table();
        let r = rows();
        let n = |extra| compute(&spec(extra), &t, &r, today).unwrap().value;
        assert_eq!(n(json!({})), Some(4.0));
        assert_eq!(n(json!({ "aggregate": "sum", "column": "Amount" })), Some(65.0));
        assert_eq!(n(json!({ "aggregate": "avg", "column": "Amount" })), Some(16.25));
        // The week of Monday 7 December has one row; the month has two.
        assert_eq!(n(json!({ "period": { "column": "Day", "span": "week" } })), Some(1.0));
        assert_eq!(n(json!({ "period": { "column": "Day", "span": "month" } })), Some(2.0));
        assert_eq!(n(json!({ "period": { "column": "Day", "span": "last7_days" } })), Some(1.0));
        assert_eq!(n(json!({ "period": { "column": "Day", "span": "last30_days" } })), Some(3.0));
        assert_eq!(n(json!({ "aggregate": "sum", "column": "Amount", "filter": [{ "column": "Item", "op": "eq", "value": "A" }] })), Some(40.0));
        assert_eq!(n(json!({ "aggregate": "avg", "column": "Amount", "filter": [{ "column": "Item", "op": "eq", "value": "zzz" }] })), None);
    }

    #[test]
    fn bars_group_by_a_column_or_by_a_bucket_of_a_date() {
        let today: Date = "2026-12-09".parse().unwrap();
        let t = table();
        let r = rows();
        let by_item = compute(&spec(json!({ "show": "bar", "group_by": "Item", "aggregate": "sum", "column": "Amount" })), &t, &r, today).unwrap();
        let got: Vec<(&str, f64)> = by_item.bars.iter().map(|b| (b.label.as_str(), b.value)).collect();
        assert_eq!(got, vec![("a", 40.0), ("b", 20.0), ("c", 5.0)], "biggest first");
        let by_month = compute(&spec(json!({ "show": "bar", "group_by": "Day", "bucket": "month" })), &t, &r, today).unwrap();
        let got: Vec<(&str, f64)> = by_month.bars.iter().map(|b| (b.label.as_str(), b.value)).collect();
        assert_eq!(got, vec![("2026-11", 2.0), ("2026-12", 2.0)], "months in order");
        let by_week = compute(&spec(json!({ "show": "bar", "group_by": "Day", "bucket": "week" })), &t, &r, today).unwrap();
        assert_eq!(by_week.bars.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), vec!["2026-10-26", "2026-11-30", "2026-12-07"]);
    }

    #[test]
    fn rows_show_the_chosen_columns_newest_first_up_to_the_limit() {
        let today: Date = "2026-12-09".parse().unwrap();
        let t = table();
        let r = rows();
        let tile = compute(&spec(json!({ "show": "rows", "columns": ["Item", "Amount"], "limit": 2 })), &t, &r, today).unwrap();
        assert_eq!(tile.columns, vec!["Item", "Amount"]);
        assert_eq!(tile.rows, vec![vec!["c", "5"], vec!["b", "20"]]);
        let by = compute(&spec(json!({ "show": "rows", "columns": ["Item"], "limit": 1, "order_by": "Amount", "descending": true })), &t, &r, today).unwrap();
        assert_eq!(by.rows, vec![vec!["a"]]);
    }

    #[test]
    fn a_tile_that_does_not_fit_its_table_is_refused() {
        let t = table();
        for extra in [
            json!({ "aggregate": "sum" }),
            json!({ "aggregate": "sum", "column": "Item" }),
            json!({ "show": "bar" }),
            json!({ "show": "bar", "group_by": "Item", "bucket": "day" }),
            json!({ "period": { "column": "Item", "span": "week" } }),
            json!({ "filter": [{ "column": "Nope", "op": "eq", "value": 1 }] }),
            json!({ "show": "rows", "columns": ["Nope"] }),
        ] {
            assert!(check(&spec(extra.clone()), &t).is_err(), "{extra}");
        }
    }
}
