//! The Memory page's two settings that belong to the person: the embeddings model that lets a bot find a note by
//! what it means, and how often a bot goes over a chat to update its notes. The text of the notes goes to the
//! provider of that model, so it is empty (off) until the person writes one, and the page says so.

use crate::panels::Loaded;
use crate::settings::{card, choose, inline_field, item, label_at};
use crate::text::t;
use crate::Host;
use rune::{El, TextEdit};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// How a bot's review of a chat may be spaced, in the person's turns; 0 is never. The server holds the same list.
const REVIEW_CHOICES: [u32; 4] = [0, 10, 20, 40];

fn review_label(every: u32) -> String {
    if every == 0 { t!("settings_memory_review_off").to_owned() } else { t!("settings_memory_review_every", n = every) }
}

pub(crate) fn cards(s: &Host, p: &Pal) -> Vec<El> {
    let Some(memory) = &s.settings.memory else { return vec![] };
    let meaning = item(
        p,
        "memory-meaning",
        None,
        t!("settings_memory_meaning"),
        Some(t!("settings_memory_meaning_hint").into()),
        vec![
            inline_field(p, "memory-model", t!("settings_memory_meaning_placeholder"), &s.settings.embeddings, |s| &mut s.settings.embeddings, |s| s.save_embeddings()),
            button(p, "memory-model-save", t!("settings_save"), Variant::Neutral, None, true).on_press(|s: &mut Host| s.save_embeddings()),
        ],
    );
    let labels: Vec<String> = REVIEW_CHOICES.iter().map(|n| review_label(*n)).collect();
    let current = label_at(&labels.iter().map(String::as_str).collect::<Vec<_>>(), REVIEW_CHOICES.iter().position(|n| *n == memory.review_every).unwrap_or(2)).to_owned();
    let picked = labels.clone();
    let review = item(
        p,
        "memory-review",
        None,
        t!("settings_memory_review"),
        Some(t!("settings_memory_review_hint").into()),
        vec![choose(s, p, "memory-review-every", t!("settings_memory_review"), &labels, &current, move |s, chosen| {
            if let Some(at) = picked.iter().position(|l| l == chosen)
                && let Some(n) = REVIEW_CHOICES.get(at)
            {
                s.save_memory(None, Some(*n));
            }
        })],
    );
    vec![
        card(p, "memory-meaning-card", Some(t!("settings_memory_meaning_title")), None, vec![meaning]),
        card(p, "memory-review-card", Some(t!("settings_memory_review_title")), None, vec![review]),
    ]
}

impl Host {
    pub(crate) fn load_memory_settings(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Memory(api.memory_settings().await?)) });
    }

    pub(crate) fn save_embeddings(&mut self) {
        let model = self.settings.embeddings.text.trim().to_owned();
        self.settings.embeddings = TextEdit::new(&model);
        self.save_memory(Some(model), None);
    }

    /// Saves what changed; the server's words answer a model it cannot use.
    pub(crate) fn save_memory(&self, embeddings: Option<String>, review_every: Option<u32>) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Memory(api.edit_memory_settings(&protocol::EditMemorySettings { embeddings, review_every }).await?)) });
    }
}
