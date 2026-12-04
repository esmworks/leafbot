//! The menu a message of nothing but `/` and letters opens over the message box: what the box does itself without
//! asking the bot, then the bot's skills, which picking names in the message. A message that starts with a path
//! (`/etc/hosts …`) is never taken for a command, since a space or a slash ends the menu.

use crate::Host;
use crate::shell::SPARKLES;
use protocol::{Author, ChatMessage, Part};
use rune::{Color, El, Key, KeyEvent, TextEdit, TextStyle, Tx, col, icon, row, text};
use session_view::composer::ComposerHost;
use session_view::palette::Pal;

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Command {
    New,
    Find,
    Stop,
    Routine,
    Memory,
    Settings,
    Panel,
    Export,
    Shortcuts,
}

/// Each command with the name typed after `/` and what it does.
const COMMANDS: [(Command, &str, &str); 9] = [
    (Command::New, "new", "Yeni sohbet"),
    (Command::Find, "find", "Bu sohbette bul"),
    (Command::Stop, "stop", "Yanıtı durdur"),
    (Command::Routine, "routine", "Bu bota yeni rutin"),
    (Command::Memory, "memory", "Hafızayı aç"),
    (Command::Settings, "settings", "Bot ayarları"),
    (Command::Panel, "panel", "Bot panelini göster ya da gizle"),
    (Command::Export, "export", "Sohbeti Markdown dosyası olarak kaydet"),
    (Command::Shortcuts, "shortcuts", "Klavye kısayolları"),
];

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum Choice {
    Command(Command),
    Skill { name: String, description: String },
}

/// Lower case as Turkish writes it, so `I` meets `ı` and `İ` meets `i`.
fn lower(s: &str) -> String {
    s.chars()
        .flat_map(|c| match c {
            'I' => vec!['ı'],
            'İ' => vec!['i'],
            c => c.to_lowercase().collect(),
        })
        .collect()
}

/// The command name being typed, when the text is `/` and letters only; none otherwise.
pub(crate) fn query(text: &str) -> Option<String> {
    let rest = text.strip_prefix('/')?;
    rest.chars().all(char::is_alphabetic).then(|| lower(rest))
}

/// The commands matching `q` by their name or the words of their label; those whose name starts with it come first.
pub(crate) fn matches(q: &str, available: impl Fn(Command) -> bool) -> Vec<Command> {
    let mut found: Vec<(Command, &str)> = COMMANDS
        .iter()
        .filter(|(c, name, label)| available(*c) && (name.starts_with(q) || lower(label).contains(q)))
        .map(|(c, name, _)| (*c, *name))
        .collect();
    found.sort_by_key(|(_, name)| !name.starts_with(q));
    found.into_iter().map(|(c, _)| c).collect()
}

fn named(c: Command) -> (&'static str, &'static str) {
    COMMANDS.iter().find(|(x, ..)| *x == c).map_or(("", ""), |(_, name, label)| (*name, *label))
}

impl Host {
    /// What the menu offers for the text in the box; empty when it is not a command or the person closed the menu.
    /// It stays while the box loses focus, since pressing one of its lines takes the focus first.
    pub(crate) fn slash_choices(&self) -> Vec<Choice> {
        if self.slash_closed || self.screen != crate::panels::Screen::Chat {
            return Vec::new();
        }
        let Some(q) = query(&self.edit.text) else { return Vec::new() };
        let bot = self.open_bot_id().map(str::to_owned);
        let busy = self.composer_busy();
        let has_messages = self.chat.as_deref().is_some_and(|c| !self.store.messages(c).is_empty());
        let mut out: Vec<Choice> = matches(&q, |c| match c {
            Command::Stop => busy,
            Command::New | Command::Routine | Command::Settings => bot.is_some(),
            Command::Export => has_messages,
            _ => true,
        })
        .into_iter()
        .map(Choice::Command)
        .collect();
        if let Some(skills) = bot.as_deref().and_then(|b| self.panel_skills_of(b)) {
            out.extend(
                skills
                    .iter()
                    .filter(|k| lower(&k.name).contains(&q))
                    .take(5)
                    .map(|k| Choice::Skill { name: k.name.clone(), description: k.description.clone() }),
            );
        }
        out
    }

