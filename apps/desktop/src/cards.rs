//! What a bot shows in the chat besides words: a card (a question, a form, a status) and a file. Each is drawn as
//! a card of its own in the timeline, where the person answers a question with a press, instead of as lines of
//! text. The part's text still carries those lines, so copying the reply copies them.

use crate::Host;
use crate::shell::{FILE, KEY_ROUND, PEN_LINE, bot_color, hex};
use protocol::{Card, CardQuestion, CardSpec, CardState, CardValue, StatusProgress};
use rune::{Color, El, TextStyle, Tx, col, el, icon, row, spacer, text};
use session_view::HOST_PART;
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

const CARD: &str = "card:";
const FILE_PART: &str = "file:";
/// As wide as a reply's card.
const WIDTH: f32 = 730.0;

fn style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight)
}

/// The text part that stands for a card: its id, then its lines.
pub fn card_body(card: &Card, lines: String) -> String {
    format!("{HOST_PART}{CARD}{}\n{lines}", card.id)
}

/// The text part that stands for a file a bot sent: its size and name, then a line naming it.
pub fn file_body(name: &str, size: u64) -> String {
    format!("{HOST_PART}{FILE_PART}{size}:{name}\n📎 {name} ({})", file_size(size))
}

/// The line that stands for a file in a person's message, drawn as a card above their bubble.
pub fn file_line(name: &str, size: u64) -> String {
    format!("{HOST_PART}{FILE_PART}{size}:{name}")
}

/// Draws a part made by [`card_body`] or [`file_body`]; `None` for a card no longer in the store.
pub fn part(s: &Host, p: &Pal, body: &str) -> Option<El> {
    let head = body.strip_prefix(HOST_PART)?.split('\n').next()?;
    if let Some(id) = head.strip_prefix(CARD) {
        return s.store.card(id).map(|c| card(s, p, c));
    }
    let (size, name) = head.strip_prefix(FILE_PART)?.split_once(':')?;
    Some(file(p, name, size.parse().ok()?))
}

/// A card that asks one question with options, of which one is chosen: answered with a press on an option.
pub fn pressable(card: &Card) -> bool {
    matches!(&card.spec, CardSpec::Question { questions } if questions.len() == 1 && !questions[0].secret && !questions[0].multiple && !questions[0].options.is_empty())
}

/// The letter an option goes by: A, B, C…; past Z, its number.
pub fn letter(i: usize) -> String {
    if i < 26 { char::from(b'A' + i as u8).to_string() } else { (i + 1).to_string() }
}

fn card(s: &Host, p: &Pal, card: &Card) -> El {
    let color = s.open_bot_id().and_then(|id| s.store.bots().iter().find(|b| b.id == id)).map_or(p.accent, bot_color);
    let waiting = card.state == CardState::Pending;
    // A card that waits on the person stands out in amber until it is answered.
    let amber = hex("#f59e0b");
    let mut body = col()
        .key(format!("card-{}", card.id))
        .w_full()
        .max_w(WIDTH)
        .px(20.0)
        .py(16.0)
        .gap(12.0)
        .radius(24.0)
        .border(1.0, if waiting && !matches!(card.spec, CardSpec::Status { .. }) { amber.alpha(0.4) } else { p.border })
        .fill(if waiting { amber.alpha(0.05) } else { p.layer1 });
    match &card.spec {
        CardSpec::Question { questions } => {
            for (n, q) in questions.iter().enumerate() {
                body = body.child(question(p, card, q, n, color, waiting));
            }
        }
        CardSpec::Form { title, fields, .. } => {
            let given = given(card);
            body = body.child(text(title.clone()).font(style(15.0, 500.0)).color(p.text).wrap());
            for f in fields {
                let value = given
                    .iter()
                    .find(|v| v.id == f.id)
                    .and_then(|v| v.values.first().cloned())
                    .or_else(|| f.value.clone());
                let star = if f.required { " *" } else { "" };
                body = body.child(
                    col()
                        .key(format!("field-{}", f.id))
                        .gap(2.0)
                        .child(text(format!("{}{star}", f.label)).font(style(13.0, 500.0)).color(p.muted))
                        .child(text(value.unwrap_or_else(|| "—".into())).font(style(15.0, 400.0)).color(p.text).wrap()),
                );
            }
            if waiting {
                body = body.child(hint(p, "Alanları yanıtınızda yazın."));
            }
        }
        CardSpec::Status { title, text: words, progress } => {
            let (mark, tint) = match progress {
                StatusProgress::Done => ("✓", p.success),
                StatusProgress::Failed => ("✗", p.danger),
                _ => ("…", p.muted),
            };
            body = body.child(
                row()
                    .key("status-head")
                    .gap(10.0)
                    .center_y()
                    .child(text(mark).font(style(15.0, 600.0)).color(tint))
                    .child(text(title.clone()).font(style(15.0, 500.0)).color(p.text).wrap()),
            );
            body = body.children(words.clone().map(|w| text(w).font(style(14.0, 400.0)).color(p.muted).wrap()));
        }
        CardSpec::Unknown => body = body.child(hint(p, "Bu uygulamanın gösteremediği bir kart.")),
    }
    if let Some(words) = card.answer.as_ref().and_then(|a| a.text.clone()).filter(|_| !is_secret(card)) {
        body = body.child(answer_row(p, "answer-text", badge_pen(p), &words));
    }
    match card.state {
        CardState::Skipped => body = body.child(hint(p, "Geçildi.")),
        CardState::Expired => body = body.child(hint(p, "Cevap gelmeden kapandı.")),
        CardState::Pending if !matches!(card.spec, CardSpec::Status { .. }) => {
            let id = card.id.clone();
            body = body.child(
                row().key("card-foot").w_full().mt(-8.0).center_y().child(spacer()).child(
                    button(p, &format!("card-skip-{}", card.id), "Geç", Variant::GhostMuted, None, true)
                        .on_press(move |s: &mut Host| s.skip_card(id.clone())),
                ),
            );
        }
        _ => {}
    }
    body
}

