//! How long a computer nobody uses stays on. On the desktop app's own server the computers share the person's own
//! machine, so they sleep after `COMPUTER_SLEEP_DEFAULT` minutes unless a manager chose another time; waking one takes
//! seconds and keeps its files and sign-ins. A server elsewhere keeps the fixed `IDLE`.

use super::IDLE;
use crate::App;
use protocol::{COMPUTER_SLEEP_DEFAULT, COMPUTER_SLEEP_MAX, COMPUTER_SLEEP_MIN};
use std::time::Duration;

const KEY: &str = "computer_sleep_minutes";

/// The minutes chosen, on the desktop app's own server; none elsewhere.
pub async fn minutes(app: &App) -> Option<u32> {
    if !app.config.local {
        return None;
    }
    let saved = crate::usage::setting(app, KEY).await.ok().flatten().and_then(|v| v.parse::<u32>().ok());
    Some(saved.filter(|m| allowed(*m)).unwrap_or(COMPUTER_SLEEP_DEFAULT))
}

/// How long a computer left alone stays on.
pub async fn after(app: &App) -> Duration {
    match minutes(app).await {
        Some(m) => Duration::from_secs(u64::from(m) * 60),
        None => IDLE,
    }
}

pub fn allowed(minutes: u32) -> bool {
    (COMPUTER_SLEEP_MIN..=COMPUTER_SLEEP_MAX).contains(&minutes)
}

pub async fn set(app: &App, minutes: u32) -> anyhow::Result<()> {
    crate::usage::set_setting(app, KEY, Some(minutes.to_string())).await
}
