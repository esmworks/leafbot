//! What each routine's runs cost, for the usage report, and the report's turns as CSV. A run is not tied to its
//! turns by id: a turn belongs to it when it started in the run's chat between the run's start and its end, which
//! holds for a run in a chat of its own and, but for a person writing at that very time, in the bot's chat too.

use crate::App;
use protocol::RoutineUsage;
use sqlx::Row;

/// The routines whose runs started since `since`, the costliest first: of `only`'s routines, or everyone's.
pub async fn by_routine(app: &App, only: Option<&str>, bot: Option<&str>, since: i64) -> anyhow::Result<Vec<RoutineUsage>> {
    let rows = sqlx::query(
        "SELECT r.id, r.name, r.bot, COUNT(DISTINCT rr.id), COALESCE(SUM(u.cost_usd), 0),
                COUNT(DISTINCT CASE WHEN u.turn IS NOT NULL AND u.cost_usd IS NULL THEN u.turn END)
         FROM routine_runs rr
         JOIN routines r ON r.id = rr.routine
         LEFT JOIN turns t ON t.chat = COALESCE(rr.chat, r.chat) AND t.started_at >= rr.started_at AND t.started_at <= COALESCE(rr.ended_at, ?1)
         LEFT JOIN turn_usage u ON u.turn = t.id
         WHERE rr.started_at >= ?2 AND rr.status != 'skipped' AND (?3 IS NULL OR r.owner = ?3) AND (?4 IS NULL OR r.bot = ?4)
         GROUP BY r.id
         ORDER BY 5 DESC, 4 DESC, r.name",
    )
    .bind(crate::now_ms())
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
        "SELECT u.at, b.name,
                (SELECT r.name FROM routine_runs rr JOIN routines r ON r.id = rr.routine
                  WHERE COALESCE(rr.chat, r.chat) = t.chat AND t.started_at >= rr.started_at AND t.started_at <= COALESCE(rr.ended_at, ?1)
                  ORDER BY rr.started_at DESC LIMIT 1),
                u.model, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens, u.cost_usd
         FROM turn_usage u JOIN turns t ON t.id = u.turn JOIN bots b ON b.id = u.bot
         WHERE u.at >= ?2 AND (?3 IS NULL OR u.person = ?3) AND (?4 IS NULL OR u.bot = ?4)
         ORDER BY u.at",
    )
    .bind(crate::now_ms())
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
