//! The lines a chat draws for what happened in it rather than what was said (`protocol::ChatEvent`): a routine's run
//! starting there and how it goes, a routine made or changed, a message between two bots. A line of two bots opens the
//! chat in which they talk, shown as theirs: their faces over it and, in place of the message box, a way back to the
//! chat it was opened from.

use crate::text::t;
use crate::Host;
use protocol::{Author, Chat, ChatEvent, ChatMessage, RoutineChange};
use rune::{El, Icon, TextStyle, icon, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// Marks a transcript line as one of these, then the chat and the message: `mark:<chat>:<message>`.
const MARK: &str = "mark:";
/// Marks the line over a bot's message that names it: `who:<bot>:<name>`, the name for a bot this app no longer has.
const WHO: &str = "who:";

pub static ARROWS: Icon = Icon {
    name: "lb-arrow-left-right",
    view: 24.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></g>"#,
};

fn style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight)
}

/// The transcript's words for `m`'s line, or none when it draws nothing: a step of a run already shown by the line of
/// its start, or an event this app does not know. `shown` holds the runs whose line is drawn already.
pub fn line(chat: &str, m: &ChatMessage, shown: &mut Vec<String>) -> Option<String> {
    match m.event.as_ref()? {
        ChatEvent::RoutineRun { run, .. } => {
            if shown.contains(run) {
                return None;
            }
            shown.push(run.clone());
        }
        ChatEvent::Unknown => return None,
        _ => {}
    }
    Some(format!("{}{MARK}{chat}:{}", session_view::HOST_PART, m.id))
}

/// The transcript's words for the line over a message of `bot` that names it.
pub fn who(bot: &str, name: &str) -> String {
    format!("{}{WHO}{bot}:{name}", session_view::HOST_PART)
}

/// The line over a bot's message that names it: its face and its name, in place of a plain note, so it reads as who
/// speaks rather than as something that happened.
fn who_part(s: &Host, p: &Pal, body: &str) -> Option<El> {
    let (id, name) = body.strip_prefix(session_view::HOST_PART)?.strip_prefix(WHO)?.split_once(':')?;
    let bot = s.store.bots().iter().find(|b| b.id == id);
    let called = bot.map_or(name, |b| b.name.as_str()).to_owned();
    Some(
        row()
            .key(format!("who-{id}"))
            .w_full()
            .pt(8.0)
            .gap(6.0)
            .center_y()
            .children(bot.map(|b| crate::shell::avatar(b, 18.0)))
            .child(text(called).font(style(13.0, 500.0)).color(p.muted).truncate().shrink().min_w(0.0)),
    )
}

/// The chat and the message a line names.
fn named(body: &str) -> Option<(&str, &str)> {
    body.strip_prefix(session_view::HOST_PART)?.strip_prefix(MARK)?.split_once(':')
}

/// Whether the run that `at` started still goes: the chat has a turn running and no bot has answered since.
fn run_going(s: &Host, chat: &str, at: usize) -> bool {
    let messages = s.store.messages(chat);
    s.store.live(chat).is_some() && !messages.get(at + 1..).unwrap_or_default().iter().any(|m| matches!(m.author, Author::Bot { .. }))
}

/// Whether a line before `at` in `chat` says a message went over the exchange `between`.
fn asked_here(s: &Host, chat: &str, at: usize, between: &str) -> bool {
    s.store.messages(chat).get(..at).unwrap_or_default().iter().any(|m| {
        matches!(&m.event, Some(ChatEvent::BotMessage { sent: true, chat: c, .. }) if c == between)
    })
}

