//! Links opened from outside the app: `leafbot://`, and `openrustbot://` from before the product was named Leaf Bot.
//! A chat's address opens that chat (the earlier Leaf Bot app's thread addresses too, as imported chats keep their
//! ids); a pairing link fills the form that adds its server. A link can come from any page or message, so it only
//! opens and fills: adding a server waits for the person to press Add.

use crate::Host;
use crate::chat_menu::chat_of_link;
use rune::{TextEdit, Tx};
use std::sync::OnceLock;

/// Brings the window forward; it may be closed while the app keeps running.
static FRONT: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

pub fn bring_forward_with(front: impl Fn() + Send + Sync + 'static) {
    let _ = FRONT.set(Box::new(front));
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Link<'a> {
    Chat(&'a str),
    Pair(&'a str),
}

pub(crate) fn read(url: &str) -> Option<Link<'_>> {
    let url = url.trim();
    if let Some(chat) = chat_of_link(url) {
        return Some(Link::Chat(chat));
    }
    protocol::account::PairCode::from_link(url).map(|_| Link::Pair(url))
}

impl Host {
    /// The system's hook: a link opened with this app.
    pub(crate) fn link_opened(&mut self, url: &str, _tx: &mut Tx) {
        if read(url).is_some()
            && let Some(front) = FRONT.get()
        {
            front();
        }
        self.open_outside_link(url);
    }

    pub(crate) fn open_outside_link(&mut self, url: &str) {
        match read(url) {
            // The link that started the app comes before the chats: it waits for them.
            Some(Link::Chat(chat)) if !self.chat_chosen => self.link_waiting = Some(chat.to_owned()),
            Some(Link::Chat(chat)) => {
                let chat = chat.to_owned();
                self.open_chat_link(&chat);
            }
            Some(Link::Pair(link)) => {
                let link = link.to_owned();
                self.open_settings();
                self.open_tab(crate::panels::Tab::Connection);
                self.open_server_form();
                self.settings.server_address = TextEdit::new(&link);
            }
            None => {}
        }
        self.rebuild();
    }

    /// The chats came: a chat a link named opens now.
    pub(crate) fn open_waiting_link(&mut self) {
        if let Some(chat) = self.link_waiting.take() {
            self.open_chat_link(&chat);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_from_outside_opens_a_chat_or_fills_the_pairing_form() {
        assert_eq!(read("leafbot://chat/c-1"), Some(Link::Chat("c-1")));
        assert_eq!(read(" leafbot://thread/t_2 "), Some(Link::Chat("t_2")));
        let pair = "leafbot://pair?url=https%3A%2F%2Fbot.example.com&code=AB-1";
        assert_eq!(read(pair), Some(Link::Pair(pair)));
        assert_eq!(read("openrustbot://pair?url=https%3A%2F%2Fbot.example.com&code=AB-1").map(|l| matches!(l, Link::Pair(_))), Some(true));
        // The earlier app's sign-in and app-window links are not this app's.
        assert_eq!(read("leafbot://connect?code=x"), None);
        assert_eq!(read("leafbot://app/a1"), None);
        assert_eq!(read("https://example.com/chat/c-1"), None);
    }
}
