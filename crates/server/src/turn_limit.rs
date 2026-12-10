//! A bot's limit on what one turn spends. An engine that tells what a turn has spent as it goes (Claude, Codex, an
//! agent that names its cost) has the
//! turn checked each time; one that passes its bot's limit is stopped, and ends failed with why, so the person can
//! carry it on or leave it. An engine that tells only at the end cannot be stopped midway; its turns are counted
//! against the daily and monthly limits as before.

use crate::App;
use crate::hub::ChatRow;
use engine::{Driver, End, Event, Usage};
use i18n::{Key, Text};
use sqlx::Row;

/// The bot's limit on one turn, if it has one.
pub async fn of_bot(app: &App, bot: &str) -> anyhow::Result<Option<f64>> {
    let row = sqlx::query("SELECT turn_limit_usd FROM bots WHERE id = ?").bind(bot).fetch_optional(&app.hub.read).await?;
    Ok(row.and_then(|r| r.get::<Option<f64>, _>(0)))
}

/// What `usage` costs, each model at its own reported cost or else the price list's; a model with neither counts
/// nothing, so a turn is never stopped on a guess.
pub fn cost(app: &App, engine: &str, usage: &Usage) -> f64 {
    usage.models.iter().filter_map(|m| m.cost_usd.or_else(|| app.prices.cost(engine, m))).sum()
}

/// Keeps one chat's running turn to its bot's limit.
#[derive(Default)]
pub struct Watch {
    /// Why the turn was stopped, once it was stopped at its limit.
    cut: Option<String>,
    /// The last turn that ended did so at its limit.
    last_cut: bool,
}

impl Watch {
    /// Whether the turn that ended last was stopped at its limit, which is no failure of an account or a model.
    pub fn was_cut(&self) -> bool {
        self.last_cut
    }

    /// `event` as the turn goes on with it: what the turn has spent is checked (and not passed on), stopping the
    /// turn past its limit, and the end of a turn stopped so says why.
    pub async fn pass(&mut self, app: &App, row: &ChatRow, driver: &mut Driver, event: Event) -> Option<Event> {
        match event {
            Event::Spent(usage) => {
                if self.cut.is_none()
                    && let Some(why) = over(app, row, &usage).await
                {
                    tracing::info!(chat = row.id, "a turn reached its bot's limit");
                    crate::cards::skip_approvals(app, &row.id).await;
                    if let Err(e) = driver.stop().await {
                        tracing::warn!(chat = row.id, "cannot stop a turn at its limit: {e:#}");
                    }
                    self.cut = Some(why);
                }
                None
            }
            Event::Ended(end) => {
                if let Some(turn) = app.hub.running_turn(&row.id).await {
                    crate::reviewer::forget(&turn);
                }
                let cut = self.cut.take();
                self.last_cut = cut.is_some();
                Some(Event::Ended(match cut {
                    Some(why) => End::Failed(why),
                    None => end,
                }))
            }
            other => Some(other),
        }
    }
}

/// Why the turn must stop, written once in English like the other reasons a turn fails; none while it is within
/// its limit.
async fn over(app: &App, row: &ChatRow, usage: &Usage) -> Option<String> {
    let limit = match of_bot(app, &row.bot.id).await {
        Ok(limit) => limit?,
        Err(e) => {
            tracing::error!(chat = row.id, "cannot read the turn limit: {e:#}");
            return None;
        }
    };
    // The reviewer's looks at the turn's steps count too.
    let reviewed = match app.hub.running_turn(&row.id).await {
        Some(turn) => crate::reviewer::spent_on(&turn),
        None => 0.0,
    };
    let spent = cost(app, &row.engine, usage) + reviewed;
    (spent >= limit).then(|| {
        let values = [("bot", row.bot.name.trim().to_owned()), ("spent", crate::usage::dollars(spent)), ("limit", crate::usage::dollars(limit))];
        Text::with(Key::LimitBotTurn, values).render(i18n::Locale::En)
    })
}
