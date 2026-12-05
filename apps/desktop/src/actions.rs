//! The buttons under a message: under a bot's reply after its Copy, and under the person's own prompt. Each shows only
//! where what it does can be done.

use std::collections::HashSet;
use std::io::Write as _;
use std::process::{Child, Command, Stdio};

use opencode_kit::model::{Message, Part};
use rune::{El, Tx, icon, row};
use session_view::palette::Pal;

use crate::{Host, shell};

/// What the buttons show between presses.
#[derive(Default)]
pub struct Actions {
    /// Replies shown as their markdown is written.
    raw: HashSet<String>,
    /// The reply being read aloud, and the process reading it.
    speaking: Option<(String, Child)>,
    /// The voice for the app's language, once looked up (`None` inside: the computer's own).
    voice: Option<Option<String>>,
    /// Moves whenever any button would draw differently, so the rows that hold them are built again.
    pub version: u64,
}

impl Actions {
    pub fn raw(&self, id: &str) -> bool {
        self.raw.contains(id)
    }

    fn toggle_raw(&mut self, id: &str) {
        if !self.raw.remove(id) {
            self.raw.insert(id.to_owned());
        }
        self.version += 1;
    }

    /// Whether a reply is being read aloud now.
    pub fn reading(&self) -> bool {
        self.speaking.is_some()
    }

    fn speaking(&self, id: &str) -> bool {
        self.speaking.as_ref().is_some_and(|(at, _)| at == id)
    }

    /// Reads `words` aloud for reply `id`, or stops when that reply is the one being read. Another reply being read
    /// stops first.
    fn toggle_speech(&mut self, id: &str, words: &str) -> Result<(), String> {
        let again = self.speaking(id);
        self.stop_speech();
        if again {
            return Ok(());
        }
        let voice = self.voice.get_or_insert_with(voice_for_locale).clone();
        let child = speak(&spoken(words), voice.as_deref()).map_err(|e| format!("Sesli okunamadı: {e}"))?;
        self.speaking = Some((id.to_owned(), child));
        self.version += 1;
        Ok(())
    }

    fn stop_speech(&mut self) {
        if let Some((_, mut child)) = self.speaking.take() {
            let _ = child.kill();
            let _ = child.wait();
            self.version += 1;
        }
    }

    /// True when reading aloud ended on its own since the last look, so its button turns back.
    pub fn poll(&mut self) -> bool {
        let done = self.speaking.as_mut().is_some_and(|(_, c)| !matches!(c.try_wait(), Ok(None)));
        if done {
            self.speaking = None;
            self.version += 1;
        }
        done
    }
}

impl Drop for Actions {
    fn drop(&mut self) {
        self.stop_speech();
    }
}

/// A 20 pt button with a 14 pt glyph, as the reply's Copy is drawn, naming what it does to a pointer resting on it.
fn button(p: &Pal, key: String, label: &str, glyph: &'static rune::Icon) -> El {
    button_with(p, key, label, icon(glyph, 14.0).color(p.icon_muted))
}

/// [`button`] around a glyph drawn by the caller.
fn button_with(p: &Pal, key: String, label: &str, glyph: El) -> El {
    row()
        .key(key)
        .role("button")
        .label(label.to_owned())
        .help(label.to_owned())
        .help_above()
        .size(20.0, 20.0)
        .center()
        .radius(4.0)
        .hover(p.hover)
        .press(p.pressed)
        .child(glyph)
}

/// The buttons after a reply's Copy. `id` is the reply as the timeline names it.
pub fn reply_buttons(s: &Host, p: &Pal, _session: &str, id: &str) -> Vec<El> {
    let Some(words) = reply_words(s, id) else { return Vec::new() };
    let mut out = Vec::new();
    let raw = s.actions.raw(id);
    let key = id.to_owned();
    out.push(
        button(p, format!("raw-{id}"), if raw { "Biçimli göster" } else { "Markdown olarak göster" }, &shell::FILE_CODE).on_press(move |s: &mut Host| s.actions.toggle_raw(&key)),
    );
    if speech_available() {
        let speaking = s.actions.speaking(id);
        let key = id.to_owned();
        out.push(
            button(p, format!("speak-{id}"), if speaking { "Okumayı durdur" } else { "Sesli oku" }, if speaking { &shell::SQUARE } else { &shell::VOLUME }).on_press_tx(
                move |s: &mut Host, tx: &mut Tx| {
                    if let Err(e) = s.actions.toggle_speech(&key, &words) {
                        s.say(e, None);
                    }
                    tx.instant();
                },
            ),
        );
    }
    out
}

/// The buttons under the person's own prompt `id`, whose words are `body`.
pub fn own_buttons(s: &Host, p: &Pal, _session: &str, id: &str, body: &str) -> Vec<El> {
    let mut out = Vec::new();
    if !body.trim().is_empty() {
        let key = format!("copy-u-{id}");
        let words = session_view::without_host_lines(body);
        let glyph = session_view::copied::glyph(s, &key, 14.0, p.icon_muted);
        out.push(button_with(p, format!("copy-{id}"), "Kopyala", glyph).on_press_tx(move |s: &mut Host, tx: &mut Tx| {
            tx.copy(words.clone());
            session_view::copied::mark_copied(s, key.clone(), tx);
        }));
    }
    out
}

