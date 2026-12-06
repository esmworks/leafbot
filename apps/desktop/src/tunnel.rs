//! The tunnel to the server open through leafbot.app. It runs on a runtime of its own: a window's runtime goes when
//! the window moves to another server, and the tunnel has to outlive the move that opens it. The window's feed asks
//! [`current`] where the server is after each lost connection, so a tunnel made again, on another port or with
//! another session, is followed as a local server started again is.

use std::sync::{LazyLock, Mutex};

use client::Endpoint;
use relay::account::ServerTickets;
use relay::keeper::{self, Kept, State, Trouble};
use relay::proof::Denial;

use crate::text::t;

static RUNTIME: LazyLock<tokio::runtime::Runtime> =
    LazyLock::new(|| tokio::runtime::Builder::new_multi_thread().worker_threads(2).thread_name("tunnel").enable_all().build().expect("a runtime"));

/// The tunnel kept now, and the account server it goes to.
static KEPT: Mutex<Option<(String, Kept)>> = Mutex::new(None);

/// The relay; `OPENRUSTBOT_RELAY_URL` points a development build at another.
fn relay_url() -> String {
    std::env::var("OPENRUSTBOT_RELAY_URL").unwrap_or_else(|_| relay::signal::DEFAULT_RELAY.to_owned())
}

/// Opens a tunnel to the account's server `server`, or takes the one already up to it; where requests go once it
/// is up, or why it is not, in words for the person.
pub(crate) async fn open(server: String) -> Result<Endpoint, String> {
    if let Some(endpoint) = current(&server) {
        return Ok(endpoint);
    }
    let mut saved = crate::leafbot::saved();
    if saved.signed_in().is_none() {
        return Err(t!("leafbot_not_signed_in").into());
    }
    let had_key = saved.device_key.is_some();
    let key = saved.key();
    if !had_key {
        let made = key.to_bytes();
        crate::leafbot::update(|s| s.device_key = Some(made)).map_err(|e| t!("leafbot_unsaved", error = e))?;
    }
    let account = saved.account().map_err(|e| t!("leafbot_unreachable", why = format!("{e:#}")))?;
    let device = crate::servers::device_name();
    let to = server.clone();
    // The new tunnel is held aside until it is up: the window stays on the server it shows until then, and that
    // server's tunnel with it, also when this one fails.
    let kept = RUNTIME
        .spawn(async move {
            let tickets = std::sync::Arc::new(ServerTickets::new(account, &to, &key));
            keeper::keep(relay_url(), key, device, tickets, Default::default())
        })
        .await
        .map_err(|e| e.to_string())?;
    let first = keeper::first(kept.watch()).await;
    let up = first.is_ok();
    RUNTIME.spawn(async move {
        // What goes, the one before or the one that failed, goes here, on this runtime, where its connection can close.
        let _gone = match up {
            true => KEPT.lock().unwrap().replace((server, kept)).map(|(_, k)| k),
            false => Some(kept),
        };
    });
    match first {
        Ok((base, token)) => Ok(Endpoint { base, key: token }),
        Err(trouble) => Err(trouble_text(&trouble)),
    }
}

/// Where requests to the account's server `server` go now, while its tunnel is up.
pub(crate) fn current(server: &str) -> Option<Endpoint> {
    let kept = KEPT.lock().unwrap();
    let (to, kept) = kept.as_ref()?;
    match kept.state() {
        State::Up { base, token } if to == server => Some(Endpoint { base, key: token }),
        _ => None,
    }
}

/// Ends the tunnel; the window has moved to a server that does not need it.
pub(crate) fn close() {
    let taken = KEPT.lock().unwrap().take();
    if let Some(kept) = taken {
        RUNTIME.spawn(async move { drop(kept) });
    }
}

/// Why there is no tunnel, in words for the person.
pub(crate) fn trouble_text(trouble: &Trouble) -> String {
    match trouble {
        Trouble::Offline => t!("leafbot_trouble_offline").into(),
        Trouble::Denied(Denial::Ticket) => t!("leafbot_trouble_ticket").into(),
        Trouble::Denied(Denial::Proof) => t!("leafbot_trouble_proof").into(),
        Trouble::Denied(Denial::Access | Denial::Revoked) => t!("leafbot_trouble_access").into(),
        Trouble::Denied(Denial::Expired) => t!("leafbot_trouble_expired").into(),
        Trouble::Denied(Denial::Busy) => t!("leafbot_trouble_busy").into(),
        Trouble::NotTheServer => t!("leafbot_trouble_not_the_server").into(),
        Trouble::Silent => t!("leafbot_trouble_silent").into(),
        Trouble::SignedOut => t!("leafbot_trouble_signed_out").into(),
        Trouble::NoAccess => t!("leafbot_trouble_no_access").into(),
        Trouble::Failed(why) => why.clone(),
    }
}
