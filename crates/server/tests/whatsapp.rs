//! Linking a person's WhatsApp, against a fake of the WhatsApp library: the QR and pairing codes shown while the phone
//! is awaited, the device kept once it is in, the working device left alone by a link that does not finish, a device
//! WhatsApp removed forgotten, the link back after a restart, and an unlink that takes the device off the phone.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use async_trait::async_trait;
use common::*;
use protocol::{WhatsAppState, WhatsAppStatus};
use server::whatsapp::{Event, Library, Session};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;

#[derive(Default)]
struct Fake {
    /// Every device started: its keys' file, the number given for a pairing code, and how to tell its events.
    started: Vec<(PathBuf, Option<String>, mpsc::UnboundedSender<Event>)>,
    logged_out: usize,
    stopped: usize,
}

#[derive(Clone, Default)]
struct FakeLibrary(Arc<Mutex<Fake>>);

struct FakeSession(Arc<Mutex<Fake>>);

#[async_trait]
impl Library for FakeLibrary {
    async fn start(&self, store: &Path, phone: Option<String>, events: mpsc::UnboundedSender<Event>) -> anyhow::Result<Arc<dyn Session>> {
        // The library writes its keys there at once.
        std::fs::write(store, b"keys").unwrap();
        self.0.lock().unwrap().started.push((store.to_owned(), phone, events));
        Ok(Arc::new(FakeSession(self.0.clone())))
    }
}

#[async_trait]
impl Session for FakeSession {
    fn me(&self) -> (Option<String>, Option<String>) {
        (Some("905321234567".into()), Some("Ada".into()))
    }

    async fn logout(&self) {
        self.0.lock().unwrap().logged_out += 1;
    }

    async fn stop(&self) {
        self.0.lock().unwrap().stopped += 1;
    }
}

impl FakeLibrary {
    fn tell(&self, event: Event) {
        let f = self.0.lock().unwrap();
        f.started.last().unwrap().2.send(event).unwrap();
    }

    fn started(&self) -> Vec<(PathBuf, Option<String>)> {
        self.0.lock().unwrap().started.iter().map(|(p, n, _)| (p.clone(), n.clone())).collect()
    }
}

async fn start(dir: &Path, fake: &FakeLibrary) -> Server {
    let library = fake.clone();
    Server::start_prepared(dir, |_| {}, move |app| app.whatsapp.set_library(Arc::new(library))).await
}

