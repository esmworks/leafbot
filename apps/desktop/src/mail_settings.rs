//! Settings › Genel's mail card: the addresses, or `@domain`s, the person's bots mail from the person's own Gmail
//! without a card. Kept on the person, once for all their bots, as it says who may receive their mail. Each add or
//! remove is sent at once, as a permission is not something to leave half-saved.

use crate::botpage::input;
use crate::panels::Loaded;
use crate::settings::card;
use crate::text::t;
use crate::{Host, shell};
use rune::tok::type_;
use rune::{El, TextEdit, col, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

pub(crate) fn card_of(s: &Host, p: &Pal) -> Option<El> {
    let mail = s.settings.mail.as_ref()?;
    let mut list = col().key("mail-recipients").w_full().gap(0.0).radius(16.0).fill(shell::soft(p));
    for (i, entry) in mail.recipients.iter().enumerate() {
        let gone = entry.clone();
        list = list.child(
            row()
                .key(format!("mail-recipient-{i}"))
                .w_full()
                .min_h(44.0)
                .px(16.0)
                .py(6.0)
                .gap(12.0)
                .center_y()
                .child(text(entry.clone()).color(p.text).truncate().grow(1.0).min_w(0.0))
                .child(
                    button(p, &format!("mail-recipient-drop-{i}"), t!("general_mail_remove"), Variant::Neutral, None, true)
                        .on_press(move |s: &mut Host| s.change_mail_recipients(&gone, false)),
                ),
        );
    }
    if mail.recipients.is_empty() {
        list = list.child(row().key("mail-recipients-empty").w_full().px(16.0).py(12.0).child(text(t!("general_mail_none")).font(type_::LABEL).color(p.muted)));
    }
    let adding = row()
        .key("mail-recipient-add")
        .w_full()
        .gap(8.0)
        .items_start()
        .child(input(p, "mail-recipient", t!("general_mail_title"), t!("general_mail_placeholder"), &s.settings.mail_recipient, false, |s| &mut s.settings.mail_recipient).w(0.0).grow(1.0).min_w(0.0))
        .child(button(p, "mail-recipient-add-button", t!("general_mail_add"), Variant::Neutral, None, true).on_press(|s: &mut Host| {
            let written = s.settings.mail_recipient.text.clone();
            s.settings.mail_recipient = TextEdit::new("");
            s.change_mail_recipients(&written, true);
        }));
    Some(card(p, "general-mail", Some(t!("general_mail_title")), Some(t!("general_mail_hint").into()), vec![list, adding]))
}

/// The list once `entry` is added or taken off; none when nothing changes.
pub(crate) fn after(list: &[String], entry: &str, add: bool) -> Option<Vec<String>> {
    let entry = entry.trim().to_lowercase();
    let mut out = list.to_vec();
    if add {
        if entry.is_empty() || out.contains(&entry) {
            return None;
        }
        out.push(entry);
    } else {
        let before = out.len();
        out.retain(|e| *e != entry);
        if out.len() == before {
            return None;
        }
    }
    Some(out)
}

impl Host {
    pub(crate) fn load_mail_settings(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Mail(api.mail_settings().await?)) });
    }

    /// Adds `entry` to the list or takes it off, at once; the server's words answer one it cannot take.
    fn change_mail_recipients(&mut self, entry: &str, add: bool) {
        let Some(mail) = &self.settings.mail else { return };
        let Some(recipients) = after(&mail.recipients, entry, add) else { return };
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Mail(api.put_mail_settings(&protocol::MailSettings { recipients }).await?)) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_entry_is_added_once_and_taken_off_as_written() {
        let list = vec!["@example.com".to_owned()];
        assert_eq!(after(&list, " Ada@Example.com ", true), Some(vec!["@example.com".into(), "ada@example.com".into()]));
        assert_eq!(after(&list, "@EXAMPLE.com", true), None, "it is there already");
        assert_eq!(after(&list, "  ", true), None);
        assert_eq!(after(&list, "@example.com", false), Some(vec![]));
        assert_eq!(after(&list, "bob@example.com", false), None, "nothing to take off");
    }
}
