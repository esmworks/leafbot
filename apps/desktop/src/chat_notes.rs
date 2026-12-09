//! Problems that belong to one chat: a message that did not go, a command that failed there, a file that could not be
//! attached. They show under that chat only, and go once the person writes in it again, since a new message is their
//! answer to it. The connection's notes stay in the notes every chat shows, as they concern all of them; a problem
//! kept there would follow the person into every chat and never leave.

use crate::Host;
use crate::text::t;
use std::collections::HashMap;

/// The notes of each chat, by its id.
#[derive(Default)]
pub(crate) struct ChatNotes(HashMap<String, Vec<String>>);

impl ChatNotes {
    /// Notes `words` under `chat`, once: the same problem twice in a row is one line.
    pub(crate) fn push(&mut self, chat: &str, words: String) {
        let notes = self.0.entry(chat.to_owned()).or_default();
        if notes.last() != Some(&words) {
            notes.push(words);
        }
    }

    pub(crate) fn clear(&mut self, chat: &str) {
        self.0.remove(chat);
    }

    pub(crate) fn of(&self, chat: &str) -> &[String] {
        self.0.get(chat).map_or(&[], Vec::as_slice)
    }
}

impl Host {
    /// A problem in the chat on screen; with none open, it is every chat's.
    pub(crate) fn note_here(&mut self, words: String) {
        match self.chat.clone() {
            Some(chat) => self.chat_notes.push(&chat, words),
            None => self.notes.push(words),
        }
    }

    /// A message did not reach the server: its copy leaves the chat, the reason shows under that chat alone, and the
    /// words go back to the composer when it is that chat's and empty, so they are not lost.
    pub(crate) fn send_failed(&mut self, chat: &str, nonce: &str, words: String, error: &str) {
        self.store.drop_pending(nonce);
        self.chat_notes.push(chat, t!("main_send_failed", why = error));
        if self.edit.text.trim().is_empty() {
            self.rewound(chat, words);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ChatNotes;

    #[test]
    fn a_note_stays_with_its_chat_and_goes_with_the_next_message() {
        let mut notes = ChatNotes::default();
        notes.push("a", "lost".into());
        notes.push("a", "lost".into());
        assert_eq!(notes.of("a"), ["lost".to_owned()]);
        assert!(notes.of("b").is_empty());
        notes.clear("a");
        assert!(notes.of("a").is_empty());
    }
}
