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
    if let Some(endpoint) = current_for(&server) {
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
    let state = RUNTIME
        .spawn(async move {
            let tickets = std::sync::Arc::new(ServerTickets::new(account, &to, &key));
            let kept = keeper::keep(relay_url(), key, device, tickets, Default::default());
            let state = kept.watch();
            // The one before goes here, on this runtime, where its connection can close.
            let _before = KEPT.lock().unwrap().replace((to, kept));
            state
        })
        .await
        .map_err(|e| e.to_string())?;
    match keeper::first(state).await {
        Ok((base, token)) => Ok(Endpoint { base, key: token }),
        Err(trouble) => {
            close_for(&server);
            Err(trouble_text(&trouble))
        }
    }
}

/// Where the tunnel's requests go now, while it is up.
pub(crate) fn current() -> Option<Endpoint> {
    match KEPT.lock().unwrap().as_ref()?.1.state() {
        State::Up { base, token } => Some(Endpoint { base, key: token }),
        _ => None,
    }
}

fn current_for(server: &str) -> Option<Endpoint> {
    if KEPT.lock().unwrap().as_ref().is_some_and(|(s, _)| s == server) { current() } else { None }
}

/// Ends the tunnel; the window has moved to a server that does not need it.
pub(crate) fn close() {
    let taken = KEPT.lock().unwrap().take();
    if let Some(kept) = taken {
        RUNTIME.spawn(async move { drop(kept) });
    }
}

fn close_for(server: &str) {
    let mine = KEPT.lock().unwrap().as_ref().is_some_and(|(s, _)| s == server);
    if mine {
        close();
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
