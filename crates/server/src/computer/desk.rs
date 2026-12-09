//! What the owner sees of a bot's computer, and who has its mouse and keyboard. A person takes control from the
//! computer's screen in the app; while they have it, the bot's steps on the computer wait for it to be handed back,
//! so taking over pauses the bot rather than ending its work. Control goes with the screen it was taken from: when that
//! screen closes (the window closed, the app quit, the connection dropped), control is handed back by itself.

use super::Computers;
use crate::App;
use protocol::{ComputerPhase, ComputerState, ServerMsg};
use std::time::{Duration, Instant};

/// The longest a bot's step waits for the person in control to hand the computer back: within the engines' own limit
/// on one tool call (`engine::MCP_TOOL_TIMEOUT`), so the step ends with words of ours and not with the engine's.
pub const CONTROL_WAIT: Duration = Duration::from_secs(10 * 60);

/// One bot's computer, as this server knows it.
#[derive(Default)]
pub(super) struct Desk {
    pub status: ComputerPhase,
    /// Whether its image has the desktop; known once it was started.
    pub desktop: Option<bool>,
    pub controller: Option<String>,
    /// Bot steps running on it now.
    pub busy: u32,
    /// Bot steps waiting for the person in control.
    pub waiting: u32,
    pub error: Option<String>,
    pub last_used: Option<Instant>,
    /// Commands left running in the background, each keeping it awake until about its time.
    pub awake_until: std::collections::HashMap<String, Instant>,
}

impl Computers {
    pub(super) fn with_desk<R>(&self, bot: &str, f: impl FnOnce(&mut Desk) -> R) -> R {
        f(self.desks.lock().unwrap_or_else(std::sync::PoisonError::into_inner).entry(bot.to_owned()).or_default())
    }

    /// The bot's computer as the app shows it.
    pub fn state(&self, bot: &str) -> ComputerState {
        let preparing = self.image.building();
        self.with_desk(bot, |d| ComputerState {
            bot: bot.to_owned(),
            status: d.status,
            // Before its first start the image's own label is not known; the server's image has the desktop.
            desktop: d.desktop.unwrap_or(true),
            controller: d.controller.clone(),
            busy: d.busy > 0,
            waiting: d.waiting > 0,
            preparing: preparing && d.status == ComputerPhase::Starting,
            error: (d.status == ComputerPhase::Off).then(|| d.error.clone()).flatten(),
        })
    }

    /// The computers this server has seen since it started, for an app that just connected.
    pub fn states(&self) -> Vec<ComputerState> {
        let bots: Vec<String> = self.desks.lock().unwrap_or_else(std::sync::PoisonError::into_inner).keys().cloned().collect();
        bots.iter().map(|b| self.state(b)).collect()
    }

    /// Tells the owner's apps, and the steps waiting for control, that the computer changed.
    pub(super) fn changed(&self, app: &App, bot: &str) {
        self.changed.send_modify(|n| *n = n.wrapping_add(1));
        app.hub.announce(ServerMsg::Computer { state: self.state(bot) });
    }

    pub(super) fn set_status(&self, app: &App, bot: &str, status: ComputerPhase, error: Option<String>) {
        self.with_desk(bot, |d| {
            d.status = status;
            d.error = error;
            if status != ComputerPhase::Running {
                // A stopped computer has no one at its controls and no background commands left running.
                d.controller = None;
                d.awake_until.clear();
            }
            d.last_used = Some(Instant::now());
        });
        self.changed(app, bot);
    }

    pub(crate) fn is_running(&self, bot: &str) -> bool {
        self.with_desk(bot, |d| d.status == ComputerPhase::Running)
    }

    pub(super) fn touch(&self, bot: &str) {
        self.with_desk(bot, |d| d.last_used = Some(Instant::now()));
    }

    /// A viewer opened the computer's screen.
    pub fn screen_opened(&self, bot: &str, viewer: &str) {
        self.screens.lock().unwrap_or_else(std::sync::PoisonError::into_inner).entry(bot.to_owned()).or_default().push(viewer.to_owned());
    }

    /// A viewer's screen closed: the control it took is handed back.
    pub fn screen_closed(&self, app: &App, bot: &str, viewer: &str) {
        let still_open = {
            let mut screens = self.screens.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let open = screens.entry(bot.to_owned()).or_default();
            if let Some(i) = open.iter().position(|v| v == viewer) {
                open.remove(i);
            }
            open.iter().any(|v| v == viewer)
        };
        if !still_open && self.with_desk(bot, |d| d.controller.as_deref() == Some(viewer)) {
            self.with_desk(bot, |d| {
                d.controller = None;
                d.last_used = Some(Instant::now());
            });
            self.changed(app, bot);
        }
    }

    /// The bots whose computer a person has the mouse and keyboard of now.
    pub fn controlled(&self) -> Vec<String> {
        self.desks.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().filter(|(_, d)| d.controller.is_some()).map(|(bot, _)| bot.clone()).collect()
    }

