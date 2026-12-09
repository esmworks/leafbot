//! The linked device itself, on the WhatsApp library: what it tells is turned into the few events the link follows,
//! and every message it gets is left unread.

use super::{Event, Library, Session};
use async_trait::async_trait;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;
use whatsapp_rust::bot::{Bot, BotHandle};
use whatsapp_rust::features::PresencePolicy;
use whatsapp_rust::pair_code::PairCodeOptions;
use whatsapp_rust::types::events::Event as WaEvent;
use whatsapp_rust::wacore::store::DevicePropsOverride;
use whatsapp_rust::waproto::whatsapp::device_props::PlatformType;
use whatsapp_rust::Client;
use whatsapp_rust::store::SqliteStore;

/// How long a device may take to close before it is ended as it is.
const CLOSE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// The library as it is.
pub struct Real;

#[async_trait]
impl Library for Real {
    async fn start(&self, store: &Path, phone: Option<String>, events: mpsc::UnboundedSender<Event>) -> anyhow::Result<Arc<dyn Session>> {
        let path = store.to_str().ok_or_else(|| anyhow::anyhow!("the data folder's path is not UTF-8"))?;
        let backend = SqliteStore::open(path).await.map_err(|e| anyhow::anyhow!("cannot open the WhatsApp keys: {e}"))?;
        let mut builder = Bot::builder()
            .with_backend(backend)
            // An online device is taken as where the person reads, and the phone stops being notified.
            .with_presence_policy(PresencePolicy::Manual)
            // The phone's chat history is not wanted: nothing here reads chats.
            .skip_history_sync()
            // How the device is named in the phone's Linked devices.
            .with_device_props(DevicePropsOverride::new().with_os("Leaf Bot").with_platform_type(PlatformType::Chrome))
            .on_event(move |event, _client| {
                let told = told(&event);
                let events = events.clone();
                async move {
                    if let Some(e) = told {
                        let _ = events.send(e);
                    }
                }
            });
        if let Some(phone_number) = phone {
            builder = builder.with_pair_code(PairCodeOptions { phone_number, ..Default::default() });
        }
        let bot = builder.build().await.map_err(|e| anyhow::anyhow!("cannot start WhatsApp: {e}"))?;
        let handle = bot.spawn();
        let client = handle.client();
        Ok(Arc::new(Running { client, handle: Mutex::new(Some(handle)) }))
    }
}

/// What the link follows of what the library tells; the rest (messages among it) is let go.
fn told(event: &WaEvent) -> Option<Event> {
    Some(match event {
        WaEvent::PairingQrCode(qr) => Event::Qr(qr.code.clone()),
        WaEvent::PairingCode(code) => Event::PairCode(code.code.clone()),
        WaEvent::Connected(_) => Event::Connected,
        WaEvent::Disconnected(_) => Event::Disconnected,
        WaEvent::LoggedOut(_) => Event::LoggedOut,
        WaEvent::TemporaryBan(_) => Event::Stopped("banned"),
        WaEvent::ClientOutdated(_) => Event::Stopped("outdated"),
        WaEvent::StreamReplaced(_) => Event::Stopped("replaced"),
        WaEvent::PairError(_) | WaEvent::QrScannedWithoutMultidevice(_) => Event::Stopped("failed"),
        WaEvent::PairingQrCodesExhausted(e) => Event::QrsUsedUp { closed: e.disconnected },
        // The code typed on the phone will not work any more; the QR code still does.
        WaEvent::PairingCodeError(_) => Event::PairCodeGone,
        WaEvent::PairingCodeRefresh(r) if r.force_manual => Event::PairCodeGone,
        _ => return None,
    })
}

struct Running {
    client: Arc<Client>,
    handle: Mutex<Option<BotHandle>>,
}

impl Running {
    fn handle(&self) -> Option<BotHandle> {
        self.handle.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
    }
}

#[async_trait]
impl Session for Running {
    fn me(&self) -> (Option<String>, Option<String>) {
        let number = self.client.pn().map(|jid| jid.user.to_string()).filter(|n| !n.is_empty());
        let name = Some(self.client.push_name()).filter(|n| !n.trim().is_empty());
        (number, name)
    }

    async fn logout(&self) {
        let _ = self.client.logout().await;
        self.stop().await;
    }

    async fn stop(&self) {
        let Some(handle) = self.handle() else { return };
        // The keys are written out on a graceful close; one that hangs (WhatsApp not answering) must not hold every
        // other link and unlink waiting, so past the wait the device is ended as it is.
        if tokio::time::timeout(CLOSE_WAIT, self.client.shutdown()).await.is_err() {
            tracing::warn!("a WhatsApp device did not close in time; it is ended as it is");
        }
        handle.abort();
    }
}
