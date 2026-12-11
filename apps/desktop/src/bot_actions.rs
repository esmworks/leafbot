//! What the bot did, on its page: each step that changed something, and what let it through or held it, the newest
//! first, fifty at a time, and the whole list as CSV in Downloads. Only the bot's owner is given it.

use protocol::{BotAction, BotActions};
use rune::tok::type_;
use rune::{El, col, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::section_title;
use crate::panels::{self, BotPanel, Loaded};
use crate::text::t;
use crate::{Host, shell};

/// What let a step through or held it, in words.
fn how_words(a: &BotAction) -> String {
    let rule = a.rule.clone().unwrap_or_default();
    let who = a.by_name.clone().unwrap_or_default();
    match a.how.as_str() {
        "free" => t!("bot_actions_free").into(),
        "rule" => t!("bot_actions_rule", rule = rule),
        "answer" if !who.is_empty() => t!("bot_actions_answer", name = who),
        "answer" => t!("bot_actions_answer_someone").into(),
        "refused" if !who.is_empty() => t!("bot_actions_refused", name = who),
        "refused" => t!("bot_actions_refused_nobody").into(),
        "blocked" => t!("bot_actions_blocked", rule = rule),
        _ => String::new(),
    }
}

/// The bot's section, once its list was read.
pub(crate) fn section(p: &Pal, f: &BotPanel) -> Option<El> {
    let page = f.actions.as_ref()?;
    let mut c = col()
        .key("bot-actions")
        .w_full()
        .gap(8.0)
        .child(section_title(p, "t-bot-actions", t!("bot_actions_title")))
        .child(text(t!("bot_actions_hint")).font(type_::LABEL).color(p.muted).wrap());
    if page.actions.is_empty() {
        return Some(c.child(panels::faint(p, t!("bot_actions_none"))));
    }
    for a in &page.actions {
        let held = matches!(a.how.as_str(), "refused" | "blocked");
        let what = a.what.clone().unwrap_or_else(|| a.tool.clone());
        let hint = format!("{} · {}", how_words(a), crate::routine::when_words(a.at));
        c = c.child(
            col()
                .key(format!("bot-action-{}", a.id))
                .w_full()
                .gap(2.0)
                .px(12.0)
                .py(8.0)
                .radius(12.0)
                .border(1.0, p.border_muted)
                .child(text(what).color(if held { p.muted } else { p.text }).truncate())
                .child(text(hint).font(type_::LABEL).color(p.muted).truncate()),
        );
    }
    let bot = f.bot.clone();
    let mut buttons = row().key("bot-actions-buttons").w_full().gap(8.0);
    if let Some(last) = page.actions.last().filter(|_| page.more) {
        let (bot, before) = (bot.clone(), last.id);
        buttons = buttons.child(
            crate::routine_settings::small_button(p, "bot-actions-older", t!("bot_actions_older"), &shell::HISTORY, true)
                .on_press(move |s: &mut Host| s.load_bot_actions(bot.clone(), Some(before))),
        );
    }
    buttons = buttons.child(button(p, "bot-actions-csv", t!("bot_actions_csv"), Variant::Ghost, None, true).on_press(move |s: &mut Host| s.export_bot_actions(&bot)));
    Some(c.child(buttons))
}

impl Host {
    /// Read quietly: a bot that is someone else's has none to show.
    pub(crate) fn load_bot_actions(&self, bot: String, before: Option<i64>) {
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.bot_actions(&bot, before).await {
                Ok(page) => Loaded::BotActions(bot, page, before.is_some()),
                Err(_) => Loaded::Done,
            })
        });
    }

    /// A page read: the first replaces the list, an older one goes under it.
    pub(crate) fn bot_actions_loaded(&mut self, bot: String, page: BotActions, older: bool) {
        if self.bot_panel.bot != bot {
            return;
        }
        match (&mut self.bot_panel.actions, older) {
            (Some(list), true) => {
                list.actions.extend(page.actions);
                list.more = page.more;
            }
            _ => self.bot_panel.actions = Some(page),
        }
    }

    /// Saves the whole list as CSV in Downloads and shows it in the Finder.
    fn export_bot_actions(&self, bot: &str) {
        let name = self.store.bots().iter().find(|b| b.id == bot).map_or_else(|| bot.to_owned(), |b| b.name.clone());
        let file = format!("{}.csv", t!("bot_actions_file", name = name.replace(['/', ':', '\\'], "-")));
        let (api, bot) = (self.api.clone(), bot.to_owned());
        self.act(async move {
            let csv = api.bot_actions_csv(&bot).await?;
            let at = crate::cards::file_place("", &file, true).ok_or_else(|| anyhow::anyhow!(t!("slash_no_downloads")))?;
            std::fs::write(&at, csv)?;
            crate::system_open::reveal(&at)?;
            Ok(Loaded::Done)
        });
    }
}
