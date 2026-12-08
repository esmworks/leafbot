//! How much of the Claude subscription's usage limits is used, kept in memory and sent to the apps as `plan`.
//!
//! The server has one Claude login, so one plan. Every Claude turn tells its windows as it goes; before any turn has
//! (a server just started, or long quiet) the CLI is asked, at most once every few minutes, when an app connects and
//! after a turn ends. Nothing is stored: after a restart the first app to connect has it asked again.

use crate::{App, EngineChoice};
use protocol::ServerMsg;
use protocol::plan::{PlanUsage, PlanWindow};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long the CLI's answer stands before it is asked again. A running chat keeps the five-hour and weekly windows
/// newer on its own in between.
const ASK_EVERY: Duration = Duration::from_secs(5 * 60);
/// How long a login that cannot say (an API key has no plan) is left before it is asked again.
const ASK_QUIET: Duration = Duration::from_secs(60 * 60);

#[derive(Default)]
pub struct Plan {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    usage: Option<PlanUsage>,
    /// When the CLI may be asked again, so a quiet server does not ask on every turn.
    next_ask: Option<Instant>,
    asking: bool,
}

impl Plan {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The plan as last heard; none before anything was.
    pub fn usage(&self) -> Option<PlanUsage> {
        self.lock().usage.clone()
    }

    /// Takes the windows a turn or the CLI told and sends the plan to the apps. Nothing changes for none.
    pub fn take(&self, app: &App, windows: Vec<engine::plan::PlanWindow>) {
        if windows.is_empty() {
            return;
        }
        let windows = windows
            .into_iter()
            .map(|w| PlanWindow { kind: w.kind, label: w.label, used: w.used, resets_at: w.resets_at })
            .collect();
        let usage = {
            let mut inner = self.lock();
            let mut usage = inner.usage.take().unwrap_or_default();
            let before = usage.windows.clone();
            usage.take(windows, crate::now_ms());
            let changed = usage.windows != before;
            // A turn tells only the five-hour and weekly windows; `next_ask` is left as it is, so a model's own window
            // is still asked for while chats run.
            inner.usage = Some(usage.clone());
            // A turn tells the same windows many times; the apps hear only a change.
            changed.then_some(usage)
        };
        if let Some(plan) = usage {
            app.hub.announce(ServerMsg::Plan { plan });
        }
    }

    /// Asks the CLI for the plan on a task of its own, unless it was heard or asked for lately, is being asked, or
    /// the server runs no Claude.
    pub fn refresh(&self, app: &App) {
        let EngineChoice::Claude(config) = &app.config.engine else { return };
        {
            let mut inner = self.lock();
            if inner.asking || inner.next_ask.is_some_and(|at| Instant::now() < at) {
                return;
            }
            inner.asking = true;
            // Asked, whatever comes of it: a CLI that fails is not asked again at once.
            inner.next_ask = Some(Instant::now() + ASK_EVERY);
        }
        let Some(app) = app.runners.app() else {
            self.lock().asking = false;
            return;
        };
        let config = config.clone();
        tokio::spawn(async move {
            let scratch = app.config.data_dir.join("private").join(format!("plan-{}", uuid::Uuid::new_v4()));
            let read = engine::claude::Claude::plan_usage(config, &scratch).await;
            let _ = tokio::fs::remove_dir_all(&scratch).await;
            app.plan.lock().asking = false;
            match read {
                Ok(windows) if windows.is_empty() => app.plan.lock().next_ask = Some(Instant::now() + ASK_QUIET),
                Ok(windows) => app.plan.take(&app, windows),
                Err(e) => tracing::debug!("cannot ask Claude for the plan's usage: {e:#}"),
            }
        });
    }
}
