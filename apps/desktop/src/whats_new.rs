//! After an update, what changed since the version the person last opened: the release notes of every version
//! between, shown once, each item by its first sentence. Their words are the changelog's, in English.

use rune::tok::{TextStyle, type_};
use rune::{col, el, row, spacer, text};
use rune_kit::Dialog;
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::updates::version;
use crate::{Host, t};

const CHANGELOG: &str = include_str!("../../../CHANGELOG.md");
/// The longest an item's first sentence is shown.
const LINE_MAX: usize = 240;
/// The height of the list before it scrolls, so the window stays a box over the app on a small screen.
const LIST_H: f32 = 440.0;

/// What the window shows: the version now and the one last opened, and the items of each kind with its heading.
pub(crate) struct Notes {
    from: String,
    to: String,
    sections: Vec<(&'static str, Vec<String>)>,
}

#[derive(Default, Debug, PartialEq)]
struct Kinds {
    added: Vec<String>,
    changed: Vec<String>,
    fixed: Vec<String>,
}

/// An item's first sentence, on one line, without the changelog's code marks.
fn first_sentence(item: &str) -> String {
    let line = item.replace('`', "").split_whitespace().collect::<Vec<_>>().join(" ");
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

/// The notes for the window; none when no version between has any.
fn notes(from: [u64; 3], to: [u64; 3]) -> Option<Notes> {
    let k = kinds(CHANGELOG, from, to);
    let sections: Vec<(&'static str, Vec<String>)> = [(t!("whats_new_added"), k.added), (t!("whats_new_changed"), k.changed), (t!("whats_new_fixed"), k.fixed)]
        .into_iter()
        .filter(|(_, items)| !items.is_empty())
        .collect();
    let shown = |[a, b, c]: [u64; 3]| format!("{a}.{b}.{c}");
    (!sections.is_empty()).then(|| Notes { from: shown(from), to: shown(to), sections })
}

fn style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight).lh(size + 6.0)
}

/// The window: every item under its kind's heading and count, in a list that scrolls, with the release notes on
/// GitHub a press away.
pub(crate) fn dialog(p: &Pal, n: &Notes) -> Dialog {
    let close = |s: &mut Host| s.asking = None;
    let mut list = col().key("whats-new-list").w_full().gap(22.0).px(18.0).pt(4.0).pb(20.0);
    for (i, (title, items)) in n.sections.iter().enumerate() {
        let head = row()
            .key(format!("whats-new-head-{i}"))
            .w_full()
            .gap(8.0)
            .child(text(*title).font(style(13.0, 650.0)).color(p.text))
            .child(
                el().key(format!("whats-new-count-{i}"))
                    .px(7.0)
                    .py(1.0)
                    .radius(6.0)
                    .fill(p.layer2)
                    .child(text(items.len().to_string()).font(style(11.0, 600.0)).color(p.muted)),
            );
        let mut lines = col().key(format!("whats-new-items-{i}")).w_full().gap(10.0);
        for (j, item) in items.iter().enumerate() {
            lines = lines.child(
                row()
                    .key(format!("whats-new-{i}-{j}"))
                    .w_full()
                    .gap(12.0)
                    .child(el().key(format!("whats-new-dot-{i}-{j}")).w(5.0).h(5.0).mt(8.0).radius(3.0).fill(p.accent))
                    .child(text(item.clone()).font(type_::BODY).color(p.muted).wrap().shrink().min_w(0.0)),
            );
        }
        list = list.child(col().key(format!("whats-new-section-{i}")).w_full().gap(12.0).child(head).child(lines));
    }
    let footer = row()
        .key("whats-new-actions")
        .w_full()
        .gap(8.0)
        .px(12.0)
        .py(14.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border_muted)
        .child(
            button(p, "whats-new-all", t!("whats_new_all"), Variant::Ghost, None, true)
                .on_press(|s: &mut Host| s.open_in_browser(crate::updates::RELEASES)),
        )
        .child(spacer())
        .child(button(p, "whats-new-done", t!("whats_new_done"), Variant::Submit, None, true).on_press(close));
    Dialog::new("whats-new", t!("whats_new_title", to = n.to.clone()))
        .open(true)
        .fit()
        .width(600.0)
        .close_button(true)
        .description(t!("whats_new_since", from = n.from.clone()))
        .on_close(close)
        .child(
            col()
                .key("whats-new-body")
                .w_full()
                .child(col().key("whats-new-scroll").w_full().max_h(LIST_H).scroll(rune::ScrollSpec { stick_bottom: false }).child(list))
                .child(footer),
        )
}

impl Host {
    /// The window as it is shown after an update from `from` (`--open whats-new:<version>`), for headless checks.
    pub(crate) fn whats_new_since(&mut self, from: &str) {
        let (Some(from), Some(now)) = (version(from), version(env!("CARGO_PKG_VERSION"))) else { return };
        self.asking = notes(from, now).map(crate::ui::Ask::WhatsNew);
    }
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
        if let Some(notes) = notes(seen, now) {
            self.asking = Some(crate::ui::Ask::WhatsNew(notes));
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
        assert_eq!(first_sentence("Reads `bot_chats_read`. More."), "Reads bot_chats_read.");
        let first = kinds(CHANGELOG, [0, 17, 1], [0, 18, 0]);
        assert!(first.added.len() > 3, "the app's own changelog reads: {first:?}");
    }
}
