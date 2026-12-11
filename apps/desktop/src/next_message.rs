//! The message the person is likely to send next, asked of the server after a bot's reply in the chat open here when
//! the person turned it on in Settings › General (each is a model call counted in the bot's usage). It shows faded in
//! the empty message box and Tab puts it there; it is never sent by itself.

use rune::{Key, KeyEvent, Tx};

use crate::text::t;
use crate::{Host, Incoming};

impl Host {
    /// A message of `chat` arrived: after a bot's finished reply, its last, a suggestion is asked for once; the
    /// person's own message lets go of the one shown.
    pub(crate) fn next_after(&mut self, message: &protocol::ChatMessage) {
        let from_bot = matches!(message.author, protocol::Author::Bot { .. });
        if !from_bot {
            if self.next.as_ref().is_some_and(|(c, _)| *c == message.chat) {
                self.next = None;
            }
            return;
        }
        let last = self.store.messages(&message.chat).last().is_some_and(|m| m.id == message.id);
        if !self.prefs.suggest_next
            || self.first_catch_up.is_some()
            || message.status != protocol::MessageStatus::Done
            || self.chat.as_deref() != Some(message.chat.as_str())
            || !last
            || self.next_asked.as_deref() == Some(message.id.as_str())
        {
            return;
        }
        self.next_asked = Some(message.id.clone());
        self.next = None;
        let (api, chat) = (self.api.clone(), message.chat.clone());
        self.spawn(async move { api.next_message(&chat).await.ok().and_then(|n| n.text).map(|text| Incoming::NextMessage { chat, text }) });
    }

    /// The suggestion shown now: for the chat open here, while nothing is written and no secret is asked for.
    pub(crate) fn next_shown(&self) -> Option<&str> {
        let (chat, text) = self.next.as_ref()?;
        (self.chat.as_deref() == Some(chat.as_str()) && self.edit.text.is_empty() && !self.edit.is_secure()).then_some(text.as_str())
    }

    /// The faded words in the empty message box.
    pub(crate) fn next_placeholder(&self) -> Option<String> {
        self.next_shown().map(|text| t!("next_message_shown", text = text))
    }

    /// Tab in the empty message box puts the suggestion there, to send or change.
    pub(crate) fn next_key(&mut self, ev: &KeyEvent, tx: &mut Tx) -> bool {
        if ev.key != Key::Tab || ev.mods.shift || ev.mods.cmd || ev.mods.ctrl || ev.mods.alt {
            return false;
        }
        let Some(text) = self.next_shown().map(str::to_owned) else { return false };
        self.edit.replace_text(text);
        self.next = None;
        tx.instant();
        true
    }
}
