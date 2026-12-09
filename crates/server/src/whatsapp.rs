//! A person's WhatsApp, linked the way WhatsApp Web links: the server becomes one of the account's linked devices once
//! the person scans a QR code with the phone, or types the pairing code shown when they gave the account's number.
//!
//! WhatsApp has no bot API for a personal number, so the server speaks the protocol of a linked device through the
//! WhatsApp library (`whatsapp/device.rs`). This part only links and keeps the link: nothing is read, kept or sent
//! here. The device does not announce itself online, since WhatsApp takes an online device as where the person reads
//! and stops notifying the phone, and the chat history the phone offers is turned down.
//!
//! The library keeps the device's keys in a file of its own per device, `<data>/whatsapp/<person>/<device>.sqlite`.
//! A new link writes a new file and becomes the working device only once WhatsApp accepts it; a code that is never
//! used leaves the device that worked as it was.

mod device;

use crate::App;
use crate::api::{Body, Failure, bad, body};
use async_trait::async_trait;
use axum::Json;
use axum::extract::State;
use i18n::Key;
use protocol::{LinkWhatsApp, Person, WhatsAppState, WhatsAppStatus};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

/// How long a link waits for the phone: the QR code changes every minute or so within it.
const LINK_FOR: Duration = Duration::from_secs(5 * 60);
/// How long an unlink waits for a device to connect, and then for WhatsApp to take it off the phone's list, before it
/// goes on without.
const LOGOUT_WAIT: Duration = Duration::from_secs(10);
/// How long the server waits for each device to close when it stops.
const STOP_WAIT: Duration = Duration::from_secs(5);

/// What a running device tells.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// A QR code to show; each replaces the one before.
    Qr(String),
    /// A pairing code to type on the phone.
    PairCode(String),
    /// The pairing code will not work any more.
    PairCodeGone,
    /// This connection gave out every QR code it had (about two and a half minutes of them); `closed` when the library
    /// closed the connection for it, which it does unless a pairing code is still good on it.
    QrsUsedUp { closed: bool },
    /// The device is in and can be used.
    Connected,
    /// The connection dropped; the library tries again on its own.
    Disconnected,
    /// WhatsApp removed the device (from the phone's Linked devices, or for a long absence): its keys are no use.
    LoggedOut,
    /// The device stopped and will not come back by itself, for the reason given (`banned`, `outdated`, `replaced`,
    /// `failed`, `expired`).
    Stopped(&'static str),
}

/// A device running on the library.
#[async_trait]
pub trait Session: Send + Sync {
    /// The linked account's number and the name it goes by, once known.
    fn me(&self) -> (Option<String>, Option<String>);
    /// Asks WhatsApp to take the device off the account, then stops.
    async fn logout(&self);
    /// Stops without telling WhatsApp, so the device can come back later.
    async fn stop(&self);
}

/// Starts devices; the tests give one of their own.
#[async_trait]
pub trait Library: Send + Sync {
    /// Runs the device whose keys are in `store` (a new one when the file is new), telling what happens on `events`.
    /// With a `phone` the link offers a pairing code for that number too.
    async fn start(&self, store: &Path, phone: Option<String>, events: mpsc::UnboundedSender<Event>) -> anyhow::Result<Arc<dyn Session>>;
}

/// The devices running now, by person.
pub struct WhatsApp {
    library: RwLock<Arc<dyn Library>>,
    live: Mutex<HashMap<String, Live>>,
    /// Links, unlinks and what the devices tell are dealt with one at a time, so files and rows agree.
    turns: tokio::sync::Mutex<()>,
    /// Tells a device's events from those of the one it replaced.
    generation: std::sync::atomic::AtomicU64,
}

impl Default for WhatsApp {
    fn default() -> Self {
        WhatsApp {
            library: RwLock::new(Arc::new(device::Real)),
            live: Mutex::default(),
            turns: tokio::sync::Mutex::new(()),
            generation: Default::default(),
        }
    }
}

