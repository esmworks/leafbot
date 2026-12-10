//! This computer's own server on the leafbot.app account. Once the app is signed in there, the server it runs here
//! is linked to the account with an install code the app asks for, as the person would link a server they set up
//! elsewhere: the account then lists it beside their other servers, their other devices reach it through the relay,
//! and the account's owner becomes its owner. The person signed in to the app already, so nothing is asked of them.
//!
//! It is tried at most once for each sign-in while the app runs: a server the owner unlinked in Settings stays so
//! until the app starts again, and an account out of reach is not asked on every reconnect. A server linked already,
//! to leafbot.app or to an account service of its own, is left as it is.

use std::sync::Mutex;

use client::Api;
use relay::account::{Account, DEFAULT_ACCOUNT};

use crate::leafbot::{self, Event};
use crate::panels::Loaded;
use crate::servers::{self, Open};
use crate::{Host, Incoming};

/// The sign-in last tried: a later sign-in (another account, or the same one again) tries once more.
static TRIED: Mutex<Option<String>> = Mutex::new(None);

/// How this computer's server stands on the account, as far as this run of the app knows.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) enum Here {
    #[default]
    Unknown,
    /// Its id at the account, which the account's list shows as this computer.
    Linked(String),
    /// Why it could not be linked, in words for the person.
    Failed(String),
}

static HERE: Mutex<Here> = Mutex::new(Here::Unknown);

pub(crate) fn here() -> Here {
    HERE.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
}

/// Whether the account's server `id` is one the earlier Leaf Bot app runs. This app's servers make their ids as
/// UUIDv7, that app's as UUIDv4; the two speak different tunnels, so this app cannot open one of that app's.
pub(crate) fn earlier_app(id: &str) -> bool {
    uuid::Uuid::parse_str(id).map(|u| u.get_version_num() != 7).unwrap_or(false)
}

impl Host {
    /// Links this computer's server to the account the app is signed in to, when the window shows that server and it
    /// is linked to none.
    pub(crate) fn leafbot_link_here(&mut self) {
        if self.open != Open::Here || rune::is_headless() {
            return;
        }
        // A run on a scratch data folder keeps the sign-in of the person's own app (`leafbot::file`): it would put a
        // new server on their real account each time. It links only to an account service of its own.
        if crate::local_data_dir() != client::local::default_data_dir() && leafbot::account_url() == DEFAULT_ACCOUNT {
            return;
        }
        let saved = leafbot::saved();
        let Some(token) = saved.token.clone().filter(|_| saved.signed_in().is_some()) else { return };
        {
            let mut tried = TRIED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if tried.as_deref() == Some(token.as_str()) {
                return;
            }
            *tried = Some(token);
        }
        let Ok(account) = saved.account() else { return };
        let api = self.api.clone();
        self.spawn(async move { Some(Incoming::Panel(Loaded::Leafbot(Event::Here(link_here(&api, &account).await)))) });
    }

    pub(crate) fn leafbot_here_event(&mut self, result: Result<Option<String>, String>) {
        let now = match result {
            Ok(Some(id)) => Here::Linked(id),
            Ok(None) => Here::Unknown,
            Err(why) => {
                eprintln!("openrustbot-desktop: this computer's server was not linked to leafbot.app: {why}");
                Here::Failed(why)
            }
        };
        *HERE.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = now;
        // The account's list now shows this computer's server, or shows it as this computer.
        if leafbot::saved().signed_in().is_some() && self.settings.leafbot.servers.is_some() && !self.settings.leafbot.busy {
            self.leafbot_load_servers();
        }
    }
}

/// Links the server `api` reaches to `account` unless it is linked already; its id at the account when that is
/// leafbot.app's.
async fn link_here(api: &Api, account: &Account) -> Result<Option<String>, String> {
    let status = api.link_status().await.map_err(|e| format!("{e:#}"))?;
    let ours = |service: Option<&str>| service.map(|s| s.trim_end_matches('/')) == Some(account.base());
    if status.linked {
        return Ok(status.server.filter(|_| ours(status.service.as_deref())));
    }
    let code = account.install_code(&servers::device_name()).await.map_err(|e| leafbot::failed_text(&e))?;
    let status = api.link(account.base(), &code).await.map_err(|e| format!("{e:#}"))?;
    Ok(status.server)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_earlier_apps_servers_are_told_by_their_ids() {
        assert!(earlier_app("3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b"), "a UUIDv4");
        assert!(!earlier_app("01938e4a-7b2c-7d3e-9f40-112233445566"), "a UUIDv7");
        assert!(!earlier_app("account-test-server"), "an id this app cannot read is not taken for the earlier app's");
    }
}