/// The words before a line's name, for the line `m` in `chat`.
fn words(s: &Host, chat: &str, at: usize, m: &ChatMessage) -> &'static str {
    match m.event.as_ref() {
        Some(ChatEvent::RoutineRun { .. }) if run_going(s, chat, at) => t!("chat_marks_run_going"),
        Some(ChatEvent::RoutineRun { .. }) => t!("chat_marks_run_done"),
        Some(ChatEvent::Routine { change: RoutineChange::Created, .. }) => t!("chat_marks_routine_created"),
        Some(ChatEvent::Routine { change: RoutineChange::Deleted, .. }) => t!("chat_marks_routine_deleted"),
        Some(ChatEvent::Routine { change: RoutineChange::Stopped, .. }) => t!("chat_marks_routine_stopped"),
        Some(ChatEvent::Routine { .. }) => t!("chat_marks_routine_updated"),
        Some(ChatEvent::BotMessage { sent: true, .. }) => t!("chat_marks_sent_to"),
        // Where this chat sent the message first, what comes back over the same exchange is its answer.
        Some(ChatEvent::BotMessage { chat: between, .. }) if asked_here(s, chat, at, between) => t!("chat_marks_answered_by"),
        _ => t!("chat_marks_came_from"),
    }
}

/// A line of the transcript `line` made, or none for any other.
pub fn part(s: &Host, p: &Pal, body: &str) -> Option<El> {
    if let Some(who) = who_part(s, p, body) {
        return Some(who);
    }
    let (chat, id) = named(body)?;
    let messages = s.store.messages(chat);
    let at = messages.iter().position(|m| m.id == id)?;
    let m = messages.get(at)?;
    let lead = text(words(s, chat, at, m)).font(style(13.0, 400.0)).color(p.muted);
    let name = |words: String| text(words).font(style(13.0, 500.0)).color(p.text).truncate().shrink().min_w(0.0);
    let target = match m.event.as_ref()? {
        ChatEvent::RoutineRun { routine, name: called, .. } | ChatEvent::Routine { routine, name: called, .. } => {
            let gone = matches!(m.event, Some(ChatEvent::Routine { change: RoutineChange::Deleted, .. }));
            let known = s.store.routines().iter().find(|r| &r.id == routine).map(|r| (r.id.clone(), r.bot.clone()));
            let chip = row().key("routine").gap(4.0).center_y().min_w(0.0).child(icon(&crate::shell::CLOCK, 13.0).color(p.muted)).child(name(called.clone()));
            match known.filter(|_| !gone) {
                Some((routine, bot)) => chip.role("button").label(called.clone()).on_press(move |s: &mut Host| s.open_routine(Some(&routine), &bot)),
                None => chip,
            }
        }
        ChatEvent::BotMessage { bot, chat: between, .. } => {
            let other = s.store.bots().iter().find(|b| &b.id == bot);
            let called = other.map_or_else(|| t!("chat_marks_a_bot").to_owned(), |b| b.name.clone());
            let (between, back) = (between.clone(), chat.to_owned());
            row()
                .key("bot")
                .role("button")
                .label(called.clone())
                .gap(5.0)
                .center_y()
                .min_w(0.0)
                .children(other.map(|b| crate::shell::avatar(b, 16.0)))
                .child(name(called))
                .on_press(move |s: &mut Host| s.open_between(&between, &back))
        }
        ChatEvent::Unknown => return None,
    };
    Some(
        row()
            .key(format!("mark-{id}"))
            .w_full()
            .py(6.0)
            .gap(6.0)
            .center()
            .role("note")
            .child(lead)
            .child(target),
    )
}

/// The open chat when it is one in which a bot writes to another, with the bot that writes first.
fn between(s: &Host) -> Option<(&Chat, &protocol::Bot, &protocol::Bot)> {
    let chat = s.chat.as_deref().and_then(|c| s.store.chats().iter().find(|x| x.id == c))?;
    let from = chat.from_bot.as_deref()?;
    let bots = s.store.bots();
    Some((chat, bots.iter().find(|b| b.id == from)?, bots.iter().find(|b| b.id == chat.bot)?))
}

