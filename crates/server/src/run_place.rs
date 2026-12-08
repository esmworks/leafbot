//! Which chat a routine's run writes in. By default it is the bot's main chat with the person, so a run's report
//! reaches them where they talk with the bot rather than in a chat apart they would have to find. A routine can keep
//! its runs in its own chat instead.
//!
//! A routine with a model of its own (or a step with one), or one that only looks, always runs in its own chat: the
//! bot's agent in a chat is started on that chat's model and held to looking for that chat, so in the main chat the
//! model and the hold would not apply, and a step's model would restart the agent in the chat the person talks in. So does a run when the main chat is one a chat app (Telegram, Slack, Discord, Teams) writes
//! into: the app is sent each bot message there as it is saved, a quiet run's answer before it is taken back.

use crate::App;
use protocol::{Routine, RoutineSettings, RoutineStep, RunPlace};

/// Whether the routine's runs must write in its own chat whatever it asks for.
pub fn needs_own_chat(settings: &RoutineSettings, steps: &[RoutineStep]) -> bool {
    settings.report_only
        || settings.model.as_deref().is_some_and(|m| !m.trim().is_empty())
        || steps.iter().any(|s| s.bot.is_none() && s.model.as_deref().is_some_and(|m| !m.trim().is_empty()))
}

/// Whether the routine's runs write in its own chat.
pub fn runs_in_own_chat(settings: &RoutineSettings, steps: &[RoutineStep]) -> bool {
    settings.run_in == RunPlace::Own || needs_own_chat(settings, steps)
}

/// The chat a run of `routine` that `owner` starts now writes in: the owner's main chat with its bot, or the
/// routine's own when it keeps its runs apart, must, the owner has no chat of their own with the bot or a chat app
/// writes into it.
pub async fn chat_for_run(app: &App, owner: &str, routine: &Routine) -> anyhow::Result<String> {
    if runs_in_own_chat(&routine.settings, &routine.steps) {
        return Ok(routine.chat.clone());
    }
    let Some(main) = app.hub.main_chat(owner, &routine.bot).await? else { return Ok(routine.chat.clone()) };
    if crate::telegram::linked(app, &main).await || crate::chatapp_out::linked(app, &main).await.is_some() {
        return Ok(routine.chat.clone());
    }
    Ok(main)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_routine_runs_in_the_main_chat_unless_it_asks_for_its_own_or_needs_it() {
        let main = RoutineSettings::default();
        assert!(!runs_in_own_chat(&main, &[]));
        assert!(runs_in_own_chat(&RoutineSettings { run_in: RunPlace::Own, ..Default::default() }, &[]));
        assert!(runs_in_own_chat(&RoutineSettings { report_only: true, ..Default::default() }, &[]));
        assert!(runs_in_own_chat(&RoutineSettings { model: Some("claude-sonnet-5-5".into()), ..Default::default() }, &[]));
        assert!(!runs_in_own_chat(&RoutineSettings { model: Some("  ".into()), ..Default::default() }, &[]));
        // A step's model restarts the agent, so it needs a chat the person does not talk in; another bot's step does not.
        let step = |bot: Option<&str>, model: &str| RoutineStep { bot: bot.map(Into::into), model: Some(model.into()), ..Default::default() };
        assert!(runs_in_own_chat(&main, &[step(None, "haiku")]));
        assert!(!runs_in_own_chat(&main, &[step(None, " "), step(Some("other"), "haiku")]));
    }
}