/// One question: its words, what it adds, and its options as lettered rows; once answered, only what was chosen.
fn question(p: &Pal, card: &Card, q: &CardQuestion, n: usize, color: Color, waiting: bool) -> El {
    let mut out = col().key(format!("q-{n}")).w_full().gap(8.0).child(
        text(q.question.clone())
            .font(style(15.0, if waiting { 500.0 } else { 400.0 }))
            .color(if waiting { p.text } else { p.muted })
            .wrap(),
    );
    if let Some(d) = &q.detail {
        out = out.child(text(d.clone()).font(style(14.0, 400.0)).color(p.muted).wrap());
    }
    let chosen: Vec<String> = given(card).into_iter().find(|v| v.id == q.id).map(|v| v.values).unwrap_or_default();
    let mut rows = col().key("options").w_full().gap(2.0);
    if q.secret {
        // A secret is never shown back; only that one was given.
        let words = match card.state {
            CardState::Answered => "Gizli cevap verildi",
            CardState::Pending => "Cevabı aşağıdaki alana yazın; mesaj olarak kaydedilmez.",
            _ => "",
        };
        if !words.is_empty() {
            rows = rows.child(answer_row(p, "secret", badge(p.layer3, icon(&KEY_ROUND, 14.0).color(p.muted)), words));
        }
    } else if card.state == CardState::Answered {
        for (i, v) in chosen.iter().enumerate() {
            let at = q.options.iter().position(|o| &o.id == v);
            let label = at.map_or(v.clone(), |i| q.options[i].label.clone());
            let mark = match at {
                Some(i) => letter_badge(p, i, &label, color),
                None => badge_pen(p),
            };
            rows = rows.child(answer_row(p, &format!("chosen-{i}"), mark, &label));
        }
    } else if waiting {
        let press = pressable(card);
        for (i, o) in q.options.iter().enumerate() {
            let mut line = row()
                .key(format!("option-{i}"))
                .w_full()
                .px(8.0)
                .py(6.0)
                .gap(12.0)
                .radius(16.0)
                .child(letter_badge(p, i, &o.label, color))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text(o.label.clone()).font(style(15.0, 400.0)).color(p.text).wrap())
                        .children(
                            o.description.clone().map(|d| text(d).font(style(13.0, 400.0)).color(p.muted).wrap()),
                        ),
                );
            if press {
                let (id, value) = (card.id.clone(), CardValue { id: q.id.clone(), values: vec![o.id.clone()] });
                line = line
                    .role("button")
                    .label(o.label.clone())
                    .hover(p.hover)
                    .on_press(move |s: &mut Host| s.answer_card(id.clone(), vec![value.clone()]));
            }
            rows = rows.child(line);
        }
        // Any other answer is written in the message field, which the server gives the card.
        rows = rows.child(
            row()
                .key("other")
                .role("button")
                .label("Başka bir cevap yaz")
                .w_full()
                .px(8.0)
                .py(6.0)
                .gap(12.0)
                .radius(16.0)
                .center_y()
                .hover(p.hover)
                .child(badge_pen(p))
                .child(text("Başka bir cevap yaz").font(style(15.0, 400.0)).color(p.muted))
                .on_press_tx(|_: &mut Host, tx: &mut Tx| tx.focus("prompt", false)),
        );
    }
    out.child(rows)
}