/// The header's chip for a chat between two bots: both faces and names with arrows between them.
pub fn pair_chip(s: &Host, p: &Pal) -> Option<El> {
    let (_, from, to) = between(s)?;
    let side = |key: &'static str, bot: &protocol::Bot| {
        row()
            .key(key)
            .gap(8.0)
            .center_y()
            .min_w(0.0)
            .child(crate::shell::avatar(bot, 24.0))
            .child(text(bot.name.clone()).font(style(15.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0))
    };
    Some(
        row()
            .key("pair-chip")
            .role("heading")
            .label(t!("chat_marks_between", from = from.name, to = to.name))
            .h(40.0)
            .min_w(0.0)
            .shrink()
            .px(12.0)
            .gap(10.0)
            .radius(20.0)
            .center_y()
            .fill(p.layer1)
            .border(1.0, p.border)
            .child(side("pair-from", from))
            .child(icon(&ARROWS, 14.0).color(p.muted))
            .child(side("pair-to", to)),
    )
}

/// In place of the message box under a chat between two bots, which the person reads but does not write in: the way
/// back to the chat it was opened from.
pub fn pair_bar(s: &Host, p: &Pal) -> Option<El> {
    between(s)?;
    Some(
        row()
            .key("pair-bar")
            .w_full()
            .py(16.0)
            .center()
            .child(button(p, "pair-close", t!("chat_marks_close"), Variant::Neutral, None, true).on_press(|s: &mut Host| s.close_between())),
    )
}

impl Host {
    /// Opens the chat in which two bots talk, keeping `back` to return to.
    pub(crate) fn open_between(&mut self, chat: &str, back: &str) {
        self.select(chat);
        self.between_back = Some(back.to_owned());
    }

    /// The bot the side panel shows: the one whose chat a chat between two bots was opened from, as the person is
    /// still with that bot and only looking in on what it said to another; else the chat's own bot.
    pub(crate) fn panel_bot_id(&self) -> Option<&str> {
        let back = self.between_back.as_deref().filter(|_| between(self).is_some());
        back.and_then(|b| self.store.chats().iter().find(|c| c.id == b && c.group.is_none()).map(|c| c.bot.as_str()))
            .or_else(|| self.open_bot_id())
    }

    /// Goes back from a chat between two bots: to the chat it was opened from, else the main chat of the bot that
    /// wrote first.
    pub(crate) fn close_between(&mut self) {
        let from = between(self).map(|(_, from, _)| from.id.clone());
        let back = self
            .between_back
            .take()
            .filter(|c| self.store.chats().iter().any(|x| &x.id == c))
            .or_else(|| from.and_then(|b| crate::chat_menu::main_chat(self.store.chats(), &b).map(|c| c.id.clone())));
        match back {
            Some(chat) => self.select(&chat),
            None => self.chat_chosen = false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::{MessageStatus, Part};

    fn marked(id: &str, event: ChatEvent) -> ChatMessage {
        ChatMessage {
            id: id.into(),
            chat: "c".into(),
            author: Author::System,
            parts: vec![Part::Text { text: "words".into() }],
            created_at: 1,
            turn: None,
            client_nonce: None,
            status: MessageStatus::Done,
            error: None,
            reaction: None,
            reply_to: None,
            event: Some(event),
        }
    }

    #[test]
    fn a_run_draws_one_line_for_all_its_steps_and_an_unknown_event_none() {
        let run = |id: &str, run: &str| marked(id, ChatEvent::RoutineRun { routine: "r".into(), run: run.into(), name: "Kontrol".into() });
        let mut shown = Vec::new();
        let first = line("c", &run("m1", "run-1"), &mut shown).unwrap();
        assert_eq!(named(&first), Some(("c", "m1")));
        assert_eq!(line("c", &run("m2", "run-1"), &mut shown), None, "a later step of the same run");
        assert!(line("c", &run("m3", "run-2"), &mut shown).is_some(), "the next run");
        assert_eq!(line("c", &marked("m4", ChatEvent::Unknown), &mut shown), None);
        let sent = marked("m5", ChatEvent::BotMessage { bot: "b".into(), chat: "x".into(), sent: true });
        assert_eq!(line("c", &sent, &mut shown).as_deref().and_then(named), Some(("c", "m5")));
        assert_eq!(named("plain words"), None);
    }
}
