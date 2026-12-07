//! Settings › Kasa's website sign-ins: the logins bots sign in with, typed by the server into the site's own page. A
//! password and an authenticator secret are typed here once and go to the server; nothing shows them again.

use crate::panels::{self, Loaded};
use crate::settings::{card, empty, item, tag};
use crate::text::t;
use crate::ui::{Ask, YesFor};
use crate::Host;
use rune::{El, TextEdit, col, row, spacer};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

#[derive(Default)]
pub struct Logins {
    pub list: Option<protocol::VaultLogins>,
    pub form: bool,
    /// The login being changed: its site and username stay, the rest is given anew or kept.
    pub editing: Option<protocol::VaultLogin>,
    pub site: TextEdit,
    pub username: TextEdit,
    pub password: TextEdit,
    pub totp: TextEdit,
    pub note: TextEdit,
    pub remove_totp: bool,
}

fn opt(t: &TextEdit) -> Option<String> {
    Some(t.text.trim().to_owned()).filter(|v| !v.is_empty())
}

pub fn view(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings.connect.logins;
    let Some(list) = &f.list else { return vec![] };
    let mut rows: Vec<El> = list
        .logins
        .iter()
        .map(|l| {
            let mut hint = l.username.clone();
            if let Some(n) = &l.note {
                hint.push_str(&format!(" · {n}"));
            }
            let (id, site, chosen) = (l.id.clone(), l.site.clone(), l.clone());
            let mut controls = vec![];
            if l.has_totp {
                controls.push(tag(p, &format!("login-totp-{}", l.id), t!("logins_has_totp")));
            }
            controls.push(button(p, &format!("login-edit-{}", l.id), t!("logins_edit"), Variant::Ghost, None, true).on_press(move |s: &mut Host| open_form(s, Some(chosen.clone()))));
            controls.push(button(p, &format!("login-del-{}", l.id), t!("logins_remove"), Variant::GhostMuted, None, true).on_press(move |s: &mut Host| {
                s.asking = Some(Ask::Yes {
                    title: t!("logins_remove_title").into(),
                    words: t!("logins_remove_words", site = site),
                    yes: t!("logins_remove"),
                    then: YesFor::DeleteVaultLogin(id.clone()),
                });
            }));
            item(p, &format!("login-{}", l.id), None, l.site.clone(), Some(hint), controls)
        })
        .collect();
    if rows.is_empty() {
        rows.push(empty(p, "logins-none", t!("logins_none")));
    }
    let mut out = vec![card(p, "logins", Some(t!("logins_title")), Some(t!("logins_hint").into()), rows)];
    let form = if f.form {
        let mut form = col().key("login-form").w_full().px(16.0).py(16.0).gap(8.0);
        match &f.editing {
            Some(l) => form = form.child(item(p, "login-editing", None, l.site.clone(), Some(l.username.clone()), vec![])),
            None => {
                form = form
                    .child(panels::field(p, "login-site", t!("logins_site"), &f.site, false, |s| &mut s.settings.connect.logins.site))
                    .child(panels::field(p, "login-username", t!("logins_username"), &f.username, false, |s| &mut s.settings.connect.logins.username));
            }
        }
        let password = if f.editing.is_some() { t!("logins_password_keep") } else { t!("logins_password") };
        form = form
            .child(panels::field(p, "login-password", password, &f.password, false, |s| &mut s.settings.connect.logins.password))
            .child(panels::field(p, "login-totp", t!("logins_totp"), &f.totp, false, |s| &mut s.settings.connect.logins.totp));
        if f.editing.as_ref().is_some_and(|l| l.has_totp) {
            let on = f.remove_totp;
            form = form.child(
                row().key("login-totp-remove").gap(8.0).child(
                    button(p, "login-totp-remove-btn", t!("logins_remove_totp"), if on { Variant::Neutral } else { Variant::Ghost }, None, true)
                        .on_press(|s: &mut Host| s.settings.connect.logins.remove_totp = !s.settings.connect.logins.remove_totp),
                ),
            );
        }
        form.child(panels::field(p, "login-note", t!("logins_note"), &f.note, false, |s| &mut s.settings.connect.logins.note)).child(
            row()
                .key("login-actions")
                .w_full()
                .gap(8.0)
                .child(spacer())
                .child(button(p, "login-actions-cancel", t!("connect_cancel"), Variant::Ghost, None, true).on_press(|s: &mut Host| s.settings.connect.logins.form = false))
                .child(button(p, "login-actions-save", t!("connect_save"), Variant::Submit, None, true).on_press(Host::save_vault_login)),
        )
    } else {
        item(
            p,
            "login-add",
            None,
            t!("logins_new"),
            None,
            vec![button(p, "login-add-open", t!("logins_add"), Variant::Neutral, None, true).on_press(|s: &mut Host| open_form(s, None))],
        )
    };
    out.push(card(p, "login-new", None, None, vec![form]));
    out
}

pub(crate) fn open_form(s: &mut Host, editing: Option<protocol::VaultLogin>) {
    let f = &mut s.settings.connect.logins;
    f.form = true;
    f.remove_totp = false;
    f.site = TextEdit::new("");
    f.username = TextEdit::new("");
    f.note = TextEdit::new(editing.as_ref().and_then(|l| l.note.clone()).unwrap_or_default());
    f.password = TextEdit::new("").secure();
    f.totp = TextEdit::new("").secure();
    f.editing = editing;
}

impl Host {
    pub(crate) fn load_vault_logins(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::VaultLogins(api.vault_logins().await?)) });
    }

    fn save_vault_login(&mut self) {
        let f = &mut self.settings.connect.logins;
        let (site, username) = match &f.editing {
            Some(l) => (l.site.clone(), l.username.clone()),
            None => (f.site.text.trim().to_owned(), f.username.text.trim().to_owned()),
        };
        let new = protocol::NewVaultLogin {
            site,
            username,
            password: Some(f.password.text.clone()).filter(|p| !p.is_empty()),
            totp: opt(&f.totp),
            remove_totp: f.remove_totp,
            note: opt(&f.note),
        };
        let api = self.api.clone();
        self.job(async move {
            api.new_vault_login(&new).await?;
            Ok(Loaded::VaultLoginSaved(api.vault_logins().await?))
        });
    }

    pub(crate) fn delete_vault_login(&self, id: String) {
        let api = self.api.clone();
        self.job(async move {
            api.delete_vault_login(&id).await?;
            Ok(Loaded::VaultLogins(api.vault_logins().await?))
        });
    }

    /// The list after a login was kept: the form closes and what was typed is dropped.
    pub(crate) fn vault_login_saved(&mut self, list: protocol::VaultLogins) {
        let f = &mut self.settings.connect.logins;
        f.list = Some(list);
        f.form = false;
        f.editing = None;
        f.password = TextEdit::new("").secure();
        f.totp = TextEdit::new("").secure();
    }
}