struct Live {
    generation: u64,
    /// The file name of this device, without `.sqlite`.
    device: String,
    /// A new device waiting for the phone; it is not the working one yet.
    linking: bool,
    state: WhatsAppState,
    qr: Option<String>,
    pair_code: Option<String>,
    link_until: Option<i64>,
    session: Arc<dyn Session>,
    driver: Option<AbortHandle>,
}

impl WhatsApp {
    /// Another library, for tests.
    pub fn set_library(&self, library: Arc<dyn Library>) {
        *self.library.write().unwrap_or_else(std::sync::PoisonError::into_inner) = library;
    }

    fn library(&self) -> Arc<dyn Library> {
        self.library.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    fn live(&self) -> std::sync::MutexGuard<'_, HashMap<String, Live>> {
        self.live.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Takes a person's running device out, with its driver stopped.
    fn take(&self, person: &str) -> Option<Live> {
        let live = self.live().remove(person)?;
        if let Some(driver) = &live.driver {
            driver.abort();
        }
        Some(live)
    }

    /// Takes a person's running device out from its own driver, which ends by itself after.
    fn take_from_driver(&self, person: &str, generation: u64) -> Option<Live> {
        let mut live = self.live();
        if live.get(person).is_none_or(|l| l.generation != generation) {
            return None;
        }
        live.remove(person)
    }
}

/// The folder a person's devices are kept in. A person's id is used as it is when it is safe as a file name.
fn folder(app: &App, person: &str) -> PathBuf {
    let safe = !person.is_empty() && person.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    let name = if safe { person.to_owned() } else { person.bytes().map(|b| format!("{b:02x}")).collect() };
    app.config.data_dir.join("whatsapp").join(name)
}

fn store_of(app: &App, person: &str, device: &str) -> PathBuf {
    folder(app, person).join(format!("{device}.sqlite"))
}

/// Makes the folder a person's keys go in, readable by the server's user alone.
fn make_folder(app: &App, person: &str) -> std::io::Result<()> {
    let dir = folder(app, person);
    std::fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for d in [app.config.data_dir.join("whatsapp"), dir] {
            std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

/// Removes a device's files (the database and the journal files beside it).
fn remove_device(app: &App, person: &str, device: &str) {
    let Ok(entries) = std::fs::read_dir(folder(app, person)) else { return };
    let prefix = format!("{device}.");
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Removes every file of a person's folder but those of `keep`: what a link left when the server stopped during it.
fn remove_others(app: &App, person: &str, keep: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(folder(app, person)) else { return };
    let prefix = keep.map(|k| format!("{k}."));
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if prefix.as_ref().is_none_or(|p| !name.starts_with(p.as_str())) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

struct Row {
    device: Option<String>,
    number: Option<String>,
    name: Option<String>,
    error: Option<String>,
}

/// `device`, `number`, `name`, `error`: the columns as `Row` holds them.
type Columns = (Option<String>, Option<String>, Option<String>, Option<String>);

async fn row(app: &App, person: &str) -> anyhow::Result<Option<Row>> {
    let r: Option<Columns> = sqlx::query_as("SELECT device, number, name, error FROM whatsapp_links WHERE person = ?").bind(person).fetch_optional(&app.hub.read).await?;
    Ok(r.map(|(device, number, name, error)| Row { device, number, name, error }))
}

/// Where the person's link stands.
pub async fn status(app: &App, person: &str) -> anyhow::Result<WhatsAppStatus> {
    // The running device first: the row is written before the device is said to be connected, so read in this order a
    // connected device always comes with its account.
    let live = app.whatsapp.live().get(person).map(|l| (l.state, l.qr.clone(), l.pair_code.clone(), l.link_until));
    let Some(r) = row(app, person).await? else { return Ok(WhatsAppStatus::default()) };
    let mut s = WhatsAppStatus { number: r.number, name: r.name, ..Default::default() };
    if let Some((state, qr, pair_code, link_until)) = live {
        s.state = state;
        s.qr = qr;
        s.pair_code = pair_code;
        s.link_until = link_until;
        return Ok(s);
    }
    s.state = match (&r.error, &r.device) {
        (Some(_), _) => WhatsAppState::Error,
        (None, Some(_)) => WhatsAppState::Connecting,
        (None, None) => WhatsAppState::Off,
    };
    s.error = r.error;
    Ok(s)
}

/// The number as WhatsApp wants it: digits with the country code. Spaces, dashes, brackets and a leading `+` or `00`
/// are dropped; anything else, or a number too short or too long to be one, is refused.
pub fn phone_number(given: &str) -> Option<String> {
    let mut digits = String::new();
    for c in given.trim().chars() {
        match c {
            '0'..='9' => digits.push(c),
            ' ' | '-' | '(' | ')' | '.' => {}
            '+' if digits.is_empty() => {}
            _ => return None,
        }
    }
    let digits = digits.strip_prefix("00").map(str::to_owned).unwrap_or(digits);
    (8..=15).contains(&digits.len()).then_some(digits).filter(|d| !d.starts_with('0'))
}

/// Starts linking a new device for the person; the device that works now keeps working until the new one is in.
pub async fn link(app: &Arc<App>, person: &str, phone: Option<String>) -> anyhow::Result<WhatsAppStatus> {
    {
        let _turn = app.whatsapp.turns.lock().await;
        // A link already waiting gives way to this one; a working device is stopped, not logged out, and comes back
        // if this link is not finished.
        if let Some(old) = app.whatsapp.take(person) {
            old.session.stop().await;
            if old.linking {
                remove_device(app, person, &old.device);
            }
        }
        {
            let mut w = app.hub.writer().await;
            sqlx::query("INSERT INTO whatsapp_links (person, created_at) VALUES (?, ?) ON CONFLICT (person) DO UPDATE SET error = NULL")
                .bind(person)
                .bind(crate::now_ms())
                .execute(&mut *w)
                .await?;
        }
        make_folder(app, person)?;
        let device = crate::new_id();
        if let Err(e) = run(app, person, &device, Some(LINK_FOR), phone).await {
            tracing::warn!("cannot start linking WhatsApp: {e:#}");
            remove_device(app, person, &device);
            set_error(app, person, Some("unreachable")).await;
            resume(app, person).await;
        }
    }
    status(app, person).await
}

/// Takes the device off the person's WhatsApp and forgets it.
pub async fn unlink(app: &Arc<App>, person: &str) -> anyhow::Result<WhatsAppStatus> {
    let _turn = app.whatsapp.turns.lock().await;
    let working = row(app, person).await?.and_then(|r| r.device);
    let mut working_out = false;
    if let Some(live) = app.whatsapp.take(person) {
        if live.linking {
            live.session.stop().await;
        } else {
            working_out = true;
            if tokio::time::timeout(LOGOUT_WAIT, live.session.logout()).await.is_err() {
                tracing::warn!("WhatsApp did not answer the logout; the device is forgotten here all the same");
                live.session.stop().await;
            }
        }
    }
    // A working device that is not running (a link waits in its place, or it stopped on an error) is started only to
    // log it out, so it does not stay on the phone's list.
    if let Some(device) = working.filter(|_| !working_out) {
        log_out_stored(app, person, &device).await;
    }
    remove_others(app, person, None);
    let _ = std::fs::remove_dir(folder(app, person));
    let mut w = app.hub.writer().await;
    sqlx::query("DELETE FROM whatsapp_links WHERE person = ?").bind(person).execute(&mut *w).await?;
    drop(w);
    Ok(WhatsAppStatus::default())
}

/// Runs `device` for the person and follows what it tells.
/// With `link_for` the device is a new one being linked, waiting that long for the phone.
async fn run(app: &Arc<App>, person: &str, device: &str, link_for: Option<Duration>, phone: Option<String>) -> anyhow::Result<()> {
    let (tx, rx) = mpsc::unbounded_channel();
    let session = app.whatsapp.library().start(&store_of(app, person, device), phone, tx).await?;
    let generation = app.whatsapp.generation.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let linking = link_for.is_some();
    let link_until = link_for.map(|w| crate::now_ms() + i64::try_from(w.as_millis()).unwrap_or(i64::MAX));
    let state = if linking { WhatsAppState::Linking } else { WhatsAppState::Connecting };
    let live = Live { generation, device: device.to_owned(), linking, state, qr: None, pair_code: None, link_until, session, driver: None };
    app.whatsapp.live().insert(person.to_owned(), live);
    let driver = tokio::spawn(follow(app.clone(), person.to_owned(), generation, rx, link_for));
    if let Some(live) = app.whatsapp.live().get_mut(person).filter(|l| l.generation == generation) {
        live.driver = Some(driver.abort_handle());
    }
    Ok(())
}

/// Starts the person's working device again, if there is one and it is not running.
async fn resume(app: &Arc<App>, person: &str) {
    if app.whatsapp.live().contains_key(person) {
        return;
    }
    let device = match row(app, person).await {
        Ok(Some(Row { device: Some(d), .. })) => d,
        Ok(_) => return,
        Err(e) => {
            tracing::warn!("cannot read the WhatsApp link: {e:#}");
            return;
        }
    };
    if let Err(e) = run(app, person, &device, None, None).await {
        tracing::warn!("cannot start WhatsApp: {e:#}");
        set_error(app, person, Some("unreachable")).await;
    }
}

async fn set_error(app: &App, person: &str, error: Option<&str>) {
    let mut w = app.hub.writer().await;
    if let Err(e) = sqlx::query("UPDATE whatsapp_links SET error = ? WHERE person = ?").bind(error).bind(person).execute(&mut *w).await {
        tracing::warn!("cannot keep the WhatsApp link's error: {e}");
    }
}

/// Follows one device's events until it ends, and gives up a link the phone does not come to in time.
fn follow(app: Arc<App>, person: String, generation: u64, events: mpsc::UnboundedReceiver<Event>, wait: Option<Duration>) -> futures_util::future::BoxFuture<'static, ()> {
    // Boxed: a device that ends may start the working one again, which follows it in turn.
    Box::pin(following(app, person, generation, events, wait))
}

async fn following(app: Arc<App>, person: String, generation: u64, mut events: mpsc::UnboundedReceiver<Event>, wait: Option<Duration>) {
    let mut deadline = wait.map(|w| tokio::time::Instant::now() + w);
    loop {
        let event = match deadline {
            Some(at) => tokio::select! {
                e = events.recv() => e,
                () = tokio::time::sleep_until(at) => Some(Event::Stopped("expired")),
            },
            None => events.recv().await,
        };
        let Some(event) = event else { return };
        let _turn = app.whatsapp.turns.lock().await;
        let Some((linking, device)) = app.whatsapp.live().get(&person).filter(|l| l.generation == generation).map(|l| (l.linking, l.device.clone())) else { return };
        match event {
            Event::Qr(code) if linking => edit(&app, &person, generation, |l| l.qr = Some(code)),
            // A QR code for a device that was linked means WhatsApp no longer knows it.
            Event::Qr(_) => {
                end(&app, &person, generation, &device, Some("loggedOut"), true).await;
                return;
            }
            Event::PairCode(code) => edit(&app, &person, generation, |l| l.pair_code = Some(code)),
            Event::PairCodeGone => edit(&app, &person, generation, |l| l.pair_code = None),
            // The pairing code shown is still good on this connection; only the QR code is not.
            Event::QrsUsedUp { closed: false } => edit(&app, &person, generation, |l| l.qr = None),
            Event::QrsUsedUp { closed: true } if linking => {
                let left = deadline.map(|at| at.saturating_duration_since(tokio::time::Instant::now())).unwrap_or_default();
                if left < Duration::from_secs(5) {
                    end(&app, &person, generation, &device, Some("expired"), true).await;
                } else {
                    reconnect(&app, &person, generation, &device, left).await;
                }
                return;
            }
            Event::QrsUsedUp { closed: true } => {}
            Event::Connected if linking => {
                if let Err(e) = promote(&app, &person, generation, &device).await {
                    tracing::warn!("cannot keep the new WhatsApp device: {e:#}");
                }
                deadline = None;
            }
            Event::Connected => connected(&app, &person, generation).await,
            Event::Disconnected if !linking => edit(&app, &person, generation, |l| l.state = WhatsAppState::Connecting),
            Event::Disconnected => {}
            Event::LoggedOut => {
                end(&app, &person, generation, &device, Some("loggedOut"), true).await;
                return;
            }
            Event::Stopped(why) => {
                end(&app, &person, generation, &device, Some(why), linking).await;
                return;
            }
        }
    }
}

fn edit(app: &App, person: &str, generation: u64, change: impl FnOnce(&mut Live)) {
    if let Some(live) = app.whatsapp.live().get_mut(person).filter(|l| l.generation == generation) {
        change(live);
    }
}

/// The device is in: its number and name are kept and any error is cleared.
async fn connected(app: &App, person: &str, generation: u64) {
    let me = app.whatsapp.live().get(person).filter(|l| l.generation == generation).map(|l| l.session.me());
    let Some((number, name)) = me else { return };
    {
        let mut w = app.hub.writer().await;
        let saved = sqlx::query("UPDATE whatsapp_links SET number = COALESCE(?, number), name = COALESCE(?, name), error = NULL WHERE person = ?")
            .bind(number)
            .bind(name)
            .bind(person)
            .execute(&mut *w)
            .await;
        if let Err(e) = saved {
            tracing::warn!("cannot keep the WhatsApp account: {e}");
        }
    }
    // Only now, so whoever sees it connected sees the account too.
    edit(app, person, generation, |l| l.state = WhatsAppState::Connected);
}

/// A new device is in: it becomes the working one and the one before it is forgotten.
async fn promote(app: &Arc<App>, person: &str, generation: u64, device: &str) -> anyhow::Result<()> {
    let before = row(app, person).await?.and_then(|r| r.device);
    {
        let mut w = app.hub.writer().await;
        sqlx::query("UPDATE whatsapp_links SET device = ?, number = NULL, name = NULL WHERE person = ?").bind(device).bind(person).execute(&mut *w).await?;
    }
    edit(app, person, generation, |l| {
        l.linking = false;
        l.qr = None;
        l.pair_code = None;
        l.link_until = None;
    });
    if let Some(old) = before.filter(|d| d != device) {
        let (app, person) = (app.clone(), person.to_owned());
        tokio::spawn(async move { log_out_stored(&app, &person, &old).await });
    }
    connected(app, person, generation).await;
    Ok(())
}

/// A new device whose QR codes ran out while there is time left: a new connection on the same keys brings new codes,
/// so the person has the whole wait to scan one.
async fn reconnect(app: &Arc<App>, person: &str, generation: u64, device: &str, left: Duration) {
    let Some(live) = app.whatsapp.take_from_driver(person, generation) else { return };
    live.session.stop().await;
    if let Err(e) = run(app, person, device, Some(left), None).await {
        tracing::warn!("cannot get new WhatsApp codes: {e:#}");
        remove_device(app, person, device);
        resume(app, person).await;
        if !app.whatsapp.live().contains_key(person) {
            set_error(app, person, Some("unreachable")).await;
        }
    }
}

/// Runs a stored device only to take it off the account, then removes its keys. WhatsApp keeps a device on the phone's
/// Linked devices until it logs out or stays away for weeks, and a phone has room for only a few.
async fn log_out_stored(app: &App, person: &str, device: &str) {
    let store = store_of(app, person, device);
    if store.exists() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        match app.whatsapp.library().start(&store, None, tx).await {
            Ok(session) => {
                let came = async {
                    while let Some(e) = rx.recv().await {
                        match e {
                            Event::Connected => return true,
                            Event::LoggedOut | Event::Stopped(_) | Event::Qr(_) => return false,
                            _ => {}
                        }
                    }
                    false
                };
                if tokio::time::timeout(LOGOUT_WAIT, came).await.unwrap_or(false) {
                    if tokio::time::timeout(LOGOUT_WAIT, session.logout()).await.is_err() {
                        session.stop().await;
                    }
                } else {
                    tracing::warn!("a WhatsApp device could not be reached to log it out; its keys are removed all the same");
                    session.stop().await;
                }
            }
            Err(e) => tracing::warn!("cannot start a WhatsApp device to log it out: {e:#}"),
        }
    }
    remove_device(app, person, device);
}

/// The device stopped for good. A link that did not finish leaves the working device to run again; a device WhatsApp
/// no longer knows (`forget`) loses its keys.
async fn end(app: &Arc<App>, person: &str, generation: u64, device: &str, why: Option<&str>, forget: bool) {
    let Some(live) = app.whatsapp.take_from_driver(person, generation) else { return };
    let linking = live.linking;
    live.session.stop().await;
    if forget {
        remove_device(app, person, device);
    }
    if linking {
        let working = row(app, person).await.ok().flatten().and_then(|r| r.device);
        if working.is_some() {
            resume(app, person).await;
            return;
        }
    } else if forget {
        let mut w = app.hub.writer().await;
        if let Err(e) = sqlx::query("UPDATE whatsapp_links SET device = NULL WHERE person = ? AND device = ?").bind(person).bind(device).execute(&mut *w).await {
            tracing::warn!("cannot forget the WhatsApp device: {e}");
        }
    }
    set_error(app, person, why).await;
}

/// Starts every person's working device, and closes them all when the server stops.
pub fn spawn(app: Arc<App>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut stopping = app.stopping.subscribe();
        {
            // Requests may come before this runs: one at a time with them, and a person whose device already runs
            // (a link begun since the server started) is left as it is.
            let _turn = app.whatsapp.turns.lock().await;
            let links: Vec<(String, Option<String>)> = match sqlx::query_as("SELECT person, device FROM whatsapp_links").fetch_all(&app.hub.read).await {
                Ok(links) => links,
                Err(e) => {
                    tracing::error!("cannot read the WhatsApp links: {e:#}");
                    return;
                }
            };
            for (person, device) in links {
                if app.whatsapp.live().contains_key(&person) {
                    continue;
                }
                // A link the server stopped during left a file no row names.
                remove_others(&app, &person, device.as_deref());
                if device.is_some() {
                    resume(&app, &person).await;
                }
            }
        }
        let _ = stopping.wait_for(|stop| *stop).await;
        let _turn = app.whatsapp.turns.lock().await;
        let people: Vec<String> = app.whatsapp.live().keys().cloned().collect();
        for person in people {
            if let Some(live) = app.whatsapp.take(&person) {
                if tokio::time::timeout(STOP_WAIT, live.session.stop()).await.is_err() {
                    tracing::warn!("a WhatsApp device did not close in time");
                }
                if live.linking {
                    remove_device(&app, &person, &live.device);
                }
            }
        }
    })
}

pub async fn get(State(app): State<Arc<App>>, axum::Extension(me): axum::Extension<Person>) -> Result<Json<WhatsAppStatus>, Failure> {
    Ok(Json(status(&app, &me.id).await?))
}

pub async fn post_link(State(app): State<Arc<App>>, axum::Extension(me): axum::Extension<Person>, b: Body<LinkWhatsApp>) -> Result<Json<WhatsAppStatus>, Failure> {
    let given = body(b)?;
    let phone = match given.phone.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => Some(phone_number(p).ok_or_else(|| bad(Key::WhatsappPhone))?),
        None => None,
    };
    Ok(Json(link(&app, &me.id, phone).await?))
}

pub async fn delete(State(app): State<Arc<App>>, axum::Extension(me): axum::Extension<Person>) -> Result<Json<WhatsAppStatus>, Failure> {
    Ok(Json(unlink(&app, &me.id).await?))
}

#[cfg(test)]
mod tests {
    use super::phone_number;

    #[test]
    fn a_number_is_taken_as_digits_with_its_country_code() {
        assert_eq!(phone_number("+90 532 123 45 67").as_deref(), Some("905321234567"));
        assert_eq!(phone_number("0090 (532) 123-45-67").as_deref(), Some("905321234567"));
        assert_eq!(phone_number("15551234567").as_deref(), Some("15551234567"));
    }

    #[test]
    fn a_number_without_its_country_code_or_with_letters_is_refused() {
        assert_eq!(phone_number("05321234567"), None);
        assert_eq!(phone_number("5551234"), None);
        assert_eq!(phone_number("90532abc4567"), None);
        assert_eq!(phone_number("90+5321234567"), None);
    }
}
