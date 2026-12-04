//! Routines: a prompt a bot runs on a schedule, each in a chat of its own. The scheduler wakes when a routine is
//! due (or changed), starts the run as a turn of that chat and records how it ended.
//!
//! A slot is run once (`UNIQUE(routine, slot)`). A slot that comes while the previous run still goes is skipped,
//! not queued. After the server was off, a slot missed by less than [`LATE_GRACE`] still runs; older ones are
//! recorded as skipped and the schedule goes on from now.

use crate::App;
use i18n::{Key, Text};
use crate::hub::write_event;
use crate::notes::Error;
use crate::schedule;
use crate::{new_id, now_ms};
use protocol::{EditRoutine, NewRoutine, Routine, RoutineRun, RunStatus, Schedule, ServerMsg};
use sqlx::Row;
use std::sync::Arc;
use std::time::Duration;

/// How late a run may start after its time, when the server was off or busy.
pub const LATE_GRACE: i64 = 15 * 60_000;
const NAME_MAX: usize = 100;
const PROMPT_MAX: usize = 20_000;
/// Runs kept in a routine's history.
const RUNS_KEPT: i64 = 200;

const COLUMNS: &str = "id, bot, chat, name, prompt, schedule, timezone, enabled, next_run_at, last_run_at, owner";
/// Routines of people removed from the server wait; their runs come again if the person does.
const RUNNABLE: &str = "owner NOT IN (SELECT id FROM people WHERE removed_at IS NOT NULL)";

fn from_row(r: &sqlx::sqlite::SqliteRow) -> anyhow::Result<(String, Routine)> {
    let routine = Routine {
        id: r.get(0),
        bot: r.get(1),
        chat: r.get(2),
        name: r.get(3),
        prompt: r.get(4),
        // A schedule this version cannot read stays listed, and never runs.
        schedule: serde_json::from_str(r.get::<&str, _>(5)).unwrap_or(Schedule::Unknown),
        timezone: r.get(6),
        enabled: r.get::<i64, _>(7) != 0,
        next_run_at: r.get(8),
        last_run_at: r.get(9),
    };
    Ok((r.get(10), routine))
}

/// A person's routines, oldest first.
pub async fn list(app: &App, owner: &str) -> anyhow::Result<Vec<Routine>> {
    let rows = sqlx::query(&format!("SELECT {COLUMNS} FROM routines WHERE owner = ? ORDER BY created_at"))
        .bind(owner)
        .fetch_all(&app.hub.read)
        .await?;
    rows.iter().map(|r| from_row(r).map(|(_, routine)| routine)).collect()
}

/// A routine and its owner.
pub async fn get(app: &App, id: &str) -> anyhow::Result<Option<(String, Routine)>> {
    let row = sqlx::query(&format!("SELECT {COLUMNS} FROM routines WHERE id = ?")).bind(id).fetch_optional(&app.hub.read).await?;
    row.as_ref().map(from_row).transpose()
}

fn checked_name(name: &str) -> Result<String, Error> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > NAME_MAX {
        return Err(Error::Refused(Text::with(Key::RoutineNameLength, [("max", NAME_MAX.to_string())])));
    }
    Ok(name.into())
}

fn checked_prompt(prompt: &str) -> Result<String, Error> {
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.chars().count() > PROMPT_MAX {
        return Err(Error::Refused(Text::with(Key::RoutinePromptLength, [("max", PROMPT_MAX.to_string())])));
    }
    Ok(prompt.into())
}

/// The next run of a schedule after now, or why it cannot be saved.
fn plan(s: &Schedule, timezone: &str, last: Option<i64>) -> Result<Option<i64>, Error> {
    schedule::check(s).map_err(Error::Refused)?;
    let tz = schedule::time_zone(timezone).map_err(Error::Refused)?;
    Ok(schedule::next_run(s, &tz, now_ms(), last))
}

