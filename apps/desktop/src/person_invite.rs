//! Settings › Kişiler: an invite for someone the server has but who has no account, such as a person brought from a
//! backup of the earlier app. An invite from the account's own page would make a new, empty person when accepted; this
//! one names the person, so they keep their bots and chats and show among the account's people.

use crate::Host;
use crate::panels::{self, Loaded};
use crate::text::t;
use protocol::PersonInfo;
use protocol::account::{NewInvite, Role};
use rune::{El, TextEdit, col, row, spacer, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

#[derive(Default)]
pub struct Form {
    /// The person whose invite is being written.
    pub open: Option<String>,
    pub email: TextEdit,
    pub busy: bool,
    /// The people whose invite went out while this page was open.
    pub sent: Vec<String>,
    pub error: Option<String>,
}

/// Whether the person may be invited to the account, and by whoever looks: someone without an account who is not
/// the owner, by the owner or an admin.
pub fn invitable(s: &Host, x: &PersonInfo) -> bool {
    let me = s.me.as_ref().map(|m| m.id.as_str());
    let my_role = s.people.iter().find(|p| Some(p.id.as_str()) == me).map(|p| p.role);
    let may = matches!(my_role, Some(Role::Owner | Role::Admin)) && (x.role != Role::Admin || my_role == Some(Role::Owner));
    may && Some(x.id.as_str()) != me && x.role != Role::Owner && x.linked != Some(true)
}

/// The control on the person's row.
pub fn control(s: &Host, p: &Pal, x: &PersonInfo) -> Option<El> {
    if !invitable(s, x) {
        return None;
    }
    let f = &s.settings.invite;
    if f.sent.contains(&x.id) {
        return Some(text(t!("settings_people_invite_sent").to_owned()).color(p.muted));
    }
    if f.open.as_deref() == Some(x.id.as_str()) {
        return None;
    }
    let id = x.id.clone();
    Some(button(p, &format!("person-invite-{}", x.id), t!("settings_people_invite_button"), Variant::Neutral, None, !f.busy).on_press(move |s: &mut Host| {
        let f = &mut s.settings.invite;
        f.open = Some(id.clone());
        f.email = TextEdit::new("");
        f.error = None;
    }))
}

/// The form under the person's row, while it is open.
pub fn form(s: &Host, p: &Pal, x: &PersonInfo) -> Option<El> {
    let f = &s.settings.invite;
    if f.open.as_deref() != Some(x.id.as_str()) || !invitable(s, x) {
        return None;
    }
    let ready = !f.busy && f.email.text.trim().contains('@');
    let mut out = col()
        .key(format!("person-invite-form-{}", x.id))
        .w_full()
        .px(16.0)
        .py(12.0)
        .gap(8.0)
        .child(panels::faint(p, t!("settings_people_invite_hint", name = x.name.clone())))
        .child(panels::field(p, "person-invite-email", t!("settings_people_invite_email"), &f.email, false, |s| &mut s.settings.invite.email));
    if let Some(e) = &f.error {
        out = out.child(text(e.clone()).color(p.danger).wrap());
    }
    Some(
        out.child(
            row()
                .key("person-invite-actions")
                .w_full()
                .gap(8.0)
                .child(spacer())
                .child(button(p, "person-invite-cancel", t!("settings_people_invite_cancel"), Variant::Ghost, None, !f.busy).on_press(|s: &mut Host| {
                    s.settings.invite.open = None;
                    s.settings.invite.error = None;
                }))
                .child(button(p, "person-invite-send", t!("settings_people_invite_send"), Variant::Submit, None, ready).on_press(Host::send_person_invite)),
        ),
    )
}

impl Host {
    fn send_person_invite(&mut self) {
        let f = &mut self.settings.invite;
        let Some(person) = f.open.clone() else { return };
        let email = f.email.text.trim().to_owned();
        if f.busy || !email.contains('@') {
            return;
        }
        // The server takes the person's role on this server, whatever is sent.
        let role = self.people.iter().find(|x| x.id == person).map_or(Role::Member, |x| x.role);
        f.busy = true;
        f.error = None;
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.invite(&NewInvite { email, role, person: Some(person.clone()) }).await {
                Ok(_) => Loaded::PersonInvited(person),
                Err(e) => Loaded::PersonInviteFailed(format!("{e:#}")),
            })
        });
    }

    pub(crate) fn person_invited(&mut self, person: String) {
        let f = &mut self.settings.invite;
        f.busy = false;
        f.open = None;
        f.sent.push(person);
    }

    pub(crate) fn person_invite_failed(&mut self, why: String) {
        let f = &mut self.settings.invite;
        f.busy = false;
        f.error = Some(why);
    }
}
