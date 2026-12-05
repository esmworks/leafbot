//! What a bot is doing while its turn runs, and its being glad for a moment once the turn has ended with an answer.
//!
//! The chat shows only a bot's answer, so the line under a running turn says what it is at: the step it runs now
//! ("Komut çalıştırıyor") and, once that step has gone on for a while, for how long, so a long command reads as work
//! rather than a hang. The bot's face leads the line and works with it. When the turn ends with an answer, the bot's
//! faces are glad for a few seconds.

use crate::Host;
use protocol::{Author, MessageStatus, Part};
use rune::Tx;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// How long a bot is glad once it has answered, in seconds.
const GLAD: f64 = 4.0;

/// How long a step goes on before the line says for how long, in seconds: a quick step would only flash a count.
const QUIET: f64 = 5.0;

#[derive(Default)]
pub struct Doings {
    /// The chats whose turn runs, with the bot running it, as last seen.
    running: HashMap<String, String>,
    /// The bots that have just answered, until when they are glad (on the app clock).
    glad: HashMap<String, f64>,
    /// What the open chat's running turn does now.
    step: Option<Step>,
}

struct Step {
    chat: String,
    words: &'static str,
    since: f64,
    /// The whole seconds the line shows, 0 while it shows none.
    shown: u64,
}

impl Doings {
    /// Whether the bot has just answered.
    pub fn glad(&self, bot: &str) -> bool {
        self.glad.contains_key(bot)
    }

    /// What the running turn in `chat` does now, in words, if more can be said than that it works.
    pub fn words(&self, chat: &str) -> Option<&'static str> {
        self.step.as_ref().filter(|s| s.chat == chat).map(|s| s.words)
    }

    /// For how long the step in `chat` has gone on, once that is worth saying.
    pub fn elapsed(&self, chat: &str) -> Option<String> {
        self.step.as_ref().filter(|s| s.chat == chat && s.shown > 0).map(|s| elapsed(s.shown))
    }
}

/// "12 sn", "1 dk 5 sn".
fn elapsed(secs: u64) -> String {
    if secs < 60 { format!("{secs} sn") } else { format!("{} dk {} sn", secs / 60, secs % 60) }
}

/// The words for the step a running turn is at: the tool it started last, until it writes its answer or puts a
/// card to the person after it. `None` says no more than that it works (or thinks).
pub fn step_words(parts: &[Part]) -> Option<&'static str> {
    let i = parts.iter().rposition(|p| matches!(p, Part::Tool { .. }))?;
    let answered = parts[i + 1..].iter().any(|p| match p {
        Part::Text { text } => !text.trim().is_empty(),
        Part::Card { .. } | Part::File { .. } => true,
        _ => false,
    });
    let Part::Tool { name, title, .. } = &parts[i] else { return None };
    if answered {
        return None;
    }
    // The bot's own words for the step when it gave some, else what running that tool is.
    match title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(title) => Some(kept(short(title))),
        None => tool_words(name),
    }
}

/// The most of a bot's words for a step the line shows, so a long one stays on it.
const LONGEST: usize = 60;

fn short(words: &str) -> String {
    if words.chars().count() <= LONGEST {
        return words.to_owned();
    }
    let cut: String = words.chars().take(LONGEST - 1).collect();
    format!("{}…", cut.trim_end())
}

/// What running the tool `name` is, in words, for the tools each engine names.
fn tool_words(name: &str) -> Option<&'static str> {
    if let Some((server, _)) = name.strip_prefix("mcp__").and_then(|r| r.split_once("__")) {
        // The app's own tools are how a bot asks and shows things to the person: what they do shows on its own.
        if server == "openrustbot" {
            return None;
        }
        return Some(kept(format!("{server} kullanıyor")));
    }
    Some(match name {
        "Bash" | "bash" => "Komut çalıştırıyor",
        "Read" | "Grep" | "Glob" | "LS" | "NotebookRead" | "read" | "grep" | "glob" | "list" => "Dosyalara bakıyor",
        "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "edit" => "Dosya yazıyor",
        "WebFetch" | "WebSearch" | "webfetch" | "websearch" => "Web'de arıyor",
        "Task" | "Agent" => "Yardımcı bir ajan çalışıyor",
        _ => return None,
    })
}

/// Words made once and kept for the run of the app, as the line under a turn takes words that last; there are only
/// as many as the different steps bots say they are at.
fn kept(words: String) -> &'static str {
    static KEPT: OnceLock<Mutex<HashMap<String, &'static str>>> = OnceLock::new();
    let mut kept = KEPT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    kept.entry(words.clone()).or_insert_with(|| Box::leak(words.into_boxed_str()))
}