/// Saves a routine for one of the owner's bots, with a chat of its own for its runs.
pub async fn create(app: &App, owner: &str, bot: &protocol::Bot, new: &NewRoutine) -> Result<Routine, Error> {
    // A routine runs unattended in its owner's name, so only on the person's own bot.
    if bot.owner.as_deref() != Some(owner) {
        return Err(Error::Refused(Key::RoutineOwnerOnly.into()));
    }
    let name = checked_name(&new.name)?;
    let prompt = checked_prompt(&new.prompt)?;
    let enabled = new.enabled.unwrap_or(true);
    let next = plan(&new.schedule, &new.timezone, None)?;
    let id = new_id();
    let chat = protocol::Chat { id: new_id(), title: name.clone(), bot: bot.id.clone(), routine: Some(id.clone()), ..Default::default() };
    let chat = app.hub.add_chat(owner, chat).await?;
    let routine = Routine {
        id,
        bot: bot.id.clone(),
        chat: chat.id,
        name,
        prompt,
        schedule: new.schedule.clone(),
        timezone: new.timezone.clone(),
        enabled,
        next_run_at: if enabled { next } else { None },
        last_run_at: None,
    };
    let now = now_ms();
    let mut conn = app.hub.writer().await;
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    sqlx::query(
        "INSERT INTO routines (id, owner, bot, chat, name, prompt, schedule, timezone, enabled, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&routine.id)
    .bind(owner)
    .bind(&routine.bot)
    .bind(&routine.chat)
    .bind(&routine.name)
    .bind(&routine.prompt)
    .bind(serde_json::to_string(&routine.schedule).map_err(anyhow::Error::from)?)
    .bind(&routine.timezone)
    .bind(enabled)
    .bind(routine.next_run_at)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let event = write_event(&mut tx, None, Some(owner), |rev| ServerMsg::Routine { rev, routine: Box::new(routine.clone()) }).await?;
    tx.commit().await?;
    drop(conn);
    app.hub.publish(event);
    app.routines_changed.notify_one();
    Ok(routine)
}

/// Changes what is given; a new schedule, time zone or turning it on plans the next run again.
pub async fn edit(app: &App, owner: &str, mut routine: Routine, change: &EditRoutine) -> Result<Routine, Error> {
    if let Some(name) = &change.name {
        routine.name = checked_name(name)?;
    }
    if let Some(prompt) = &change.prompt {
        routine.prompt = checked_prompt(prompt)?;
    }
    let replan = change.schedule.is_some() || change.timezone.is_some() || change.enabled == Some(true) && !routine.enabled;
    if let Some(s) = &change.schedule {
        routine.schedule = s.clone();
    }
    if let Some(tz) = &change.timezone {
        routine.timezone = tz.clone();
    }
    if let Some(enabled) = change.enabled {
        routine.enabled = enabled;
    }
    if !routine.enabled {
        routine.next_run_at = None;
    } else if replan || routine.next_run_at.is_none() {
        routine.next_run_at = plan(&routine.schedule, &routine.timezone, routine.last_run_at)?;
    }
    let mut conn = app.hub.writer().await;
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    sqlx::query(
        "UPDATE routines SET name = ?, prompt = ?, schedule = ?, timezone = ?, enabled = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&routine.name)
    .bind(&routine.prompt)
    .bind(serde_json::to_string(&routine.schedule).map_err(anyhow::Error::from)?)
    .bind(&routine.timezone)
    .bind(routine.enabled)
    .bind(routine.next_run_at)
    .bind(now_ms())
    .bind(&routine.id)
    .execute(&mut *tx)
    .await?;
    let event = write_event(&mut tx, None, Some(owner), |rev| ServerMsg::Routine { rev, routine: Box::new(routine.clone()) }).await?;
    tx.commit().await?;
    drop(conn);
    app.hub.publish(event);
    app.routines_changed.notify_one();
    Ok(routine)
}

/// Removes a routine and its history; its chat stays with what the runs wrote.
pub async fn delete(app: &App, owner: &str, id: &str) -> anyhow::Result<()> {
    let mut conn = app.hub.writer().await;
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    sqlx::query("DELETE FROM routines WHERE id = ?").bind(id).execute(&mut *tx).await?;
    let event = write_event(&mut tx, None, Some(owner), |rev| ServerMsg::RoutineDeleted { rev, id: id.into() }).await?;
    tx.commit().await?;
    drop(conn);
    app.hub.publish(event);
    Ok(())
}

/// The latest runs, newest first.
pub async fn runs(app: &App, routine: &str, limit: i64) -> anyhow::Result<Vec<RoutineRun>> {
    let rows = sqlx::query(
        "SELECT id, routine, slot, started_at, ended_at, status, reason, message FROM routine_runs
         WHERE routine = ? ORDER BY started_at DESC, rowid DESC LIMIT ?",
    )
    .bind(routine)
    .bind(limit)
    .fetch_all(&app.hub.read)
    .await?;
    Ok(rows.iter().map(run_of).collect())
}

/// The columns `id, routine, slot, started_at, ended_at, status, reason, message` of `routine_runs`, as a run.
pub(crate) fn run_of(r: &sqlx::sqlite::SqliteRow) -> RoutineRun {
    RoutineRun {
        id: r.get(0),
        routine: r.get(1),
        slot: r.get(2),
        started_at: r.get(3),
        ended_at: r.get(4),
        status: status_of(r.get(5)),
        reason: r.get(6),
        message: r.get(7),
    }
}

fn status_of(s: &str) -> RunStatus {
    match s {
        "running" => RunStatus::Running,
        "done" => RunStatus::Done,
        "stopped" => RunStatus::Stopped,
        "skipped" => RunStatus::Skipped,
        _ => RunStatus::Failed,
    }
}

fn status_name(s: RunStatus) -> &'static str {
    match s {
        RunStatus::Running => "running",
        RunStatus::Done => "done",
        RunStatus::Failed => "failed",
        RunStatus::Stopped => "stopped",
        RunStatus::Skipped => "skipped",
        RunStatus::Unknown => "failed",
    }
}

/// Starts a run now, outside the schedule. Refused while the previous run still goes.
pub async fn run_now(app: &App, owner: &str, routine: &Routine) -> Result<RoutineRun, Error> {
    if matches!(app.hub.bot(&routine.bot).await?, Some((_, b)) if b.paused == Some(true)) {
        return Err(Error::Refused(Key::BotPaused.into()));
    }
    match start(app, owner, routine, None).await? {
        Started::Run(run) => Ok(run),
        Started::Busy => Err(Error::Refused(Key::RunStillGoing.into())),
        Started::Taken => Err(Error::Refused(Key::RunStarted.into())),
    }
}

enum Started {
    Run(RoutineRun),
    Busy,
    /// The slot ran already.
    Taken,
}

/// Records a run and hands its prompt to the routine's chat.
async fn start(app: &App, owner: &str, routine: &Routine, slot: Option<i64>) -> anyhow::Result<Started> {
    let Some(chat) = app.hub.chat(&routine.chat).await? else { anyhow::bail!("the routine's chat is gone") };
    let person = app.hub.person(owner).await?.ok_or_else(|| anyhow::anyhow!("the routine's owner is gone"))?;
    let run = RoutineRun {
        id: new_id(),
        routine: routine.id.clone(),
        slot,
        started_at: now_ms(),
        ended_at: None,
        status: RunStatus::Running,
        reason: None,
        message: None,
    };
    // One statement on the writer, so a run started by hand and one at its time cannot both start.
    let mut conn = app.hub.writer().await;
    let inserted = sqlx::query(
        "INSERT INTO routine_runs (id, routine, slot, started_at, status)
         SELECT ?, ?, ?, ?, 'running' WHERE NOT EXISTS (SELECT 1 FROM routine_runs WHERE routine = ? AND status = 'running')
         ON CONFLICT (routine, slot) DO NOTHING",
    )
    .bind(&run.id)
    .bind(&run.routine)
    .bind(slot)
    .bind(run.started_at)
    .bind(&run.routine)
    .execute(&mut *conn)
    .await?;
    if inserted.rows_affected() == 0 {
        let busy: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM routine_runs WHERE routine = ? AND status = 'running')")
            .bind(&routine.id)
            .fetch_one(&mut *conn)
            .await?;
        return Ok(if busy { Started::Busy } else { Started::Taken });
    }
    drop(conn);
    if let Err(e) = hand_over(app, routine, &run, &chat, &person).await {
        // Otherwise the routine would count as busy until the server restarts.
        finished(app, &run.id, None).await;
        return Err(e);
    }
    Ok(Started::Run(run))
}

