//! How much of each Claude account's usage limits is used, and of the bots' Antigravity login's, kept in memory and
//! sent to the apps as `plan`.
//!
//! Every account the Claude bots run on (the server's own sign-in, `default`, and those added beside it) has its own
//! plan. Every Claude turn tells its account's five-hour and weekly windows as it goes; the CLI is asked, as that
//! account, at most once every few minutes: when an app connects (the sign-in) and after a turn on the account ends.
//! Only the CLI tells a model's own weekly window. An Antigravity turn tells nothing of its limits, so its CLI is
//! asked the same way, under [`ANTIGRAVITY_PLAN`]. Nothing is stored: after a restart it is asked again.

use crate::{App, EngineChoice};
use protocol::plan::{ANTIGRAVITY_PLAN, PlanUsage, PlanWindow};
use protocol::{DEFAULT_ACCOUNT, ServerMsg};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long the CLI's answer stands before it is asked again. A running chat keeps the five-hour and weekly windows
/// newer on its own in between.
const ASK_EVERY: Duration = Duration::from_secs(5 * 60);
/// How long an account that cannot say (an API key has no plan) is left before it is asked again.
const ASK_QUIET: Duration = Duration::from_secs(60 * 60);

#[derive(Default)]
pub struct Plan {
    accounts: Mutex<HashMap<String, Account>>,
}

#[derive(Default)]
struct Account {
    usage: Option<PlanUsage>,
    /// When the CLI may be asked again, so a quiet server does not ask on every turn.
    next_ask: Option<Instant>,
    asking: bool,
}

impl Plan {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Account>> {
        self.accounts.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Every account's plan as last heard.
    pub fn all(&self) -> Vec<(String, PlanUsage)> {
        self.lock().iter().filter_map(|(id, a)| a.usage.clone().map(|u| (id.clone(), u))).collect()
    }

    /// Takes the windows a turn on `account` or the CLI told and sends that account's plan to the apps when it changed.
    pub fn take(&self, app: &App, account: &str, windows: Vec<engine::plan::PlanWindow>) {
        if windows.is_empty() {
            return;
        }
        let windows = windows
            .into_iter()
            .map(|w| PlanWindow { kind: w.kind, label: w.label, used: w.used, resets_at: w.resets_at })
            .collect();
        let changed = {
            let mut accounts = self.lock();
            let entry = accounts.entry(account.to_owned()).or_default();
            let mut usage = entry.usage.take().unwrap_or_default();
            let before = usage.windows.clone();
            usage.take(windows, crate::now_ms());
            let changed = usage.windows != before;
            entry.usage = Some(usage.clone());
            // A turn tells the same windows many times; the apps hear only a change.
            changed.then_some(usage)
        };
        if let Some(plan) = changed {
            app.hub.announce(ServerMsg::Plan { account: account.to_owned(), plan });
        }
    }

    /// Asks the CLI for `account`'s plan on a task of its own, unless it was asked for lately, is being asked, or the
    /// server runs no Claude. An added account is asked with its own credential; one that cannot be read is not asked.
    pub fn refresh(&self, app: &App, account: &str) {
        let EngineChoice::Claude(config) = &app.config.engine else { return };
        if !self.claim(account) {
            return;
        }
        let Some(app) = app.runners.app() else {
            self.done(account, false);
            return;
        };
        let (config, account) = (config.clone(), account.to_owned());
        tokio::spawn(async move {
            let credential = if account == DEFAULT_ACCOUNT {
                None
            } else {
                match crate::ai_accounts::credential(&app, &account).await {
                    Some((_, c)) => Some(c),
                    None => {
                        app.plan.done(&account, true);
                        return;
                    }
                }
            };
            let scratch = app.config.data_dir.join("private").join(format!("plan-{}", uuid::Uuid::new_v4()));
            let read = engine::claude::Claude::plan_usage(config, credential, &scratch).await;
            let _ = tokio::fs::remove_dir_all(&scratch).await;
            match read {
                Ok(windows) if windows.is_empty() => {
                    tracing::debug!(account, "the account tells no plan; asking again later");
                    app.plan.done(&account, true);
                }
                Ok(windows) => {
                    app.plan.done(&account, false);
                    app.plan.take(&app, &account, windows);
                }
                Err(e) => {
                    app.plan.done(&account, false);
                    tracing::debug!(account, "cannot ask Claude for the plan's usage: {e:#}");
                }
            }
        });
    }

    /// Asks the Antigravity CLI for the bots' login's plan on a task of its own, unless it was asked for lately, is
    /// being asked, or Antigravity is not installed or not signed in on the server.
    pub fn refresh_antigravity(&self, app: &App) {
        let Some(bin) = engine::agents::spec("antigravity").and_then(|spec| app.config.agents.find(spec)) else { return };
        let Some(home) = engine::platform::home() else { return };
        if !engine::sign_in::antigravity_login(&home).is_file() || !self.claim(ANTIGRAVITY_PLAN) {
            return;
        }
        let Some(app) = app.runners.app() else {
            self.done(ANTIGRAVITY_PLAN, false);
            return;
        };
        tokio::spawn(async move {
            let scratch = app.config.data_dir.join("private").join(format!("plan-{}", uuid::Uuid::new_v4()));
            let read = engine::antigravity_plan::usage(&bin, &home, &scratch).await;
            let _ = tokio::fs::remove_dir_all(&scratch).await;
            match read {
                Ok(windows) if windows.is_empty() => {
                    tracing::debug!("Antigravity tells no plan; asking again later");
                    app.plan.done(ANTIGRAVITY_PLAN, true);
                }
                Ok(windows) => {
                    app.plan.done(ANTIGRAVITY_PLAN, false);
                    app.plan.take(&app, ANTIGRAVITY_PLAN, windows);
                }
                Err(e) => {
                    app.plan.done(ANTIGRAVITY_PLAN, false);
                    tracing::debug!("cannot ask Antigravity for the plan's usage: {e:#}");
                }
            }
        });
    }

    /// Marks `account` as being asked, unless it was asked for lately or is being asked; then `false`.
    fn claim(&self, account: &str) -> bool {
        let mut accounts = self.lock();
        let entry = accounts.entry(account.to_owned()).or_default();
        if entry.asking || entry.next_ask.is_some_and(|at| Instant::now() < at) {
            return false;
        }
        entry.asking = true;
        // Asked, whatever comes of it: a CLI that fails is not asked again at once.
        entry.next_ask = Some(Instant::now() + ASK_EVERY);
        true
    }

    /// The question for `account` is over; `quiet` when it cannot say, so it is left for longer.
    fn done(&self, account: &str, quiet: bool) {
        let mut accounts = self.lock();
        let entry = accounts.entry(account.to_owned()).or_default();
        entry.asking = false;
        if quiet {
            entry.next_ask = Some(Instant::now() + ASK_QUIET);
        }
    }
}