    fn run_choice(&mut self, choice: Choice, tx: &mut Tx) {
        self.slash_pick = 0;
        if let Choice::Skill { name, .. } = choice {
            // Named in the message as `$` does, for the bot to use on what follows.
            self.edit = TextEdit::new(format!("${name} "));
            self.edit.focused = true;
            // A press on the menu took the focus; the person goes on typing in the box.
            tx.focus("prompt", false);
            tx.instant();
            return;
        }
        let Choice::Command(c) = choice else { return };
        self.edit = TextEdit::new("");
        self.edit.focused = true;
        let bot = self.open_bot_id().map(str::to_owned);
        match c {
            Command::New => {
                if let Some(bot) = bot {
                    self.open_chat(bot);
                }
            }
            Command::Find => {
                self.edit.focused = false;
                opencode_feature_find::open(self, tx);
            }
            Command::Stop => self.command("stop"),
            Command::Routine => {
                if let Some(bot) = bot {
                    self.open_routine(None, &bot);
                }
            }
            Command::Memory => {
                self.open_settings();
                self.open_tab(crate::panels::Tab::Memory);
            }
            Command::Settings => {
                if let Some(bot) = bot {
                    self.open_bot(&bot);
                }
            }
            Command::Panel => self.panel_open = !self.panel_open,
            Command::Export => self.export_chat(),
            Command::Shortcuts => self.shortcuts_open = true,
        }
        // What stays in the chat gives the box its focus back, which a press on the menu took.
        if matches!(c, Command::Stop | Command::Panel | Command::Export) {
            tx.focus("prompt", false);
        }
        tx.instant();
    }

    /// Saves the chat on screen as a Markdown file in Downloads and shows it in Finder.
    fn export_chat(&mut self) {
        let Some(chat) = self.chat.clone() else { return };
        let bot = self.open_bot_id().and_then(|b| self.store.bots().iter().find(|x| x.id == b)).map(|b| b.name.clone());
        let name = self.store.chats().iter().find(|c| c.id == chat).map(|c| c.title.clone()).unwrap_or_default();
        let title = match bot {
            Some(bot) if !name.is_empty() => format!("{bot} · {name}"),
            Some(bot) => bot,
            None => name,
        };
        let md = conversation_markdown(&title, self.store.messages(&chat), |ms| when(ms));
        let now = rune::LocalTime::at(self.now_ms);
        let file = file_name(&title, &format!("{:04}-{:02}-{:02}", now.year, now.month, now.day));
        let saved = crate::cards::file_place("", &file, true)
            .ok_or_else(|| std::io::Error::other("İndirilenler klasörü bulunamadı"))
            .and_then(|at| std::fs::write(&at, md).map(|_| at))
            .and_then(|at| std::process::Command::new("open").arg("-R").arg(at).spawn().map(|_| ()));
        if let Err(e) = saved {
            self.notes.push(format!("Sohbet kaydedilemedi: {e}"));
            self.rebuild();
        }
    }

    /// The menu's keys while it is open: the arrows move, Return or Tab runs, Escape closes it.
    pub(crate) fn slash_key(&mut self, ev: &KeyEvent, tx: &mut Tx) -> bool {
        let choices = self.slash_choices();
        if choices.is_empty() || ev.mods.cmd || ev.mods.ctrl || ev.mods.alt {
            return false;
        }
        let n = choices.len();
        match ev.key {
            Key::Down => self.slash_pick = (self.slash_pick + 1) % n,
            Key::Up => self.slash_pick = (self.slash_pick + n - 1) % n,
            Key::Enter | Key::Tab if !ev.mods.shift => {
                let pick = choices[self.slash_pick % n].clone();
                self.run_choice(pick, tx);
                return true;
            }
            Key::Escape => self.slash_closed = true,
            _ => return false,
        }
        tx.instant();
        true
    }
}

/// A date and time for the file: `4 Aralık 2026 13:01`.
fn when(ms: i64) -> String {
    const MONTHS: [&str; 12] =
        ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
    let t = rune::LocalTime::at(ms);
    format!("{} {} {} {:02}:{:02}", t.day, MONTHS[(t.month as usize).clamp(1, 12) - 1], t.year, t.hour, t.minute)
}

/// A chat as a Markdown document: a heading with its name, then each message under its author and time. Cards,
/// tool calls and errors are left out; a message's files are listed by name.
pub(crate) fn conversation_markdown(title: &str, messages: &[ChatMessage], time: impl Fn(i64) -> String) -> String {
    let mut out = vec![format!("# {title}"), String::new()];
    for m in messages {
        let words: Vec<&str> = m
            .parts
            .iter()
            .filter_map(|p| match p {
                Part::Text { text } if !text.starts_with(session_view::HOST_PART) => Some(text.trim()),
                _ => None,
            })
            .filter(|t| !t.is_empty())
            .collect();
        let files: Vec<&str> = m
            .parts
            .iter()
            .filter_map(|p| match p {
                Part::File { name, .. } => Some(name.as_str()),
                _ => None,
            })
            .collect();
        if words.is_empty() && files.is_empty() {
            continue;
        }
        let author = match &m.author {
            Author::Person { name, .. } if !name.is_empty() => name.as_str(),
            Author::Person { .. } => "Ben",
            Author::Bot { name, .. } => name.as_str(),
            Author::Unknown => "Bot",
        };
        out.push(format!("## {author} · {}", time(m.created_at)));
        out.push(String::new());
        if !words.is_empty() {
            out.push(words.join("\n\n"));
            out.push(String::new());
        }
        out.extend(files.iter().map(|f| format!("- 📎 {f}")));
        if !files.is_empty() {
            out.push(String::new());
        }
    }
    format!("{}\n", out.join("\n").trim_end())
}