/// Saves the run's prompt in the routine's chat and queues the turn.
async fn hand_over(
    app: &App,
    routine: &Routine,
    run: &RoutineRun,
    chat: &crate::hub::ChatRow,
    person: &protocol::Person,
) -> anyhow::Result<()> {
    // The prompt shows in the chat as the person's, as if they had sent it then.
    app.hub.add_person_message(&chat.id, person, &run.id, &routine.prompt).await?;
    let tz = schedule::time_zone(&routine.timezone).ok();
    let when = tz.map(|tz| local_time(now_ms(), &tz)).unwrap_or_default();
    let prompt = format!(
        "This is a run of your routine \"{}\", which runs {} ({}). It is now {when}. Nobody is waiting in this chat; \
         do the work and write the result.\n\n{}",
        routine.name,
        schedule::describe(&routine.schedule),
        routine.timezone,
        routine.prompt
    );
    app.runners.send(chat, crate::runner::Command::Routine { prompt, run: run.id.clone() }).await;
    Ok(())
}

fn local_time(ms: i64, tz: &jiff::tz::TimeZone) -> String {
    jiff::Timestamp::from_millisecond(ms)
        .map(|t| t.to_zoned_datetime(tz.clone()).datetime().strftime("%Y-%m-%d %H:%M, %A").to_string())
        .unwrap_or_default()
}

