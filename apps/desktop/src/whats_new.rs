//! After an update, what changed since the version the person last opened: the release notes of every version
//! between, shown once, in short. Their words are the changelog's, in English.

use crate::updates::version;
use crate::{Host, t};

const CHANGELOG: &str = include_str!("../../../CHANGELOG.md");
/// The most items shown of a kind; the rest are counted.
const SHOWN: usize = 6;
/// The longest an item's first sentence is shown.
const LINE_MAX: usize = 180;

#[derive(Default, Debug, PartialEq)]
struct Kinds {
    added: Vec<String>,
    changed: Vec<String>,
    fixed: Vec<String>,
}

/// An item's first sentence, on one line.
fn first_sentence(item: &str) -> String {
    let line = item.split_whitespace().collect::<Vec<_>>().join(" ");
    let end = line.find(". ").map_or(line.len(), |i| i + 1);
    let sentence = line.get(..end).unwrap_or(&line);
    if sentence.chars().count() <= LINE_MAX {
        sentence.to_owned()
    } else {
        format!("{}…", sentence.chars().take(LINE_MAX).collect::<String>().trim_end())
    }
}

/// The items of the versions newer than `from` up to `to`, by kind, newest first.
fn kinds(changelog: &str, from: [u64; 3], to: [u64; 3]) -> Kinds {
    let mut out = Kinds::default();
    let mut taking = false;
    let mut kind: Option<u8> = None;
    let mut item: Option<String> = None;
    let flush = |out: &mut Kinds, kind: Option<u8>, item: &mut Option<String>| {
        if let (Some(k), Some(text)) = (kind, item.take()) {
            let list = match k {
                0 => &mut out.added,
                1 => &mut out.changed,
                _ => &mut out.fixed,
            };
            list.push(first_sentence(&text));
        }
    };
    for line in changelog.lines() {
        if let Some(head) = line.strip_prefix("## ") {
            flush(&mut out, kind, &mut item);
            let v = head.split_whitespace().next().and_then(version);
            taking = v.is_some_and(|v| v > from && v <= to);
            kind = None;
        } else if let Some(head) = line.strip_prefix("### ") {
            flush(&mut out, kind, &mut item);
            kind = match head.trim() {
                "Added" => Some(0),
                "Changed" => Some(1),
                "Fixed" => Some(2),
                _ => None,
            };
        } else if !taking || kind.is_none() {
            continue;
        } else if let Some(rest) = line.strip_prefix("- ") {
            flush(&mut out, kind, &mut item);
            item = Some(rest.to_owned());
        } else if line.starts_with("  ") && let Some(text) = item.as_mut() {
            text.push(' ');
            text.push_str(line.trim());
        } else {
            flush(&mut out, kind, &mut item);
        }
    }
    flush(&mut out, kind, &mut item);
    out
}

/// The notes as words for the window; none when no version between has any.
fn notes(from: [u64; 3], to: [u64; 3]) -> Option<String> {
    let k = kinds(CHANGELOG, from, to);
    let mut parts = vec![];
    for (title, items) in [(t!("whats_new_added"), &k.added), (t!("whats_new_changed"), &k.changed), (t!("whats_new_fixed"), &k.fixed)] {
        if items.is_empty() {
            continue;
        }
        let mut lines = vec![title.to_owned()];
        lines.extend(items.iter().take(SHOWN).map(|i| format!("• {i}")));
        if items.len() > SHOWN {
            lines.push(crate::plural!("whats_new_more", items.len() - SHOWN));
        }
        parts.push(lines.join("\n"));
    }
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

impl Host {
    /// On the first start of a version newer than the one the person last opened, its notes; the version is kept as
    /// seen either way. A first start ever shows none.
    pub(crate) fn whats_new_once(&mut self) {
        let Some(now) = version(env!("CARGO_PKG_VERSION")) else { return };
        let seen = self.prefs.seen_version;
        if seen == Some(now) {
            return;
        }
        self.prefs.seen_version = Some(now);
        self.save_prefs();
        let Some(seen) = seen.filter(|s| *s < now) else { return };
        if self.asking.is_some() {
            return;
        }
        if let Some(words) = notes(seen, now) {
            let shown = |[a, b, c]: [u64; 3]| format!("{a}.{b}.{c}");
            self.asking = Some(crate::ui::Ask::Note { title: t!("whats_new_title", from = shown(seen), to = shown(now)), words });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_notes_of_the_versions_since_the_one_seen_are_shown_in_short() {
        let log = "# Changelog\n\n## Unreleased\n\n### Added\n\n- Not out yet.\n\n## 0.19.0 — 2027-01-02\n\n### Added\n\n- Bots post to Slack. They\n  do it well.\n\n### Fixed\n\n- A crash.\n\n## 0.18.1 — 2026-12-20\n\n### Changed\n\n- Faster start.\n\n## 0.18.0 — 2026-12-08\n\n### Added\n\n- Everything.\n";
        let k = kinds(log, [0, 18, 0], [0, 19, 0]);
        assert_eq!(k, Kinds { added: vec!["Bots post to Slack.".into()], changed: vec!["Faster start.".into()], fixed: vec!["A crash.".into()] });
        assert_eq!(kinds(log, [0, 19, 0], [0, 19, 0]), Kinds::default());
        assert!(first_sentence(&"word ".repeat(100)).ends_with('…'));
        let first = kinds(CHANGELOG, [0, 17, 1], [0, 18, 0]);
        assert!(first.added.len() > 3, "the app's own changelog reads: {first:?}");
    }
}