    /// Told each time a computer's state changes (who has its controls among it).
    pub fn changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changed.subscribe()
    }

    /// Whether this viewer has the mouse and keyboard now.
    pub fn controlled_by(&self, bot: &str, viewer: &str) -> bool {
        self.with_desk(bot, |d| d.controller.as_deref() == Some(viewer))
    }

    /// The viewer takes the mouse and keyboard, or gives them back. Taking them needs the computer on and the viewer's
    /// screen open, since closing that screen is what hands them back.
    pub fn set_control(&self, app: &App, bot: &str, viewer: &str, on: bool) -> Result<(), i18n::Key> {
        if on {
            if !self.is_running(bot) {
                return Err(i18n::Key::ComputerAsleep);
            }
            let open = self.screens.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(bot).is_some_and(|v| v.iter().any(|v| v == viewer));
            if !open {
                return Err(i18n::Key::ComputerOpenScreen);
            }
            self.with_desk(bot, |d| d.controller = Some(viewer.to_owned()));
        } else if !self.with_desk(bot, |d| {
            let mine = d.controller.as_deref() == Some(viewer);
            if mine {
                d.controller = None;
            }
            mine
        }) {
            return Ok(());
        }
        self.touch(bot);
        self.changed(app, bot);
        Ok(())
    }

    /// Waits while a person has control of the computer, so taking it over pauses the bot rather than ending its
    /// work. Says whether it waited. Fails when the person keeps it longer than `CONTROL_WAIT`.
    pub async fn wait_hand_back(&self, app: &App, bot: &str) -> anyhow::Result<bool> {
        if self.with_desk(bot, |d| d.controller.is_none()) {
            return Ok(false);
        }
        let _waiting = Counted::new(app, bot, |d| &mut d.waiting);
        let mut seen = self.changed.subscribe();
        let handed = tokio::time::timeout(CONTROL_WAIT, async {
            while self.with_desk(bot, |d| d.controller.is_some()) {
                if seen.changed().await.is_err() {
                    break;
                }
            }
        })
        .await;
        if handed.is_err() {
            anyhow::bail!(
                "The person has the mouse and keyboard of your computer and kept them for {} minutes. Tell them you \
                 wait for them to hand it back (the button under the computer's screen), and go on afterwards.",
                CONTROL_WAIT.as_secs() / 60
            );
        }
        Ok(true)
    }

    /// Marks a step of the bot's as running on the computer until the returned guard is dropped: the owner sees the
    /// bot at work, and the computer is not put to sleep under it.
    pub fn hold<'a>(&self, app: &'a App, bot: &str) -> Counted<'a> {
        Counted::new(app, bot, |d| &mut d.busy)
    }

    /// Keeps the computer awake for the background command `job`, for at most `span`; with zero (the command ended), that
    /// command no longer does, while others still running do.
    pub fn keep_awake(&self, bot: &str, job: &str, span: Duration) {
        self.with_desk(bot, |d| {
            let now = Instant::now();
            d.awake_until.retain(|_, t| *t > now);
            if span.is_zero() {
                d.awake_until.remove(job);
            } else {
                d.awake_until.insert(job.to_owned(), now + span);
            }
            d.last_used = Some(now);
        });
    }

    /// Whether the computer may be put to sleep: on, and left alone by the bot and by any person for `idle`. A screen
    /// left open does not keep it awake; a person in control does, and the quiet time counts from when they hand it
    /// back.
    pub(super) fn sleepy(&self, bot: &str, idle: Duration) -> bool {
        self.with_desk(bot, |d| d.left_alone(idle) && d.awake_until.values().all(|t| Instant::now() >= *t))
    }

    /// The background commands that alone keep an otherwise idle computer awake.
    pub(super) fn jobs_holding(&self, bot: &str, idle: Duration) -> Vec<String> {
        let now = Instant::now();
        self.with_desk(bot, |d| {
            if !d.left_alone(idle) {
                return vec![];
            }
            d.awake_until.iter().filter(|(_, t)| now < **t).map(|(job, _)| job.clone()).collect()
        })
    }

    /// The background command ended: it no longer keeps the computer awake. Unlike `keep_awake`, the quiet time keeps
    /// counting, since nobody used the computer to learn this.
    pub(super) fn job_ended(&self, bot: &str, job: &str) {
        self.with_desk(bot, |d| d.awake_until.remove(job));
    }

    /// A computer this server did not start, found running: the server was stopped without stopping it (killed, or
    /// crashed). It is taken on as running, and is put to sleep like any other once left alone for long enough.
    pub(super) fn found_running(&self, app: &App, bot: &str, desktop: bool) {
        self.with_desk(bot, |d| d.desktop = Some(desktop));
        self.set_status(app, bot, ComputerPhase::Running, None);
    }

    /// Whether this server has not known the computer to run since it started.
    pub(super) fn never_seen(&self, bot: &str) -> bool {
        self.with_desk(bot, |d| d.status == ComputerPhase::Off && d.last_used.is_none())
    }
}

impl Desk {
    /// On, and left alone by the bot and by any person for `idle`; background commands aside.
    fn left_alone(&self, idle: Duration) -> bool {
        self.status == ComputerPhase::Running
            && self.busy == 0
            && self.waiting == 0
            && self.controller.is_none()
            && self.last_used.is_some_and(|t| t.elapsed() >= idle)
    }
}

/// A count on a bot's computer (steps running, steps waiting) held up while this lives. Dropped when the step ends, or
/// when the engine gives the call up and its future is dropped, so a count is never left behind.
pub struct Counted<'a> {
    app: &'a App,
    bot: String,
    field: fn(&mut Desk) -> &mut u32,
}

impl<'a> Counted<'a> {
    fn new(app: &'a App, bot: &str, field: fn(&mut Desk) -> &mut u32) -> Self {
        app.computers.with_desk(bot, |d| {
            *field(d) += 1;
            d.last_used = Some(Instant::now());
        });
        app.computers.changed(app, bot);
        Counted { app, bot: bot.to_owned(), field }
    }
}

impl Drop for Counted<'_> {
    fn drop(&mut self) {
        let field = self.field;
        self.app.computers.with_desk(&self.bot, |d| {
            let n = field(d);
            *n = n.saturating_sub(1);
            d.last_used = Some(Instant::now());
        });
        self.app.computers.changed(self.app, &self.bot);
    }
}