/// Records how a run's turn ended. Called by the chat's runner.
pub async fn finished(app: &App, run: &str, message: Option<&protocol::ChatMessage>) {
    let (status, reason) = match message {
        Some(m) => match m.status {
            protocol::MessageStatus::Done => (RunStatus::Done, None),
            protocol::MessageStatus::Stopped => (RunStatus::Stopped, None),
            _ => (RunStatus::Failed, m.error.clone()),
        },
        None => (RunStatus::Failed, Some("The run's turn could not be saved.".to_owned())),
    };
    let result = sqlx::query("UPDATE routine_runs SET status = ?, reason = ?, message = ?, ended_at = ? WHERE id = ?")
        .bind(status_name(status))
        .bind(reason)
        .bind(message.map(|m| m.id.clone()))
        .bind(now_ms())
        .bind(run)
        .execute(&mut *app.hub.writer().await)
        .await;
    if let Err(e) = result {
        tracing::error!(run, "cannot record the end of a routine run: {e:#}");
    }
}

/// Runs a server left running when it stopped: they will not end now.
pub async fn close_leftover_runs(hub: &crate::hub::Hub) -> anyhow::Result<u64> {
    let done = sqlx::query(
        "UPDATE routine_runs SET status = 'failed', reason = 'The server stopped during the run.', ended_at = ? WHERE status = 'running'",
    )
    .bind(now_ms())
    .execute(&mut *hub.writer().await)
    .await?;
    Ok(done.rows_affected())
}

async fn record_skip(app: &App, routine: &str, slot: i64, reason: &str) -> anyhow::Result<()> {
    let now = now_ms();
    sqlx::query(
        "INSERT INTO routine_runs (id, routine, slot, started_at, ended_at, status, reason) VALUES (?, ?, ?, ?, ?, 'skipped', ?)
         ON CONFLICT (routine, slot) DO NOTHING",
    )
    .bind(new_id())
    .bind(routine)
    .bind(slot)
    .bind(now)
    .bind(now)
    .bind(reason)
    .execute(&mut *app.hub.writer().await)
    .await?;
    Ok(())
}

