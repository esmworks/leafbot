//! Settings' WhatsApp page: the person links a WhatsApp account by scanning the QR code with the phone, or by typing
//! the pairing code shown when they wrote the account's number. The QR code changes every minute or so, so the page
//! asks the server again while a link waits or a device connects.

use crate::Host;
use crate::panels::{Loaded, Screen, Tab};
use crate::settings::{card, empty, inline_field, item};
use crate::text::t;
use crate::ui::{Ask, YesFor};
use protocol::{LinkWhatsApp, WhatsAppState, WhatsAppStatus};
use rune::tok::type_;
use rune::{El, TextEdit, Tx, col, row, text};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// How often the page asks again while a link waits or a device connects, in seconds.
const ASK_EVERY: f64 = 2.0;

#[derive(Default)]
pub(crate) struct Form {
    pub(crate) status: Option<WhatsAppStatus>,
    /// The QR code drawn: what it holds, its side in modules and its dark modules, row by row.
    qr: Option<(String, usize, Vec<bool>)>,
    pub(crate) phone: TextEdit,
    busy: bool,
    /// When the page asks the server again, in the clock `poll` is given.
    next_ask: f64,
}

fn error_words(error: &str) -> String {
    match error {
        "expired" => t!("whatsapp_error_expired").into(),
        "loggedOut" => t!("whatsapp_error_logged_out").into(),
        "unreachable" => t!("whatsapp_error_unreachable").into(),
        "banned" => t!("whatsapp_error_banned").into(),
        "outdated" => t!("whatsapp_error_outdated").into(),
        "replaced" => t!("whatsapp_error_replaced").into(),
        other => t!("whatsapp_error_other", reason = other),
    }
}

fn state_words(s: &WhatsAppStatus) -> String {
    match s.state {
        WhatsAppState::Off => t!("whatsapp_state_off").into(),
        WhatsAppState::Linking => t!("whatsapp_state_linking").into(),
        WhatsAppState::Connecting => t!("whatsapp_state_connecting").into(),
        WhatsAppState::Connected => match (&s.number, &s.name) {
            (Some(number), Some(name)) => t!("whatsapp_linked_named", number = number, name = name),
            (Some(number), None) => t!("whatsapp_linked", number = number),
            _ => t!("whatsapp_state_connected").into(),
        },
        WhatsAppState::Error => s.error.as_deref().map_or_else(|| t!("whatsapp_state_error").into(), error_words),
    }
}

pub(crate) fn section(s: &Host, p: &Pal) -> Vec<El> {
    let f = &s.settings.whatsapp;
    let Some(status) = &f.status else { return vec![card(p, "whatsapp-card", None, None, vec![empty(p, "whatsapp-wait", t!("settings_loading"))])] };
    let mut rows = Vec::new();
    let mut controls = Vec::new();
    if status.state != WhatsAppState::Linking {
        let label = if status.state == WhatsAppState::Off { t!("whatsapp_link") } else { t!("whatsapp_relink") };
        controls.push(button(p, "whatsapp-link", label, Variant::Submit, None, !f.busy).on_press(|s: &mut Host| s.link_whatsapp()));
    }
    if status.state != WhatsAppState::Off {
        controls.push(button(p, "whatsapp-unlink", t!("whatsapp_unlink"), Variant::GhostMuted, None, !f.busy).on_press(|s: &mut Host| {
            s.asking = Some(Ask::Yes {
                title: t!("whatsapp_unlink_title").into(),
                words: t!("whatsapp_unlink_words").into(),
                yes: t!("whatsapp_unlink"),
                then: YesFor::UnlinkWhatsApp,
            });
        }));
    }
    rows.push(item(p, "whatsapp-state", None, state_words(status), None, controls));
    if status.state == WhatsAppState::Linking {
        let mut waiting = col().key("whatsapp-linking").w_full().px(16.0).py(12.0).gap(12.0);
        match &f.qr {
            // In a row, so the code keeps its own width instead of stretching across the card.
            Some((_, width, dark)) => waiting = waiting.child(row().key("whatsapp-qr").child(crate::panels::qr(*width, dark))),
            None => waiting = waiting.child(text(t!("whatsapp_qr_waiting")).color(p.muted)),
        }
        waiting = waiting.child(text(t!("whatsapp_scan")).color(p.muted).wrap());
        if let Some(code) = &status.pair_code {
            waiting = waiting.child(text(t!("whatsapp_pair_code", code = spaced(code))).color(p.text).wrap());
        }
        rows.push(waiting);
    } else if status.state != WhatsAppState::Connected {
        rows.push(item(
            p,
            "whatsapp-phone",
            None,
            t!("whatsapp_phone_label"),
            Some(t!("whatsapp_phone_hint").into()),
            vec![inline_field(p, "whatsapp-phone", "+90 532 123 45 67", &f.phone, |s| &mut s.settings.whatsapp.phone, |s| s.link_whatsapp())],
        ));
    }
    let intro = card(p, "whatsapp-card", None, Some(t!("whatsapp_intro").into()), rows);
    let risk = el_note(p, t!("whatsapp_risk"));
    vec![intro, risk]
}

