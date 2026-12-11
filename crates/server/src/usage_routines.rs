//! What each routine's runs cost, for the usage report, and the report's turns as CSV. Each turn's usage keeps the
//! routine run it belonged to (`turn_usage.routine`, `run`), written when the turn ends, so the count holds however
//! many of the routine's runs its history has kept.

use crate::App;
use protocol::RoutineUsage;
use sqlx::Row;

/// The routines whose turns used a model since `since`, the costliest first: of `only`'s, or everyone's.
pub async fn by_routine(app: &App, only: Option<&str>, bot: Option<&str>, since: i64) -> anyhow::Result<Vec<RoutineUsage>> {
    let rows = sqlx::query(
        "SELECT u.routine, r.name, r.bot, COUNT(DISTINCT u.run), COALESCE(SUM(u.cost_usd), 0),
                COUNT(DISTINCT CASE WHEN u.cost_usd IS NULL THEN u.turn END)
         FROM turn_usage u JOIN routines r ON r.id = u.routine
         WHERE u.routine IS NOT NULL AND u.at >= ?1 AND (?2 IS NULL OR u.person = ?2) AND (?3 IS NULL OR u.bot = ?3)
         GROUP BY u.routine
         ORDER BY 5 DESC, 4 DESC, r.name",
    )
    .bind(since)
    .bind(only)
    .bind(bot)
    .fetch_all(&app.hub.read)
    .await?;
    Ok(rows
        .iter()
        .map(|r| RoutineUsage {
            routine: r.get(0),
            name: r.get(1),
            bot: r.get(2),
            runs: u32::try_from(r.get::<i64, _>(3)).unwrap_or(0),
            cost_usd: r.get(4),
            unpriced: u32::try_from(r.get::<i64, _>(5)).unwrap_or(0),
        })
        .collect())
}

/// A CSV line's day, bot, routine and model.
type Line = (String, String, String, String);
/// Its tokens in, out, cache read and cache write, its cost, and whether a cost was unknown.
type Sums = ([i64; 4], f64, bool);

/// The turns since `since` as CSV, a line for each day, bot, routine and model: what they took and cost. A turn of
/// no routine leaves its cell empty, and a cost no one knew is empty, not nought. Names a spreadsheet would run as
/// a formula are kept as text.
pub async fn csv(app: &App, only: Option<&str>, bot: Option<&str>, since: i64, tz: &jiff::tz::TimeZone) -> anyhow::Result<String> {
    use crate::table_routes::{quoted, safe};
    let rows = sqlx::query(
        "SELECT u.at, b.name, r.name, u.model, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens, u.cost_usd
         FROM turn_usage u JOIN bots b ON b.id = u.bot LEFT JOIN routines r ON r.id = u.routine
         WHERE u.at >= ?1 AND (?2 IS NULL OR u.person = ?2) AND (?3 IS NULL OR u.bot = ?3)
         ORDER BY u.at",
    )
    .bind(since)
    .bind(only)
    .bind(bot)
    .fetch_all(&app.hub.read)
    .await?;
    let mut lines: std::collections::BTreeMap<Line, Sums> = Default::default();
    for r in &rows {
        let day = jiff::Timestamp::from_millisecond(r.get(0)).map(|t| t.to_zoned_datetime(tz.clone()).date().to_string()).unwrap_or_default();
        let key = (day, r.get::<String, _>(1), r.get::<Option<String>, _>(2).unwrap_or_default(), r.get::<String, _>(3));
        let line = lines.entry(key).or_insert(([0; 4], 0.0, false));
        for (i, column) in [4, 5, 6, 7].into_iter().enumerate() {
            if let Some(n) = line.0.get_mut(i) {
                *n += r.get::<i64, _>(column);
            }
        }
        match r.get::<Option<f64>, _>(8) {
            Some(cost) => line.1 += cost,
            None => line.2 = true,
        }
    }
    let mut out = String::from("\u{feff}date,bot,routine,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd\r\n");
    for ((day, bot, routine, model), (tokens, cost, unknown)) in lines {
        let cost = if unknown && cost == 0.0 { String::new() } else { format!("{cost:.4}") };
        let cells = [day, bot, routine, model].map(|c| quoted(&safe(&c)));
        out.push_str(&format!("{},{},{},{},{},{},{},{},{cost}\r\n", cells[0], cells[1], cells[2], cells[3], tokens[0], tokens[1], tokens[2], tokens[3]));
    }
    Ok(out)
}