/// Starts what is due at `now` and plans each routine's next run. Gives the earliest next run.
pub async fn tick(app: &App, now: i64) -> anyhow::Result<Option<i64>> {
    let due = sqlx::query(&format!("SELECT {COLUMNS} FROM routines WHERE enabled = 1 AND next_run_at <= ? AND {RUNNABLE} ORDER BY next_run_at"))
        .bind(now)
        .fetch_all(&app.hub.read)
        .await?;
    for row in &due {
        let (owner, mut routine) = from_row(row)?;
        let slot = routine.next_run_at.unwrap_or(now);
        let bot = app.hub.bot(&routine.bot).await?.map(|(_, b)| b);
        let outcome = if bot.as_ref().is_some_and(|b| b.archived == Some(true)) {
            record_skip(app, &routine.id, slot, "The bot is archived.").await.map(|_| false)
        } else if bot.as_ref().is_some_and(|b| b.paused == Some(true)) {
            record_skip(app, &routine.id, slot, "The bot is paused.").await.map(|_| false)
        } else if now - slot > LATE_GRACE {
            record_skip(app, &routine.id, slot, "The server was off at that time.").await.map(|_| false)
        } else {
            match start(app, &owner, &routine, Some(slot)).await {
                Ok(Started::Run(_)) => Ok(true),
                Ok(Started::Busy) => record_skip(app, &routine.id, slot, "The previous run was still going.").await.map(|_| false),
                Ok(Started::Taken) => Ok(false),
                Err(e) => {
                    tracing::error!(routine = routine.id, "a routine run did not start: {e:#}");
                    record_skip(app, &routine.id, slot, &format!("It could not start: {e:#}")).await.map(|_| false)
                }
            }
        };
        let ran = match outcome {
            Ok(ran) => ran,
            Err(e) => {
                tracing::error!(routine = routine.id, "cannot record a routine run: {e:#}");
                false
            }
        };
        // The schedule goes on from the slot, so a run that starts late keeps its beat.
        let tz = schedule::time_zone(&routine.timezone).ok();
        routine.next_run_at = tz.and_then(|tz| schedule::next_run(&routine.schedule, &tz, now.max(slot), Some(slot)));
        if ran {
            routine.last_run_at = Some(slot);
        }
        let mut conn = app.hub.writer().await;
        let mut tx = sqlx::Connection::begin(&mut *conn).await?;
        sqlx::query("UPDATE routines SET next_run_at = ?, last_run_at = ? WHERE id = ?")
            .bind(routine.next_run_at)
            .bind(routine.last_run_at)
            .bind(&routine.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "DELETE FROM routine_runs WHERE routine = ? AND id NOT IN
             (SELECT id FROM routine_runs WHERE routine = ? ORDER BY started_at DESC LIMIT ?)",
        )
        .bind(&routine.id)
        .bind(&routine.id)
        .bind(RUNS_KEPT)
        .execute(&mut *tx)
        .await?;
        let event = write_event(&mut tx, None, Some(&owner), |rev| ServerMsg::Routine { rev, routine: Box::new(routine.clone()) }).await?;
        tx.commit().await?;
        drop(conn);
        app.hub.publish(event);
    }
    let next: Option<i64> = sqlx::query_scalar(&format!("SELECT MIN(next_run_at) FROM routines WHERE enabled = 1 AND {RUNNABLE}")).fetch_one(&app.hub.read).await?;
    Ok(next)
}

/// Runs the schedule until the server stops: wakes at the next run, when a routine changes, and at least once a
/// minute (a clock that jumps is caught up with).
pub fn spawn_scheduler(app: Arc<App>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut stopping = app.stopping.subscribe();
        loop {
            if *stopping.borrow() {
                return;
            }
            let now = now_ms();
            let next = match tick(&app, now).await {
                Ok(next) => next,
                Err(e) => {
                    tracing::error!("routine schedule: {e:#}");
                    None
                }
            };
            let wait = next.map_or(60_000, |n| (n - now_ms()).clamp(0, 60_000));
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(wait as u64)) => {}
                _ = app.routines_changed.notified() => {}
                _ = stopping.changed() => return,
            }
        }
    })
}
