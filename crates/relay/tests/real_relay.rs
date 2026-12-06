//! The relay and the account leafbot.app runs, reached over TLS as a server and a device reach them. Skipped unless
//! `OPENRUSTBOT_REAL_RELAY=1`, since it needs the network; a made-up ticket must come back refused by the relay,
//! not fail in TLS before it gets there.

use relay::signal::{DEFAULT_RELAY, RelayRefused, Role, Socket};

#[tokio::test]
async fn the_real_relay_is_reached_and_refuses_a_made_up_ticket() {
    if std::env::var("OPENRUSTBOT_REAL_RELAY").as_deref() != Ok("1") {
        return;
    }
    for role in [Role::Host, Role::Client] {
        let refused = Socket::open(DEFAULT_RELAY, role, Some("made-up".into()), None).await.err().expect("a made-up ticket was taken");
        assert!(refused.downcast_ref::<RelayRefused>().is_some(), "{refused:#}");
    }
}

#[tokio::test]
async fn the_real_account_is_reached_and_takes_no_made_up_sign_in() {
    if std::env::var("OPENRUSTBOT_REAL_RELAY").as_deref() != Ok("1") {
        return;
    }
    let account = relay::account::Account::new(relay::account::DEFAULT_ACCOUNT, Some("made-up".into())).unwrap();
    let refused = account.servers().await.err().unwrap();
    assert!(matches!(refused, relay::account::Failed::SignedOut), "{refused:?}");
}
