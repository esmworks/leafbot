//! What a step's window writes for the three things steps gained: a command step's command and time, an agent step's
//! own model, and the question a step's condition puts to a model. They are kept apart from the rest of the step's
//! draft, which lives with the window.

use protocol::{RoutineStep, StepKind};
use rune::{El, TextEdit, row};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::{input, labelled};
use crate::routine::StepDraft;
use crate::text::t;
use crate::Host;

/// The longest a command, a condition's question and a model's name are, and the most seconds a command may take,
/// as the server takes them.
const COMMAND_MAX: usize = 4000;
const ASK_MAX: usize = 500;
const MODEL_MAX: usize = 200;
const TIMEOUT_MAX: u32 = 600;
const TIMEOUT_DEFAULT: u32 = 60;

/// The fields as they are being written.
#[derive(Default)]
pub struct Extra {
    command: TextEdit,
    timeout: TextEdit,
    ask: TextEdit,
    model: TextEdit,
}

fn draft(s: &mut Host) -> &mut StepDraft {
    &mut s.routine_page.editing.get_or_insert_with(Default::default).draft
}

impl Extra {
    pub fn of(step: &RoutineStep) -> Extra {
        Extra {
            command: TextEdit::new(&step.command),
            timeout: TextEdit::new(&step.timeout_seconds.unwrap_or(TIMEOUT_DEFAULT).to_string()),
            ask: TextEdit::new(step.when.as_ref().map_or("", |w| w.ask.as_str())),
            model: TextEdit::new(step.model.as_deref().unwrap_or("")),
        }
    }

    /// The question the condition asks a model; empty when it asks none.
    pub fn ask(&self) -> String {
        self.ask.text.trim().to_owned()
    }

    /// Writes into `step` what a command step or an agent step on the routine's own bot takes from these fields, or
    /// says why it cannot.
    pub fn write(&self, step: &mut RoutineStep) -> Result<(), String> {
        match step.kind {
            StepKind::Command => {
                step.command = self.command.text.trim().to_owned();
                if step.command.is_empty() || step.command.chars().count() > COMMAND_MAX {
                    return Err(t!("routine_steps_command_needs", max = COMMAND_MAX).into());
                }
                let seconds = self.timeout.text.trim().parse::<u32>().ok().filter(|n| (1..=TIMEOUT_MAX).contains(n));
                step.timeout_seconds = Some(seconds.ok_or_else(|| t!("routine_steps_timeout_range", max = TIMEOUT_MAX))?);
            }
            StepKind::Agent if step.bot.is_none() => {
                let model = self.model.text.trim();
                if model.chars().count() > MODEL_MAX || model.contains(char::is_whitespace) {
                    return Err(t!("routine_steps_model_bad", max = MODEL_MAX).into());
                }
                step.model = Some(model.to_owned()).filter(|m| !m.is_empty());
            }
            _ => {}
        }
        if self.ask.text.trim().chars().count() > ASK_MAX {
            return Err(t!("routine_steps_ask_long", max = ASK_MAX).into());
        }
        Ok(())
    }
}

/// A command step's command and the seconds it may take.
pub fn command_fields(p: &Pal, d: &Extra) -> El {
    rune::col()
        .key("step-command-fields")
        .w_full()
        .gap(12.0)
        .child(
            labelled(p, "step-command", t!("routine_steps_command_label"), Some(&t!("routine_steps_command_hint", example = "{{ad}}")))
                .child(input(p, "step-command", t!("routine_steps_command_label"), t!("routine_steps_command_example"), &d.command, true, |s| &mut draft(s).extra.command)),
        )
        .child(
            labelled(p, "step-timeout", t!("routine_steps_timeout"), Some(&t!("routine_steps_timeout_range", max = TIMEOUT_MAX)))
                .w(240.0)
                .child(input(p, "step-timeout", t!("routine_steps_timeout"), "60", &d.timeout, false, |s| &mut draft(s).extra.timeout)),
        )
}

/// The model an agent step on the routine's own bot runs on.
pub fn model_field(p: &Pal, d: &Extra) -> El {
    labelled(p, "step-model", t!("routine_steps_model"), Some(t!("routine_steps_model_hint")))
        .child(input(p, "step-model", t!("routine_steps_model"), t!("routine_steps_model_example"), &d.model, false, |s| &mut draft(s).extra.model))
}

/// The question a condition puts to a model, beside the word it looks for.
pub fn ask_field(p: &Pal, d: &Extra) -> El {
    labelled(p, "step-ask", t!("routine_steps_ask"), Some(t!("routine_steps_ask_hint")))
        .child(input(p, "step-ask", t!("routine_steps_ask"), t!("routine_steps_ask_example"), &d.ask, true, |s| &mut draft(s).extra.ask))
}

/// The button that adds a command step at `at`, on its own row under the others.
pub fn add_row(p: &Pal, at: usize, full: bool) -> El {
    row()
        .key("step-add-row-3")
        .w_full()
        .gap(8.0)
        .child(button(p, "step-add-command", t!("routine_steps_command"), Variant::Neutral, None, !full).on_press(move |s: &mut Host| s.add_step(at, StepKind::Command)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_its_time_and_a_model_are_written_as_the_server_takes_them() {
        let step = |kind| RoutineStep { id: "s1".into(), kind, ..Default::default() };
        let mut e = Extra::of(&step(StepKind::Command));
        let mut out = step(StepKind::Command);
        assert!(e.write(&mut out).is_err(), "no command yet");
        e.command = TextEdit::new("  wc -c ");
        e.write(&mut out).unwrap();
        assert_eq!((out.command.as_str(), out.timeout_seconds), ("wc -c", Some(60)));
        for bad in ["0", "601", "soon"] {
            e.timeout = TextEdit::new(bad);
            assert!(e.write(&mut out).is_err(), "{bad}");
        }

        // A model comes from the routine's own bot's step only, with no spaces; empty is none.
        let mut agent = step(StepKind::Agent);
        let mut e = Extra::of(&agent);
        e.model = TextEdit::new(" haiku ");
        e.write(&mut agent).unwrap();
        assert_eq!(agent.model.as_deref(), Some("haiku"));
        e.model = TextEdit::new("two words");
        assert!(e.write(&mut agent).is_err());
        e.model = TextEdit::new("");
        e.write(&mut agent).unwrap();
        assert_eq!(agent.model, None);
        let mut other = RoutineStep { bot: Some("b-other".into()), ..step(StepKind::Agent) };
        e.model = TextEdit::new("haiku");
        e.write(&mut other).unwrap();
        assert_eq!(other.model, None, "another bot runs on its own model");
    }
}
