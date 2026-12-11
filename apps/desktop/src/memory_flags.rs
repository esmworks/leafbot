//! Settings › Memory's missing knowledge: what the person's bots needed during a task but could not find in their
//! notes, or saw contradicted. Answering one writes the answer as a note the bot reads from then on (for a note
//! flagged as wrong, that note's new words); one nobody needs is dismissed.

use crate::Host;
use crate::panels::Loaded;
use crate::settings::{inline_field, item};
use crate::text::{plural, t};
use protocol::MemoryFlag;
use rune::{El, TextEdit, row};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

pub(crate) fn load(s: &Host) {
    let api = s.api.clone();
    // An older server has no such list; nothing is shown then.
    s.job(async move { Ok(api.memory_flags().await.map(Loaded::MemoryFlags).unwrap_or(Loaded::Done)) });
}

fn hint(f: &MemoryFlag) -> String {
    let mut parts = vec![if f.kind == "wrong" { t!("memory_flag_wrong").to_owned() } else { t!("memory_flag_missing").to_owned() }, f.bot_name.clone()];
    if f.times > 1 {
        parts.push(plural!("memory_flag_times", f.times));
    }
    if let Some(n) = &f.note_text {
        parts.push(t!("memory_flag_note", text = n));
    }
    if let Some(seen) = &f.seen {
        parts.push(t!("memory_flag_seen", text = seen));
    }
    if let Some(src) = &f.source {
        parts.push(src.clone());
    }
    parts.join(" · ")
}

pub(crate) fn card(s: &Host, p: &Pal) -> Option<El> {
    let flags = s.settings.memory_flags.as_ref()?;
    if flags.flags.is_empty() {
        return None;
    }
    let mut rows = vec![];
    for f in &flags.flags {
        let (answer_id, dismiss_id) = (f.id.clone(), f.id.clone());
        let answer = button(p, &format!("memory-flag-answer-{}", f.id), t!("memory_flag_answer"), Variant::Neutral, None, true).on_press(move |s: &mut Host| {
            s.settings.flag_answering = Some(answer_id.clone());
            s.settings.flag_answer = TextEdit::new("");
        });
        let dismiss = button(p, &format!("memory-flag-dismiss-{}", f.id), t!("memory_flag_dismiss"), Variant::Ghost, None, true).on_press(move |s: &mut Host| s.dismiss_memory_flag(dismiss_id.clone()));
        rows.push(item(p, &format!("memory-flag-{}", f.id), None, f.about.clone(), Some(hint(f)), vec![answer, dismiss]));
        if s.settings.flag_answering.as_deref() == Some(f.id.as_str()) {
            let save = button(p, &format!("memory-flag-save-{}", f.id), t!("memory_flag_save"), Variant::Submit, None, true).on_press(|s: &mut Host| s.answer_memory_flag());
            rows.push(
                row()
                    .key(format!("memory-flag-writing-{}", f.id))
                    .w_full()
                    .min_h(56.0)
                    .px(16.0)
                    .py(12.0)
                    .gap(12.0)
                    .center_y()
                    .child(inline_field(p, "memory-flag-field", t!("memory_flag_placeholder"), &s.settings.flag_answer, |s| &mut s.settings.flag_answer, |s| s.answer_memory_flag()))
                    .child(save),
            );
        }
    }
    Some(crate::settings::card(p, "memory-flags", Some(t!("memory_flags_title")), Some(t!("memory_flags_hint").into()), rows))
}

impl Host {
    fn answer_memory_flag(&mut self) {
        let Some(id) = self.settings.flag_answering.clone() else { return };
        let text = self.settings.flag_answer.text.trim().to_owned();
        if text.is_empty() {
            return;
        }
        self.settings.flag_answering = None;
        self.settings.flag_answer = TextEdit::new("");
        let api = self.api.clone();
        self.act(async move {
            api.answer_memory_flag(&id, &text).await?;
            Ok(Loaded::MemoryFlags(api.memory_flags().await?))
        });
        self.load_notes(None);
    }

    fn dismiss_memory_flag(&mut self, id: String) {
        let api = self.api.clone();
        self.act(async move {
            api.dismiss_memory_flag(&id).await?;
            Ok(Loaded::MemoryFlags(api.memory_flags().await?))
        });
    }
}