async fn status(s: &Server) -> WhatsAppStatus {
    let (code, body) = s.http("GET", "/api/whatsapp", None, &[]).await;
    assert_eq!(code, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

/// The status once `ready` holds; events are dealt with apart from the request that told them.
async fn status_when(s: &Server, ready: impl Fn(&WhatsAppStatus) -> bool) -> WhatsAppStatus {
    for _ in 0..100 {
        let now = status(s).await;
        if ready(&now) {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the link did not get there: {:?}", status(s).await);
}

async fn link(s: &Server, phone: Option<&str>) -> (u16, String) {
    let body = serde_json::json!({ "phone": phone }).to_string();
    s.http("POST", "/api/whatsapp/link", Some(&body), &[]).await
}

fn files(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    names.sort();
    names
}

#[tokio::test]
async fn a_scanned_code_links_the_account_and_an_unlink_takes_it_off_the_phone() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    assert_eq!(status(&s).await.state, WhatsAppState::Off);

    let (code, body) = link(&s, Some("+90 532 123 45 67")).await;
    assert_eq!(code, 200, "{body}");
    let linking: WhatsAppStatus = serde_json::from_str(&body).unwrap();
    assert_eq!(linking.state, WhatsAppState::Linking);
    assert!(linking.link_until.is_some());
    assert_eq!(fake.started()[0].1.as_deref(), Some("905321234567"));

    fake.tell(Event::Qr("2@first".into()));
    fake.tell(Event::PairCode("ABCD1234".into()));
    let shown = status_when(&s, |st| st.pair_code.is_some()).await;
    assert_eq!(shown.qr.as_deref(), Some("2@first"));
    assert_eq!(shown.pair_code.as_deref(), Some("ABCD1234"));
    fake.tell(Event::Qr("2@second".into()));
    status_when(&s, |st| st.qr.as_deref() == Some("2@second")).await;

    fake.tell(Event::Connected);
    let linked = status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    assert_eq!(linked.number.as_deref(), Some("905321234567"));
    assert_eq!(linked.name.as_deref(), Some("Ada"));
    assert!(linked.qr.is_none() && linked.pair_code.is_none() && linked.link_until.is_none());
    // A dropped connection is the library's to bring back.
    fake.tell(Event::Disconnected);
    status_when(&s, |st| st.state == WhatsAppState::Connecting).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;

    let store = fake.started()[0].0.clone();
    assert!(store.exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(store.parent().unwrap()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700, "the keys' folder is the server's alone");
    }

    let (code, body) = s.http("DELETE", "/api/whatsapp", None, &[]).await;
    assert_eq!(code, 200, "{body}");
    assert_eq!(fake.0.lock().unwrap().logged_out, 1);
    assert!(!store.exists());
    assert_eq!(status(&s).await, WhatsAppStatus::default());
    s.shutdown().await;
}

#[tokio::test]
async fn a_link_that_does_not_finish_leaves_the_working_device_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    let working = fake.started()[0].0.clone();
    let folder = working.parent().unwrap().to_owned();

    // A second link while the first works: a new file, and the working device is stopped, not logged out.
    let (code, body) = link(&s, None).await;
    assert_eq!(code, 200, "{body}");
    let new = fake.started()[1].0.clone();
    assert_ne!(new, working);
    assert_eq!(files(&folder).len(), 2);
    {
        let f = fake.0.lock().unwrap();
        assert_eq!((f.stopped, f.logged_out), (1, 0));
    }
    let waiting = status(&s).await;
    assert_eq!(waiting.state, WhatsAppState::Linking);
    assert_eq!(waiting.number.as_deref(), Some("905321234567"));

    // The phone never came: the new file goes and the working device starts again.
    fake.tell(Event::Stopped("expired"));
    started(&fake, 3).await;
    status_when(&s, |st| st.state == WhatsAppState::Connecting).await;
    let started = fake.started();
    assert_eq!(started.len(), 3);
    assert_eq!(started[2], (working.clone(), None));
    assert_eq!(files(&folder), files_of(&working));
    fake.tell(Event::Connected);
    let back = status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    assert!(back.error.is_none());
    s.shutdown().await;
}

fn files_of(store: &Path) -> Vec<String> {
    vec![store.file_name().unwrap().to_string_lossy().into_owned()]
}

#[tokio::test]
async fn a_new_device_that_comes_in_replaces_the_one_before() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    let first = fake.started()[0].0.clone();
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    let second = fake.started()[1].0.clone();
    // The device before is started once more, only to take it off the phone's list.
    started(&fake, 3).await;
    assert_eq!(fake.started()[2], (first.clone(), None));
    fake.tell(Event::Connected);
    for _ in 0..100 {
        if !first.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(fake.0.lock().unwrap().logged_out, 1);
    assert_eq!(files(second.parent().unwrap()), files_of(&second));
    assert_eq!(status(&s).await.state, WhatsAppState::Connected);
    s.shutdown().await;
}

/// Waits until the fake has started `n` devices.
async fn started(fake: &FakeLibrary, n: usize) {
    for _ in 0..100 {
        if fake.started().len() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{} devices started, not {n}: {:?}", fake.started().len(), fake.started());
}

/// An unlink while the working device is not running starts it only to log it out.
async fn unlink_logging_out(s: &Server, fake: &FakeLibrary, n: usize) {
    let answer = s.http("DELETE", "/api/whatsapp", None, &[]);
    let connect = async {
        started(fake, n).await;
        fake.tell(Event::Connected);
    };
    let ((code, body), ()) = tokio::join!(answer, connect);
    assert_eq!(code, 200, "{body}");
}

#[tokio::test]
async fn an_unlink_during_a_new_link_logs_the_working_device_out_too() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    let working = fake.started()[0].0.clone();
    link(&s, None).await;
    unlink_logging_out(&s, &fake, 3).await;
    assert_eq!(fake.started()[2], (working.clone(), None));
    assert_eq!(fake.0.lock().unwrap().logged_out, 1);
    assert!(!working.parent().unwrap().exists());
    assert_eq!(status(&s).await, WhatsAppStatus::default());
    s.shutdown().await;
}

#[tokio::test]
async fn an_unlink_after_the_device_stopped_logs_it_out() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    let working = fake.started()[0].0.clone();
    fake.tell(Event::Stopped("replaced"));
    let stopped = status_when(&s, |st| st.state == WhatsAppState::Error).await;
    assert_eq!(stopped.error.as_deref(), Some("replaced"));
    // Its keys are kept, for a link that could still be used.
    assert!(working.exists());
    unlink_logging_out(&s, &fake, 2).await;
    assert_eq!(fake.0.lock().unwrap().logged_out, 1);
    assert!(!working.exists());
    s.shutdown().await;
}

#[tokio::test]
async fn qr_codes_that_run_out_come_again_until_the_wait_is_over() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    let (_, body) = link(&s, None).await;
    let until = serde_json::from_str::<WhatsAppStatus>(&body).unwrap().link_until.unwrap();
    fake.tell(Event::Qr("2@first".into()));
    status_when(&s, |st| st.qr.is_some()).await;
    fake.tell(Event::QrsUsedUp { closed: true });
    started(&fake, 2).await;
    // The same keys, a new connection, the same end of the wait.
    let started_now = fake.started();
    assert_eq!(started_now[1].0, started_now[0].0);
    let again = status_when(&s, |st| st.qr.is_none()).await;
    assert_eq!(again.state, WhatsAppState::Linking);
    assert!((again.link_until.unwrap() - until).abs() < 2000, "{again:?}");
    fake.tell(Event::Qr("2@again".into()));
    status_when(&s, |st| st.qr.as_deref() == Some("2@again")).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    s.shutdown().await;
}

