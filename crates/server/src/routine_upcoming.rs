//! When the person's routines will run in the days ahead (`GET /api/routines/upcoming`), worked out from each
//! switched-on routine's schedule as the scheduler would, so a week can be read as a calendar before it comes.

use axum::Json;
use axum::extract::{Query, State};
use protocol::{Person, UpcomingRun, UpcomingRuns};
use serde::Deserialize;

use crate::App;
use crate::api::{AppState, Failure};

/// The farthest ahead it looks, in days, and how many times of one routine, and of all, it lists: a routine every
/// five minutes would otherwise fill the list.
pub const DAYS_MAX: u32 = 31;
const EACH_MAX: usize = 24;
const ALL_MAX: usize = 400;

pub async fn upcoming(app: &App, owner: &str, days: u32) -> anyhow::Result<UpcomingRuns> {
    let until = crate::now_ms() + i64::from(days.clamp(1, DAYS_MAX)) * 86_400_000;
    let mut out = UpcomingRuns::default();
    for r in crate::routines::list(app, owner).await? {
        let (Some(first), true) = (r.next_run_at, r.enabled) else { continue };
        let Ok(tz) = crate::schedule::time_zone(&r.timezone) else { continue };
        let mut at = first;
        let mut times = 0;
        while at <= until {
            if times == EACH_MAX {
                out.more.push(r.id.clone());
                break;
            }
            out.runs.push(UpcomingRun { routine: r.id.clone(), name: r.name.clone(), bot: r.bot.clone(), at });
            times += 1;
            match crate::routines::next_within(&r.schedule, &tz, at, Some(at), r.settings.ends_on.as_deref()) {
                Some(next) if next > at => at = next,
                _ => break,
            }
        }
    }
    out.runs.sort_by_key(|r| r.at);
    out.runs.truncate(ALL_MAX);
    Ok(out)
}

#[derive(Deserialize)]
pub struct Ahead {
    days: Option<u32>,
}

pub async fn get_upcoming(
    State(app): State<AppState>,
    axum::Extension(me): axum::Extension<Person>,
    Query(q): Query<Ahead>,
) -> Result<Json<UpcomingRuns>, Failure> {
    Ok(Json(upcoming(&app, &me.id, q.days.unwrap_or(14)).await?))
}