/// The words of reply `id` in the chat on screen, joined as they read; `None` for a reply without words.
fn reply_words(s: &Host, id: &str) -> Option<String> {
    let reply = s.talk.messages.iter().find_map(|m| match m {
        Message::Assistant(a) if a.id == id => Some(a),
        _ => None,
    })?;
    let words: Vec<&str> = reply
        .parts
        .iter()
        .filter_map(|part| match part {
            Part::Text { text } if !text.starts_with(session_view::HOST_PART) => Some(text.as_str()),
            _ => None,
        })
        .collect();
    let words = words.join("\n\n");
    (!words.trim().is_empty()).then_some(words)
}

/// What is read aloud of a reply's markdown: its words without the marks that format them, and without code, which
/// reads as noise.
fn spoken(markdown: &str) -> String {
    let mut out = String::new();
    let mut in_code = false;
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code = !in_code;
            continue;
        }
        if in_code || trimmed.starts_with('|') && trimmed.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ')) {
            continue;
        }
        let line = trimmed.trim_start_matches(['#', '>', ' ']).trim_start_matches("- ").trim_start_matches("* ");
        out.push_str(&unlink(line).replace(['*', '_', '`', '|'], " "));
        out.push('\n');
    }
    out
}

/// `[words](address)` read as its words.
fn unlink(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        let Some(close) = rest[open..].find("](").map(|n| open + n) else { break };
        let Some(end) = rest[close..].find(')').map(|n| close + n) else { break };
        out.push_str(&rest[..open]);
        out.push_str(&rest[open + 1..close]);
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

/// Whether this computer can read aloud: macOS's `say`, elsewhere Speech Dispatcher's `spd-say`.
fn speech_available() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| if cfg!(target_os = "macos") { std::path::Path::new("/usr/bin/say").exists() } else { on_path("spd-say") })
}

fn on_path(name: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|paths| std::env::split_paths(&paths).any(|d| d.join(name).is_file()))
}

/// Starts reading `words`, in `voice` when one is given. The words go in on standard input, so a long reply is not
/// bound by the length of a command line.
fn speak(words: &str, voice: Option<&str>) -> std::io::Result<Child> {
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = Command::new("/usr/bin/say");
        if let Some(v) = voice {
            c.args(["-v", v]);
        }
        c.args(["-f", "-"]);
        c
    } else {
        let mut c = Command::new("spd-say");
        if let Some(v) = voice {
            c.args(["-l", v]);
        }
        c.args(["-w", "-e"]);
        c
    };
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(words.as_bytes())?;
    }
    Ok(child)
}

/// The voice that reads the app's language: on macOS the first installed voice for it (`say -v ?` lists each with
/// its locale, such as `tr_TR`), elsewhere the language itself; `None` leaves the computer's own voice.
fn voice_for_locale() -> Option<String> {
    let lang = opencode_i18n::locale().id().split(['-', '_']).next().unwrap_or("").to_lowercase();
    if lang.is_empty() {
        return None;
    }
    if !cfg!(target_os = "macos") {
        return Some(lang);
    }
    let out = Command::new("/usr/bin/say").args(["-v", "?"]).output().ok()?;
    pick_voice(&String::from_utf8_lossy(&out.stdout), &lang)
}

/// From `say -v ?`'s lines (`Yelda    tr_TR    # Merhaba…`), the first voice whose locale is in `lang`. A voice's name
/// can hold spaces, so the locale is the last word before the `#`.
fn pick_voice(list: &str, lang: &str) -> Option<String> {
    list.lines().find_map(|line| {
        let before = line.split('#').next()?.trim_end();
        let (name, locale) = before.rsplit_once(char::is_whitespace)?;
        locale.to_lowercase().split(['_', '-']).next().filter(|l| *l == lang).map(|_| name.trim().to_owned())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_voice_is_picked_by_its_locale_even_with_spaces_in_its_name() {
        let list = "Albert              en_US    # Hello! My name is Albert.\nGood News          en_US    # Hi\nYelda               tr_TR    # Merhaba! Benim adım Yelda.\n";
        assert_eq!(pick_voice(list, "tr").as_deref(), Some("Yelda"));
        assert_eq!(pick_voice(list, "en").as_deref(), Some("Albert"));
        assert_eq!(pick_voice(list, "de"), None);
    }

    #[test]
    fn read_aloud_skips_code_and_formatting_marks() {
        let md = "# Başlık\n\n**Kalın** ve [bağlantı](https://ornek.com).\n\n```rust\nfn main() {}\n```\n- madde\n";
        let said = spoken(md);
        assert!(said.contains("Başlık"));
        assert!(said.contains("Kalın"));
        assert!(said.contains("bağlantı"));
        assert!(!said.contains("https"));
        assert!(!said.contains("fn main"));
        assert!(!said.contains('*'));
    }
}