#[tokio::test]
async fn a_pairing_code_outlives_the_qr_codes_on_its_connection() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, Some("905321234567")).await;
    fake.tell(Event::Qr("2@first".into()));
    fake.tell(Event::PairCode("ABCD1234".into()));
    status_when(&s, |st| st.pair_code.is_some() && st.qr.is_some()).await;
    fake.tell(Event::QrsUsedUp { closed: false });
    let left = status_when(&s, |st| st.qr.is_none()).await;
    assert_eq!(left.pair_code.as_deref(), Some("ABCD1234"));
    assert_eq!(fake.started().len(), 1);
    fake.tell(Event::PairCodeGone);
    status_when(&s, |st| st.pair_code.is_none()).await;
    s.shutdown().await;
}

#[tokio::test]
async fn a_link_with_no_device_before_that_expires_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    let store = fake.started()[0].0.clone();
    fake.tell(Event::Stopped("expired"));
    let failed = status_when(&s, |st| st.state == WhatsAppState::Error).await;
    assert_eq!(failed.error.as_deref(), Some("expired"));
    assert!(!store.exists());
    assert_eq!(fake.started().len(), 1);
    s.shutdown().await;
}

#[tokio::test]
async fn a_device_whatsapp_removed_is_forgotten_and_said_so() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    let store = fake.started()[0].0.clone();
    fake.tell(Event::LoggedOut);
    let removed = status_when(&s, |st| st.state == WhatsAppState::Error).await;
    assert_eq!(removed.error.as_deref(), Some("loggedOut"));
    assert!(!store.exists());
    s.shutdown().await;

    // Nothing is started again for it after a restart.
    let s = start(dir.path(), &fake).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(fake.started().len(), 1);
    assert_eq!(status(&s).await.error.as_deref(), Some("loggedOut"));
    s.shutdown().await;
}

#[tokio::test]
async fn the_working_device_comes_back_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    link(&s, None).await;
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    s.shutdown().await;
    let store = fake.started()[0].0.clone();
    assert!(fake.0.lock().unwrap().stopped >= 1, "the device is closed when the server stops");
    // A link the server stopped during leaves a file behind.
    let leftover = store.with_file_name("left-over.sqlite");
    std::fs::write(&leftover, b"keys").unwrap();

    let s = start(dir.path(), &fake).await;
    // Said to be connecting from the start, before the device is up.
    assert_eq!(status(&s).await.state, WhatsAppState::Connecting);
    for _ in 0..100 {
        if fake.started().len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(fake.started()[1], (store.clone(), None));
    assert!(!leftover.exists());
    fake.tell(Event::Connected);
    status_when(&s, |st| st.state == WhatsAppState::Connected).await;
    s.shutdown().await;
}

#[tokio::test]
async fn a_number_without_its_country_code_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeLibrary::default();
    let s = start(dir.path(), &fake).await;
    let (code, body) = link(&s, Some("0532 123 45 67")).await;
    assert_eq!(code, 400, "{body}");
    assert!(body.contains("country code"), "{body}");
    assert!(fake.started().is_empty());
    s.shutdown().await;
}

/// The real library reaches WhatsApp and a QR code comes; no phone is needed, but the network is, so it runs only when
/// asked (`--ignored`).
#[tokio::test]
#[ignore = "reaches WhatsApp's servers"]
async fn the_real_library_brings_a_qr_code() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let (code, body) = link(&s, None).await;
    assert_eq!(code, 200, "{body}");
    let mut shown = status(&s).await;
    for _ in 0..150 {
        if shown.qr.is_some() || shown.state != WhatsAppState::Linking {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        shown = status(&s).await;
    }
    assert!(shown.qr.as_deref().is_some_and(|q| q.len() > 20), "{shown:?}");
    let (code, body) = s.http("DELETE", "/api/whatsapp", None, &[]).await;
    assert_eq!(code, 200, "{body}");
    assert_eq!(status(&s).await, WhatsAppStatus::default());
    s.shutdown().await;
}
