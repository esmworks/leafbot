//! Pages of tiles: a dashboard as earlier versions kept it (a number, bars or a short list of rows, each read from one
//! of a bot's tables), made into an app. The tiles go into the page as what they read and how, never as numbers: the
//! page reads the tables whenever it opens and works the numbers out itself, so they are always the tables' of the
//! moment. It loads nothing from the network and writes no words of its own, only the bot's titles, column names and
//! values, so it draws the same offline and in any language.
//!
//! Apps took the place of dashboards because a page can show all a dashboard showed and more. What was kept as a
//! dashboard comes over once, when the server starts (`convert_kept`), and a dashboard in a backup of the earlier Leaf
//! Bot app comes in the same way.

use crate::tables::{self, FilterSpec, Table};
use crate::App;
use protocol::ColumnKind;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;

/// Rows a list shows at most.
pub const ROWS_MAX: usize = 20;
const NAME_MAX: usize = 80;

/// What a tile shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Show {
    /// One number, with a goal when it has one.
    Number,
    /// Bars, one for each group.
    Bar,
    /// A short list of rows.
    Rows,
    #[serde(other)]
    Unknown,
}

/// How a tile's number is made of the rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Aggregate {
    Count,
    Sum,
    Avg,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Bucket {
    Day,
    Week,
    Month,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Span {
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
    pub span: Span,
}

/// A tile as it was written, and as the page reads it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Spec {
    pub title: String,
    /// The name of the table it reads.
    pub table: String,
    pub show: Show,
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

/// Checks a tile against its table: every column it names is there and of a kind that fits.
pub fn check(spec: &Spec, table: &Table) -> Result<(), String> {
    if spec.title.trim().is_empty() || spec.title.chars().count() > NAME_MAX {
        return Err(format!("A tile's title is 1 to {NAME_MAX} characters."));
    }
    if matches!(spec.show, Show::Unknown) || matches!(spec.aggregate, Aggregate::Unknown) {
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
    let value_column = || -> Result<(), String> {
        match (&spec.aggregate, &spec.column) {
            (Aggregate::Count, _) => Ok(()),
            (_, None) => Err("sum and avg need a column to work on.".into()),
            (_, Some(name)) => {
                let c = tables::column(table, name)?;
                if c.kind == ColumnKind::Number { Ok(()) } else { Err(format!("sum and avg need a number column; {} is not one.", c.name)) }
            }
        }
    };
    match spec.show {
        Show::Number => value_column()?,
        Show::Bar => {
            value_column()?;
            let name = spec.group_by.as_deref().ok_or("A bar tile needs group_by, the column to group by.")?;
            let c = tables::column(table, name)?;
            if spec.bucket.is_some() && c.kind != ColumnKind::Date {
                return Err(format!("bucket groups a date column by day, week or month; {} is not a date.", c.name));
            }
        }
        Show::Rows => {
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
        Show::Unknown => {}
    }
    Ok(())
}

const PAGE: &str = include_str!("tiles.html");
/// Where the tiles go in the page, as JSON inside a `<script type="application/json">`.
const PLACE: &str = "/*TILES*/";

/// The page for a dashboard of this name with these tiles.
pub fn page(name: &str, specs: &[Spec]) -> String {
    // `<` written as an escape, so a title or a value cannot close the script it sits in.
    let data = json!({ "name": name, "tiles": specs }).to_string().replace('<', "\\u003c");
    PAGE.replacen(PLACE, &data, 1)
}

/// Where a dashboard's page is kept among its bot's apps: no file of the bot's has a name like it, so it never takes
/// the place of a page the bot shows.
pub fn path_of(id: &str) -> String {
    format!(".dashboards/{id}.html")
}

/// A dashboard to make into an app: its tiles, and its bot's, whose tables they read.
#[derive(Debug)]
pub struct Board {
    /// Kept as the app's id, so the same dashboard never comes over twice.
    pub id: String,
    pub bot: String,
    pub name: String,
    pub tiles: Vec<Spec>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A dashboard made into an app of its person's, kept among their apps under the dashboard's id; one with that id
/// already is left as it is. Says whether it was added.
pub async fn keep(w: &mut sqlx::SqliteConnection, owner: &str, board: &Board) -> anyhow::Result<bool> {
    let done = sqlx::query(
        "INSERT OR IGNORE INTO apps (id, owner, bot, path, name, page, icon, token, saved_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
    )
    .bind(&board.id)
    .bind(owner)
    .bind(&board.bot)
    .bind(path_of(&board.id))
    .bind(&board.name)
    .bind(page(&board.name, &board.tiles))
    .bind(super::new_token())
    .bind(board.updated_at)
    .bind(board.created_at)
    .bind(board.updated_at)
    .execute(&mut *w)
    .await?;
    Ok(done.rows_affected() > 0)
}

/// Makes every dashboard still kept into an app, and lets the dashboard go, each in one step, so none comes over
/// twice: an app the person deletes later does not come back. A dashboard without tiles just goes; one whose tiles do
/// not read stays. Says how many came over.
pub async fn convert_kept(app: &App) -> anyhow::Result<usize> {
    let mut w = app.hub.writer().await;
    let kept = sqlx::query("SELECT id, owner, bot, name, tiles, created_at, updated_at FROM dashboards").fetch_all(&mut *w).await?;
    let mut came = 0;
    for r in &kept {
        let owner: String = r.get(1);
        let id: String = r.get(0);
        // Tiles this version cannot read stay as they are, rather than going with nothing in their place.
        let tiles = match serde_json::from_str(&r.get::<String, _>(4)) {
            Ok(t) => t,
            Err(e) => {
                tracing::error!("dashboard {id} stays a dashboard: its tiles do not read: {e}");
                continue;
            }
        };
        let board = Board { id, bot: r.get(2), name: r.get(3), tiles, created_at: r.get(5), updated_at: r.get(6) };
        let mut tx = sqlx::Connection::begin(&mut *w).await?;
        if !board.tiles.is_empty() && keep(&mut tx, &owner, &board).await? {
            came += 1;
        }
        sqlx::query("DELETE FROM dashboards WHERE id = ?").bind(&board.id).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    Ok(came)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_cannot_close_the_script_it_sits_in() {
        let spec = Spec {
            title: "</script><b>".into(),
            table: "T".into(),
            show: Show::Number,
            aggregate: Aggregate::Count,
            column: None,
            filter: vec![],
            period: None,
            goal: None,
            group_by: None,
            bucket: None,
            columns: vec![],
            limit: None,
            order_by: None,
            descending: false,
        };
        let page = page("<x>", &[spec]);
        assert!(!page.contains("</script><b>") && !page.contains("<x>"), "{page}");
        let lt = "\\u003c";
        assert!(page.contains(&format!("{lt}/script>{lt}b>")), "written as an escape");
        assert!(!page.contains(PLACE));
    }

    #[test]
    fn spans_read_as_written_before() {
        let p: Period = serde_json::from_value(json!({ "column": "Tarih", "span": "last30_days" })).unwrap();
        assert_eq!(p.span, Span::Last30Days);
    }
}