/// A pairing code as the phone shows its boxes: two groups of four.
fn spaced(code: &str) -> String {
    if code.chars().count() == 8 && code.is_ascii() { format!("{}-{}", &code[..4], &code[4..]) } else { code.to_owned() }
}

fn el_note(p: &Pal, words: &str) -> El {
    text(words.to_owned()).key("whatsapp-risk").font(type_::LABEL).color(p.muted).wrap()
}

impl Host {
    pub(crate) fn load_whatsapp(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::WhatsApp(api.whatsapp().await?)) });
    }

    pub(crate) fn whatsapp_loaded(&mut self, status: WhatsAppStatus) {
        let f = &mut self.settings.whatsapp;
        f.busy = false;
        // The code is drawn again only when it changed.
        f.qr = match status.qr.as_deref() {
            Some(code) if f.qr.as_ref().is_some_and(|(drawn, _, _)| drawn == code) => f.qr.take(),
            Some(code) => qrcode::QrCode::new(code.as_bytes()).ok().map(|q| (code.to_owned(), q.width(), q.to_colors().into_iter().map(|c| c == qrcode::Color::Dark).collect())),
            None => None,
        };
        f.status = Some(status);
    }

    pub(crate) fn link_whatsapp(&mut self) {
        let f = &mut self.settings.whatsapp;
        let phone = Some(f.phone.text.trim().to_owned()).filter(|p| !p.is_empty());
        f.busy = true;
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.link_whatsapp(&LinkWhatsApp { phone }).await {
                Ok(status) => Loaded::WhatsApp(status),
                Err(e) => Loaded::WhatsAppFailed(format!("{e:#}")),
            })
        });
    }

    pub(crate) fn unlink_whatsapp(&mut self) {
        self.settings.whatsapp.busy = true;
        let api = self.api.clone();
        self.job(async move {
            Ok(match api.unlink_whatsapp().await {
                Ok(status) => Loaded::WhatsApp(status),
                Err(e) => Loaded::WhatsAppFailed(format!("{e:#}")),
            })
        });
    }

    /// A link or an unlink the server refused: the buttons work again and the reason is shown.
    pub(crate) fn whatsapp_failed(&mut self, why: String) {
        self.settings.whatsapp.busy = false;
        self.said = Some(t!("panels_failed", error = why));
    }

    /// Asks the server again while the page shows a link waiting or a device connecting.
    pub(crate) fn whatsapp_poll(&mut self, now: f64, tx: &mut Tx) -> bool {
        if self.screen != Screen::Settings || self.settings.tab != Tab::WhatsApp {
            return false;
        }
        let f = &mut self.settings.whatsapp;
        let moving = f.status.as_ref().is_some_and(|s| matches!(s.state, WhatsAppState::Linking | WhatsAppState::Connecting));
        if !moving || f.busy {
            return false;
        }
        if now >= f.next_ask {
            f.next_ask = now + ASK_EVERY;
            self.load_whatsapp();
        }
        tx.wake_at(self.settings.whatsapp.next_ask);
        false
    }
}