/// A file name from the chat's name: no characters file systems refuse, not too long.
pub(crate) fn file_name(title: &str, day: &str) -> String {
    let clean: String = title.chars().map(|c| if c < ' ' || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let base: String = clean.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    let base = if base.is_empty() { "Sohbet".to_owned() } else { base.trim_end().to_owned() };
    format!("{base} {day}.md")
}

/// Over the message box, as wide as a short list.
pub(crate) fn menu(s: &Host, p: &Pal) -> Option<El> {
    let choices = s.slash_choices();
    if choices.is_empty() {
        return None;
    }
    let n = choices.len();
    let mut list = col().key("slash-menu").w(384.0).padding(4.0).radius(16.0).fill(p.layer1).border(1.0, p.border);
    for (i, c) in choices.into_iter().enumerate() {
        let on = i == s.slash_pick % n;
        let (key, lead, label): (String, El, El) = match &c {
            Choice::Command(cmd) => {
                let (name, words) = named(*cmd);
                (
                    format!("slash-{name}"),
                    text(format!("/{name}")).font(TextStyle::new(12.0, 400.0)).color(p.muted).w(80.0),
                    text(words).font(TextStyle::new(14.0, 400.0)).color(p.text).truncate().shrink().min_w(0.0),
                )
            }
            Choice::Skill { name, description } => {
                let line = if description.is_empty() { name.clone() } else { format!("{name} · {description}") };
                (
                    format!("slash-skill-{name}"),
                    row()
                        .w(80.0)
                        .gap(4.0)
                        .center_y()
                        .child(icon(&SPARKLES, 12.0).color(p.muted))
                        .child(text("Beceri").font(TextStyle::new(12.0, 400.0)).color(p.muted)),
                    text(line).font(TextStyle::new(14.0, 400.0)).color(p.text).truncate().shrink().min_w(0.0),
                )
            }
        };
        list = list.child(
            row()
                .key(key)
                .role("option")
                .w_full()
                .h(32.0)
                .px(10.0)
                .gap(8.0)
                .radius(12.0)
                .center_y()
                .fill(if on { p.layer3 } else { Color::TRANSPARENT })
                .hover(p.layer3)
                .child(lead)
                .child(label)
                .on_press_tx(move |s: &mut Host, tx: &mut Tx| s.run_choice(c.clone(), tx)),
        );
    }
    Some(list.anchored("composer", rune::Side::Top, rune::Align::Start, 4.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_slash_and_letters_is_a_command() {
        assert_eq!(query("/"), Some(String::new()));
        assert_eq!(query("/Yeni"), Some("yeni".into()));
        assert_eq!(query("/İ"), Some("i".into()));
        assert_eq!(query("/etc/hosts"), None);
        assert_eq!(query("/new "), None);
        assert_eq!(query("new"), None);
    }

    #[test]
    fn names_that_start_with_the_query_come_first() {
        assert_eq!(matches("s", |_| true)[..3], [Command::Stop, Command::Settings, Command::Shortcuts]);
        assert!(matches("s", |_| true).contains(&Command::New), "Yeni sohbet has an s word");
        assert_eq!(matches("st", |c| c != Command::Stop), vec![Command::Panel], "göster has st");
        assert_eq!(matches("hafız", |_| true), vec![Command::Memory]);
    }

    #[test]
    fn markdown_keeps_words_and_files_only() {
        let msg = |author: Author, parts: Vec<Part>| ChatMessage {
            id: "m".into(),
            chat: "c".into(),
            author,
            parts,
            created_at: 0,
            turn: None,
            client_nonce: None,
            status: protocol::MessageStatus::Done,
            error: None,
        };
        let messages = vec![
            msg(
                Author::Person { id: "p".into(), name: "Ayşe".into() },
                vec![
                    Part::Text { text: "Merhaba".into() },
                    Part::File { id: "f".into(), name: "rapor.csv".into(), mime: "text/csv".into(), size: 10 },
                ],
            ),
            msg(Author::Bot { id: "b".into(), name: "Claude".into() }, vec![Part::Text { text: "  ".into() }]),
            msg(Author::Bot { id: "b".into(), name: "Claude".into() }, vec![Part::Text { text: "Selam".into() }]),
        ];
        let md = conversation_markdown("Claude · Sohbet", &messages, |_| "T".into());
        assert_eq!(md, "# Claude · Sohbet\n\n## Ayşe · T\n\nMerhaba\n\n- 📎 rapor.csv\n\n## Claude · T\n\nSelam\n");
    }

    #[test]
    fn file_names_drop_what_file_systems_refuse() {
        assert_eq!(file_name("a/b: c?", "2026-12-04"), "a b c 2026-12-04.md");
        assert_eq!(file_name("  ", "2026-12-04"), "Sohbet 2026-12-04.md");
    }
}