/// Whether the turn that last ran in `chat` ended with an answer: saved as done, with no card waiting on the person.
fn answered(s: &Host, chat: &str) -> bool {
    let last = s.store.messages(chat).iter().rev().find(|m| matches!(m.author, Author::Bot { .. }));
    last.is_some_and(|m| m.status == MessageStatus::Done) && s.store.waiting_card(chat).is_none()
}

/// Brings what bots are doing up to date; true when the view shows something else for it.
pub fn poll(s: &mut Host, now: f64, tx: &mut Tx) -> bool {
    let mut changed = false;
    let running: HashMap<String, String> =
        s.store.chats().iter().filter_map(|c| s.store.live(&c.id).map(|l| (c.id.clone(), l.bot.clone()))).collect();
    let answered: Vec<String> = s
        .doings
        .running
        .iter()
        .filter(|(chat, _)| !running.contains_key(*chat) && answered(s, chat))
        .map(|(_, bot)| bot.clone())
        .collect();
    for bot in answered {
        s.doings.glad.insert(bot, now + GLAD);
        changed = true;
    }
    // A bot that is at work again is no longer glad about the last turn.
    for bot in running.values() {
        changed |= s.doings.glad.remove(bot).is_some();
    }
    s.doings.running = running;
    let before = s.doings.glad.len();
    s.doings.glad.retain(|_, until| *until > now);
    changed |= s.doings.glad.len() != before;
    if let Some(next) = s.doings.glad.values().copied().reduce(f64::min) {
        tx.wake_at(next);
    }

    // A card waiting on the person says so on the line itself.
    let step = s.chat.clone().and_then(|chat| {
        let live = s.store.live(&chat).filter(|_| s.store.waiting_card(&chat).is_none())?;
        step_words(&live.parts).map(|words| (chat, words))
    });
    match (step, &s.doings.step) {
        (Some((chat, words)), Some(was)) if was.chat == chat && was.words == words => {}
        (Some((chat, words)), _) => {
            s.doings.step = Some(Step { chat, words, since: now, shown: 0 });
            changed = true;
        }
        (None, Some(_)) => {
            s.doings.step = None;
            changed = true;
        }
        (None, None) => {}
    }
    if let Some(step) = &mut s.doings.step {
        let secs = (now - step.since).max(0.0);
        let shown = if secs >= QUIET { secs as u64 } else { 0 };
        if shown != step.shown {
            step.shown = shown;
            changed = true;
        }
        tx.wake_at(if secs < QUIET { step.since + QUIET } else { step.since + secs.floor() + 1.0 });
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::ToolStatus;

    fn tool(name: &str) -> Part {
        Part::Tool { id: "t".into(), name: name.into(), status: ToolStatus::Running, title: None }
    }

    #[test]
    fn the_line_says_the_step_the_bot_is_at_until_it_answers() {
        assert_eq!(step_words(&[tool("Bash")]), Some("Komut çalıştırıyor"));
        assert_eq!(step_words(&[tool("read")]), Some("Dosyalara bakıyor"));
        // A thought after the step keeps it, so the line does not flap between them.
        let thought = Part::Thought { text: String::new(), started_at: 1, ended_at: None };
        assert_eq!(step_words(&[tool("WebSearch"), thought]), Some("Web'de arıyor"));
        // Once it writes its answer, the line no longer names a step.
        assert_eq!(step_words(&[tool("Bash"), Part::Text { text: "Disk".into() }]), None);
        assert_eq!(step_words(&[Part::Text { text: "Bakıyorum".into() }]), None);
    }

    #[test]
    fn the_bots_own_words_for_a_step_come_first_and_stay_short() {
        let titled = |title: &str| Part::Tool {
            id: "t".into(),
            name: "Bash".into(),
            status: ToolStatus::Running,
            title: Some(title.into()),
        };
        assert_eq!(step_words(&[titled("Checking the disk space")]), Some("Checking the disk space"));
        assert_eq!(step_words(&[titled("  ")]), Some("Komut çalıştırıyor"));
        let long = step_words(&[titled(&"a".repeat(80))]).unwrap();
        assert_eq!(long.chars().count(), LONGEST);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn a_connected_app_is_named_and_the_apps_own_tools_say_nothing_more() {
        assert_eq!(step_words(&[tool("mcp__notion__search")]), Some("notion kullanıyor"));
        assert_eq!(step_words(&[tool("mcp__openrustbot__ask_user")]), None);
        assert_eq!(step_words(&[tool("TodoWrite")]), None);
    }

    #[test]
    fn how_long_reads_in_seconds_then_minutes() {
        assert_eq!(elapsed(12), "12 sn");
        assert_eq!(elapsed(65), "1 dk 5 sn");
    }
}
