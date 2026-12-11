//! The first steps a new person is shown in an empty chat: the language, an AI account for the bots to work with,
//! the model the open bot works with, the ready-made bots, and the first message. Shown only on a computer the app has not run on before (see
//! `Prefs::guide`), closed with one press or by sending a message, and never in the way of the chat: each step only
//! opens the place where it is done.

use crate::Host;
use crate::discover::Part;
use crate::panels::Tab;
use crate::text::t;
use crate::today::Tool;
use rune::tok::type_;
use rune::{El, TextStyle, col, el, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

impl Host {
    /// Closes the first steps for good on this computer.
    pub(crate) fn close_first_steps(&mut self) {
        if self.prefs.guide {
            self.prefs.guide = false;
            self.save_prefs();
        }
    }

    fn open_settings_on(&mut self, tab: Tab) {
        self.open_settings();
        self.settings.tab = tab;
    }
}

/// One step: its number (or a tick once done), what it is, a line on it, and the button that opens where it is done.
fn step(p: &Pal, n: usize, title: &str, words: String, done: bool, action: Option<El>) -> El {
    let mark = if done { "✓".to_owned() } else { n.to_string() };
    row()
        .key(format!("first-step-{n}"))
        .w_full()
        .gap(12.0)
        .py(8.0)
        .center_y()
        .child(
            el().key("first-step-mark")
                .w(28.0)
                .h(28.0)
                .radius(14.0)
                .center()
                .fill(if done { p.accent } else { p.bg_base })
                .child(text(mark).font(TextStyle::new(13.0, 600.0)).color(if done { p.bg_base } else { p.muted })),
        )
        .child(
            col()
                .key("first-step-words")
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text(title.to_owned()).font(TextStyle::new(14.0, 600.0)).color(p.text))
                .child(text(words).font(TextStyle::new(13.0, 400.0)).color(p.muted).wrap()),
        )
        .children(action)
}

/// The first steps, while this computer still shows them.
pub(crate) fn card(s: &Host, p: &Pal) -> Option<El> {
    if !s.prefs.guide {
        return None;
    }
    let language = crate::text::current().label();
    let more_bots = s.store.bots().len() > 1;
    let bot = s.open_bot_id().and_then(|id| s.store.bots().iter().find(|b| b.id == id)).cloned();
    // With no bot open there is no model step, and the steps after it move up.
    let after = if bot.is_some() { 4 } else { 3 };
    let steps = [
        Some(step(
            p,
            1,
            t!("first_steps_language"),
            t!("first_steps_language_words", language = language),
            s.prefs.language.is_some(),
            Some(button(p, "first-steps-language", t!("first_steps_change"), Variant::Neutral, None, true).on_press(|s: &mut Host| s.open_settings_on(Tab::General))),
        )),
        Some(step(
            p,
            2,
            t!("first_steps_ai"),
            t!("first_steps_ai_words").to_owned(),
            false,
            Some(button(p, "first-steps-ai", t!("first_steps_ai_open"), Variant::Neutral, None, true).on_press(|s: &mut Host| s.open_settings_on(Tab::Providers))),
        )),
        bot.map(|bot| {
            let chosen = bot.model.as_deref().is_some_and(|m| !m.is_empty());
            let words = t!("first_steps_model_words", bot = bot.name, model = crate::models::label(s, &bot));
            step(
                p,
                3,
                t!("first_steps_model"),
                words,
                chosen,
                Some(button(p, "first-steps-model", t!("first_steps_model_open"), Variant::Neutral, None, true).on_press(move |s: &mut Host| s.open_model_menu(&bot))),
            )
        }),
        Some(step(
            p,
            after,
            t!("first_steps_bots"),
            t!("first_steps_bots_words").to_owned(),
            more_bots,
            Some(button(p, "first-steps-bots", t!("first_steps_bots_open"), Variant::Neutral, None, true).on_press(|s: &mut Host| {
                s.open_tool(Tool::Discover);
                s.open_discover(Part::Bots);
            })),
        )),
        Some(step(p, after + 1, t!("first_steps_write"), t!("first_steps_write_words").to_owned(), false, None)),
    ];
    Some(
        col()
            .key("first-steps")
            .w_full()
            .max_w(520.0)
            .mt(16.0)
            .px(16.0)
            .py(12.0)
            .radius(16.0)
            .fill(crate::shell::soft(p))
            .child(
                row()
                    .key("first-steps-head")
                    .w_full()
                    .center_y()
                    .child(text(t!("first_steps_title")).font(type_::LABEL).color(p.muted).grow(1.0))
                    .child(button(p, "first-steps-close", t!("first_steps_close"), Variant::GhostMuted, None, true).on_press(|s: &mut Host| s.close_first_steps())),
            )
            .children(steps.into_iter().flatten()),
    )
}