fn given(card: &Card) -> Vec<CardValue> {
    card.answer.as_ref().map(|a| a.values.clone()).unwrap_or_default()
}

fn is_secret(card: &Card) -> bool {
    matches!(&card.spec, CardSpec::Question { questions } if questions.iter().any(|q| q.secret))
}

/// A choice that declines (No, Cancel) reads quieter than the ones that go ahead.
fn refusal(label: &str) -> bool {
    // Its first word decides: "Hayır, gerek yok" declines as "Hayır" does.
    let first = label.trim().split([',', ' ', '.', '!']).next().unwrap_or_default().replace('İ', "i").to_lowercase();
    ["hayır", "iptal", "vazgeç", "reddet", "istemiyorum", "no", "cancel", "skip"].contains(&first.as_str())
}

fn badge(fill: Color, inner: El) -> El {
    el().w(24.0).h(24.0).radius(6.0).fill(fill).center().child(inner)
}

fn letter_badge(p: &Pal, i: usize, label: &str, color: Color) -> El {
    let quiet = refusal(label);
    badge(
        if quiet { p.layer3 } else { color },
        text(letter(i)).font(style(12.0, 500.0)).color(if quiet { p.muted } else { Color::WHITE }),
    )
}

fn badge_pen(p: &Pal) -> El {
    badge(p.layer3, icon(&PEN_LINE, 14.0).color(p.muted))
}

fn answer_row(p: &Pal, key: &str, mark: El, words: &str) -> El {
    row()
        .key(key.to_owned())
        .w_full()
        .px(8.0)
        .py(6.0)
        .gap(12.0)
        .child(mark)
        .child(text(words.to_owned()).font(style(15.0, 400.0)).color(p.text).wrap().grow(1.0).min_w(0.0))
}

fn hint(p: &Pal, words: &str) -> El {
    text(words.to_owned()).font(style(13.0, 400.0)).color(p.muted).wrap()
}

/// A file a bot sent: a tile tinted by its kind, its name and size.
fn file(p: &Pal, name: &str, size: u64) -> El {
    let (tint, quiet) = family(name);
    let tile_fill = if quiet { p.layer3 } else { tint.alpha(0.15) };
    let tile_ink = if quiet { p.muted } else { tint };
    row()
        .key(format!("file-{name}"))
        .w(288.0)
        .max_w(WIDTH)
        .px(12.0)
        .py(8.0)
        .gap(12.0)
        .radius(16.0)
        .center_y()
        .border(1.0, p.border)
        .fill(p.layer1)
        .child(el().w(36.0).h(36.0).radius(12.0).fill(tile_fill).center().child(icon(&FILE, 16.0).color(tile_ink)))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text(name.to_owned()).font(style(14.0, 500.0)).color(p.text).truncate())
                .child(text(file_size(size)).font(style(12.0, 400.0)).color(p.muted)),
        )
}

/// The tint of a file's kind, from its extension; `true` for kinds drawn in grey.
fn family(name: &str) -> (Color, bool) {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default();
    let tint = match ext.as_str() {
        "pdf" => "#ef4444",
        "doc" | "docx" | "odt" | "rtf" | "txt" | "md" => "#0ea5e9",
        "html" | "htm" | "css" => "#f97316",
        "rs" | "js" | "ts" | "py" | "swift" | "go" | "json" | "toml" | "yaml" | "yml" | "sh" => "#8b5cf6",
        "xls" | "xlsx" | "csv" | "ods" | "numbers" => "#10b981",
        "ppt" | "pptx" | "key" | "odp" => "#f59e0b",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "svg" => "#ec4899",
        _ => return (Color::WHITE, true),
    };
    (hex(tint), false)
}

pub fn file_size(size: u64) -> String {
    match size {
        s if s < 1024 => format!("{s} B"),
        s if s < 1024 * 1024 => format!("{} KB", s.div_ceil(1024)),
        s => format!("{:.1} MB", s as f64 / (1024.0 * 1024.0)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_part_keeps_a_name_with_colons() {
        let body = file_body("rapor: 2026.pdf", 2048);
        let head = body.strip_prefix(HOST_PART).unwrap().split('\n').next().unwrap();
        assert_eq!(head.strip_prefix(FILE_PART).unwrap().split_once(':'), Some(("2048", "rapor: 2026.pdf")));
    }

    #[test]
    fn options_go_by_letters_and_refusals_read_quieter() {
        assert_eq!((letter(0), letter(25), letter(26)), ("A".into(), "Z".into(), "27".into()));
        assert!(
            refusal("Hayır.")
                && refusal("İptal")
                && refusal("Hayır, gerek yok")
                && !refusal("Evet")
                && !refusal("Notlar")
        );
    }
}
