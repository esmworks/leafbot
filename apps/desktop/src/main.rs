//! The openrustbot desktop app: one chat with a server, drawn by `session-view`.
//!
//! A background thread keeps the server connection (`client::connect`) and hands events to the window
//! through `inbox`, waking it. The window applies them to a `client::ChatStore` and draws the store as a
//! `session-view` transcript (`transcript`): that function is the only place that knows both shapes.
//!
//! Server: with `OPENRUSTBOT_URL`, that server, its key from `OPENRUSTBOT_ACCESS_KEY` or the `access-key` file in
//! `OPENRUSTBOT_DATA_DIR`. Without it, local mode: the server running on the data folder (`OPENRUSTBOT_DATA_DIR`,
//! else the platform's app data folder) is joined, or `openrustbot-server` next to this program
//! (`OPENRUSTBOT_SERVER_BIN`) is started there as a process of its own; quitting the app stops a server the
//! desktop app started (also before it was reopened), never one started by hand.
//!
//! Headless check: `--snap out.png --settle --send "text"` sends one message and captures once the answer
//! is saved.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use client::{Api, ChatStore, Endpoint, Update};
use opencode_kit::model::{Assistant, Message, Notice, NoticeKind, Part, ToolStatus, Transcript, set_user_created};
use protocol::{Author, ChatMessage, MessageStatus};
use rune::{App, AppSpec, Cx, El, TextEdit, Tx, Waker, col, el, text};
use rune_knobs::Knobs;
use serde_json::json;
use session_view::composer::{ComposerHost, dock as composer_dock};
use session_view::dock::{Dock, DockHost};
use session_view::palette::{Pal, pal};
use session_view::{TimelineHost, ViewState};

/// What the network thread passes to the window.
enum Incoming {
    State(protocol::ServerState),
    Update(Update),
    /// A command failed; shown as a line in the chat.
    Failed(String),
    /// A send failed; its pending copy goes away.
    SendFailed { nonce: String, error: String },
}

type Inbox = Arc<Mutex<VecDeque<Incoming>>>;

struct Host {
    knobs: Knobs,
    clock: f64,
    now_ms: i64,
    endpoint: Endpoint,
    api: Api,
    runtime: Option<tokio::runtime::Runtime>,
    inbox: Inbox,
    waker: Option<Waker>,
    store: ChatStore,
    chat: Option<String>,
    me: Option<protocol::Person>,
    connected: bool,
    /// Problems to show under the chat (a failed command, a lost connection).
    notes: Vec<String>,
    talk: RefCell<Transcript>,
    /// Bumped whenever the transcript is rebuilt, so footers redraw.
    version: u64,
    edit: TextEdit,
    dock: Dock,
    view: ViewState,
    dark: bool,
    /// `--send`: a message to send once connected (headless checks).
    send_once: Option<String>,
    sent_nonce: Option<String>,
}

impl Host {
    fn from_args() -> Self {
        let mut notes = vec![];
        let endpoint = match std::env::var("OPENRUSTBOT_URL") {
            Ok(base) => {
                let key = std::env::var("OPENRUSTBOT_ACCESS_KEY").ok().or_else(|| {
                    let dir = std::env::var("OPENRUSTBOT_DATA_DIR").unwrap_or_else(|_| "data".into());
                    std::fs::read_to_string(std::path::Path::new(&dir).join("access-key")).ok().map(|k| k.trim().to_owned())
                });
                if key.is_none() {
                    notes.push("Erişim anahtarı bulunamadı: OPENRUSTBOT_ACCESS_KEY ya da OPENRUSTBOT_DATA_DIR verin.".into());
                }
                Endpoint { base: base.trim_end_matches('/').to_owned(), key: key.unwrap_or_default() }
            }
            Err(_) => local_server(&mut notes),
        };
        let locale = arg("--locale").unwrap_or_else(|| "tr".into());
        opencode_i18n::set_locale(&locale);
        Host {
            knobs: Knobs::default(),
            clock: 0.0,
            now_ms: now_ms(),
            api: Api::new(endpoint.clone()).with_language(&locale),
            endpoint,
            runtime: None,
            inbox: Arc::default(),
            waker: None,
            store: ChatStore::default(),
            chat: None,
            me: None,
            connected: false,
            notes,
            talk: RefCell::new(Transcript { session: String::new(), messages: Vec::new() }),
            version: 0,
            edit: TextEdit::new(""),
            dock: Dock::default(),
            view: ViewState::default(),
            dark: arg("--theme").as_deref() != Some("light"),
            send_once: arg("--send"),
            sent_nonce: None,
        }
    }

    /// Runs `work` on the network thread; whatever it returns lands in the inbox.
    fn spawn(&self, work: impl std::future::Future<Output = Option<Incoming>> + Send + 'static) {
        let (Some(rt), Some(waker)) = (&self.runtime, self.waker.clone()) else { return };
        let inbox = self.inbox.clone();
        rt.spawn(async move {
            if let Some(item) = work.await {
                inbox.lock().unwrap().push_back(item);
                waker();
            }
        });
    }

    fn send(&mut self, typed: String) {
        let (Some(chat), Some(me)) = (self.chat.clone(), self.me.clone()) else {
            self.notes.push("Sunucuya bağlanmadan mesaj gönderilemez.".into());
            self.rebuild();
            return;
        };
        if let Some(card) = self.store.waiting_card(&chat)
            && let Some(values) = card_answer(card, &typed)
        {
            let (api, id) = (self.api.clone(), card.id.clone());
            self.spawn(async move { api.answer_card(&id, values).await.err().map(|e| Incoming::Failed(format!("{e:#}"))) });
            return;
        }
        let nonce = client::nonce();
        self.store.add_pending(ChatMessage {
            id: format!("pending-{nonce}"),
            chat: chat.clone(),
            author: Author::Person { id: me.id, name: me.name },
            parts: vec![protocol::Part::Text { text: typed.clone() }],
            created_at: now_ms(),
            turn: None,
            client_nonce: Some(nonce.clone()),
            status: MessageStatus::Done,
            error: None,
        });
        self.sent_nonce = Some(nonce.clone());
        let api = self.api.clone();
        self.spawn(async move {
            match api.send(&chat, &nonce, &typed).await {
                Ok(_) => None,
                Err(e) => Some(Incoming::SendFailed { nonce, error: format!("{e:#}") }),
            }
        });
        self.rebuild();
    }

    fn command(&self, what: &'static str) {
        let Some(chat) = self.chat.clone() else { return };
        let api = self.api.clone();
        self.spawn(async move {
            let result = match what {
                "stop" => api.stop(&chat).await,
                _ => api.continue_turn(&chat).await,
            };
            result.err().map(|e| Incoming::Failed(format!("{e:#}")))
        });
    }

    /// Applies what the network thread delivered; true when something changed.
    fn drain(&mut self) -> bool {
        let items: Vec<Incoming> = self.inbox.lock().unwrap().drain(..).collect();
        if items.is_empty() {
            return false;
        }
        for item in items {
            match item {
                Incoming::State(state) => {
                    self.chat = state.chats.first().map(|c| c.id.clone());
                    self.me = Some(state.me);
                    if let Some(text) = self.send_once.take() {
                        self.send(text);
                    }
                }
                Incoming::Update(Update::Connected) => {
                    self.connected = true;
                    self.notes.retain(|n| !n.starts_with("Bağlantı koptu"));
                }
                Incoming::Update(Update::Disconnected(why)) => {
                    if self.connected || self.notes.is_empty() {
                        self.notes.retain(|n| !n.starts_with("Bağlantı koptu"));
                        self.notes.push(format!("Bağlantı koptu, yeniden deneniyor ({why})."));
                    }
                    self.connected = false;
                }
                Incoming::Update(Update::Event(event)) => self.store.apply(event),
                Incoming::Failed(e) => self.notes.push(e),
                Incoming::SendFailed { nonce, error } => {
                    self.store.drop_pending(&nonce);
                    self.notes.push(format!("Mesaj gönderilemedi: {error}"));
                }
            }
        }
        self.rebuild();
        true
    }

    fn live(&self) -> bool {
        self.chat.as_deref().is_some_and(|c| self.store.live(c).is_some())
    }

    /// The turn whose message ended interrupted, if it is the chat's last word and nothing runs now.
    fn resumable(&self) -> Option<String> {
        let chat = self.chat.as_deref()?;
        if self.store.live(chat).is_some() {
            return None;
        }
        let last = self.store.messages(chat).last()?;
        (last.status == MessageStatus::Interrupted).then(|| last.turn.clone().unwrap_or_else(|| last.id.clone()))
    }

    fn rebuild(&mut self) {
        let chat = self.chat.clone().unwrap_or_default();
        *self.talk.borrow_mut() = transcript(&self.store, &chat, &self.notes);
        self.version += 1;
    }

    /// For headless checks: the sent message has its answer.
    fn ready(&self) -> bool {
        let Some(chat) = self.chat.as_deref() else { return false };
        if !self.connected {
            return false;
        }
        match &self.sent_nonce {
            None => self.send_once.is_none(),
            Some(nonce) => {
                let msgs = self.store.messages(chat);
                let mine = msgs.iter().position(|m| m.client_nonce.as_deref() == Some(nonce.as_str()));
                mine.is_some_and(|i| msgs[i + 1..].iter().any(|m| matches!(m.author, Author::Bot { .. })))
                    && self.store.live(chat).is_none()
            }
        }
    }
}

/// The store as a `session-view` transcript. A person's message becomes a user message; a bot message and
/// the live turn become an assistant message keyed by the turn, so the streamed turn and its saved message
/// are one row.
fn transcript(store: &ChatStore, chat: &str, notes: &[String]) -> Transcript {
    let mut messages = Vec::new();
    for m in store.messages(chat).iter().chain(store.pending(chat)) {
        match &m.author {
            Author::Bot { name, .. } => {
                let (error, completed) = match m.status {
                    MessageStatus::Interrupted => (Some("Tur kesildi: sunucu yeniden başladı.".to_owned()), Some(m.created_at)),
                    MessageStatus::Failed => (Some(m.error.clone().unwrap_or_else(|| "Tur başarısız oldu.".into())), Some(m.created_at)),
                    MessageStatus::Stopped => (Some("Durduruldu.".to_owned()), Some(m.created_at)),
                    _ => (None, Some(m.created_at)),
                };
                messages.push(Message::Assistant(Assistant {
                    id: m.turn.clone().unwrap_or_else(|| m.id.clone()),
                    created: m.created_at,
                    completed,
                    error,
                    agent: Some(name.clone()),
                    parts: parts(&m.parts, store),
                    ..Default::default()
                }));
            }
            _ => {
                set_user_created(&m.id, m.created_at);
                messages.push(Message::User { id: m.id.clone(), text: plain(&m.parts) });
            }
        }
    }
    if let Some(live) = store.live(chat) {
        messages.push(Message::Assistant(Assistant {
            id: live.turn.clone(),
            created: now_ms(),
            agent: Some(live.bot.clone()),
            parts: parts(&live.parts, store),
            ..Default::default()
        }));
    }
    for (i, note) in notes.iter().enumerate() {
        messages.push(Message::Notice(Notice { id: format!("note-{i}"), kind: NoticeKind::Text(note.clone()) }));
    }
    Transcript { session: chat.to_owned(), messages }
}

fn parts(parts: &[protocol::Part], store: &ChatStore) -> Vec<Part> {
    parts
        .iter()
        .filter_map(|p| match p {
            protocol::Part::Text { text } => Some(Part::Text { text: text.clone() }),
            protocol::Part::Tool { id, name, status } => Some(Part::Tool {
                id: id.clone(),
                name: name.clone(),
                status: match status {
                    protocol::ToolStatus::Completed => ToolStatus::Completed,
                    protocol::ToolStatus::Failed => ToolStatus::Error,
                    _ => ToolStatus::Running,
                },
                title: name.clone(),
                input: json!({}),
                files: Vec::new(),
                metadata: json!({}),
            }),
            // Until the timeline draws files, a line naming each.
            protocol::Part::File { name, size, .. } => Some(Part::Text { text: format!("📎 {name} ({} KB)", size.div_ceil(1024)) }),
            // Until the timeline draws cards, their lines; writing in the chat answers a waiting one.
            protocol::Part::Card { id } => store.card(id).map(|c| Part::Text { text: card_lines(c) }),
            protocol::Part::Unknown => None,
        })
        .collect()
}

fn card_lines(card: &protocol::Card) -> String {
    use protocol::{CardSpec, CardState, StatusProgress};
    let mut out = vec![];
    let answer = card.answer.clone().unwrap_or_default();
    let given = |id: &str| answer.values.iter().find(|v| v.id == id).map(|v| v.values.clone()).unwrap_or_default();
    match &card.spec {
        CardSpec::Question { questions } => {
            for q in questions {
                out.push(format!("❓ {}", q.question));
                if let Some(d) = &q.detail {
                    out.push(d.clone());
                }
                for (i, o) in q.options.iter().enumerate() {
                    let more = o.description.as_deref().map(|d| format!(" — {d}")).unwrap_or_default();
                    out.push(format!("   {}. {}{more}", i + 1, o.label));
                }
                let chosen: Vec<String> = given(&q.id)
                    .iter()
                    .map(|v| q.options.iter().find(|o| &o.id == v).map_or(v.clone(), |o| o.label.clone()))
                    .collect();
                if card.state == CardState::Answered && q.secret {
                    out.push("→ ••••".into());
                } else if !chosen.is_empty() {
                    out.push(format!("→ {}", chosen.join(", ")));
                }
            }
        }
        CardSpec::Form { title, fields, .. } => {
            out.push(format!("📝 {title}"));
            for f in fields {
                let star = if f.required { " *" } else { "" };
                let value = given(&f.id).into_iter().next().or_else(|| f.value.clone()).unwrap_or_default();
                out.push(format!("   {}{star}: {value}", f.label));
            }
        }
        CardSpec::Status { title, text, progress } => {
            let mark = match progress {
                StatusProgress::Done => "✓",
                StatusProgress::Failed => "✗",
                _ => "⏳",
            };
            out.push(format!("{mark} {title}"));
            out.extend(text.clone());
        }
        CardSpec::Unknown => out.push("(Bu uygulamanın gösteremediği bir kart.)".into()),
    }
    if let Some(t) = &answer.text {
        out.push(format!("→ “{t}”"));
    }
    match card.state {
        CardState::Pending if is_secret(card) => out.push("Gizli soru: yazdığınız mesaj olarak kaydedilmez, yalnızca bota gider.".into()),
        CardState::Pending => out.push("Yanıtınızı yazın; seçenek numarası da olur.".into()),
        CardState::Skipped => out.push("(Atlandı.)".into()),
        CardState::Expired => out.push("(Yanıt gelmeden kapandı.)".into()),
        _ => {}
    }
    out.join("\n")
}

/// A card that asks one secret question: what is written goes to the card only.
fn is_secret(card: &protocol::Card) -> bool {
    matches!(&card.spec, protocol::CardSpec::Question { questions } if questions.len() == 1 && questions[0].secret)
}

/// What is written while a card waits, as the card's own answer when it is one: the secret, or an option of a
/// single question by its number or label. Otherwise the words go as a message, which the server gives the card.
fn card_answer(card: &protocol::Card, typed: &str) -> Option<Vec<protocol::CardValue>> {
    let protocol::CardSpec::Question { questions } = &card.spec else { return None };
    let [q] = questions.as_slice() else { return None };
    let typed = typed.trim();
    if q.secret {
        return Some(vec![protocol::CardValue { id: q.id.clone(), values: vec![typed.into()] }]);
    }
    let lower = typed.to_lowercase();
    let chosen = q.options.iter().enumerate().find(|(i, o)| (i + 1).to_string() == typed || o.label.to_lowercase() == lower)?;
    Some(vec![protocol::CardValue { id: q.id.clone(), values: vec![chosen.1.id.clone()] }])
}

fn plain(parts: &[protocol::Part]) -> String {
    parts
        .iter()
        .filter_map(|p| match p {
            protocol::Part::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

impl TimelineHost for Host {
    fn knobs(&self) -> &Knobs {
        &self.knobs
    }
    fn clock(&self) -> f64 {
        self.clock
    }
    fn now_ms(&self) -> i64 {
        self.now_ms
    }
    fn active_session_id(&self) -> Option<&str> {
        self.chat.as_deref()
    }
    fn with_transcript<R>(&self, session: &str, f: impl FnOnce(&Transcript) -> R) -> Option<R> {
        let t = self.talk.borrow();
        (t.session == session).then(|| f(&t))
    }
    fn reduced_motion(&self) -> bool {
        std::env::args().any(|a| a == "--reduced-motion")
    }
    fn is_session_live(&self, session: &str) -> bool {
        self.chat.as_deref() == Some(session) && self.live()
    }
    fn message_footer(&self, p: &Pal, info: &session_view::timeline::MessageFooterInfo<'_>) -> Vec<El> {
        if self.resumable().as_deref() != Some(info.message_id) {
            return Vec::new();
        }
        vec![
            session_view::dock::button(p, "resume", "Devam ettir", session_view::dock::Variant::Neutral, None, true)
                .on_press_tx(|s: &mut Host, tx: &mut Tx| {
                    s.command("continue");
                    tx.instant();
                }),
        ]
    }
    fn message_footer_version(&self) -> u64 {
        self.version
    }
    fn timeline_detail(&self) -> session_view::detail::Detail {
        use session_view::detail::{Activity, Category, PRESETS, Placement};
        let mut d = PRESETS.iter().find(|p| p.0 == "compact").map(|p| p.2).unwrap_or_default();
        d.set(Category::Notices, Activity { placement: Placement::Separate, expanded: true });
        d
    }
    session_view::delegate_view_state!(view);
}

impl ComposerHost for Host {
    fn composer_edit(&self) -> &TextEdit {
        &self.edit
    }
    fn composer_edit_mut(&mut self) -> &mut TextEdit {
        &mut self.edit
    }
    fn composer_send(&mut self, tx: &mut Tx) {
        let typed = self.edit.text.trim().to_owned();
        if typed.is_empty() {
            return;
        }
        self.send(typed);
        self.edit = TextEdit::new("");
        self.edit.focused = true;
        tx.instant();
    }
    fn composer_stop(&mut self, tx: &mut Tx) {
        self.command("stop");
        tx.instant();
    }
    fn composer_face(&self, p: &Pal) -> Option<Vec<El>> {
        session_view::dock::face(self, p)
    }
    fn composer_face_transition(&self) -> rune::Transition {
        session_view::dock::face_transition(&self.knobs)
    }
    fn composer_face_bare(&self) -> bool {
        session_view::dock::bare(self)
    }
}

impl DockHost for Host {
    fn dock(&self) -> &Dock {
        &self.dock
    }
    fn dock_mut(&mut self) -> &mut Dock {
        &mut self.dock
    }
    fn dock_pending(&self, _id: &str) -> Vec<opencode_kit::model::Pending> {
        // Cards come in a later phase.
        Vec::new()
    }
    fn dock_parent(&self, _id: &str) -> Option<String> {
        None
    }
    fn dock_reply_permission(&mut self, _id: &str, _decision: &str) {}
    fn dock_submit_form(&mut self, _id: &str) {}
    fn dock_dismiss_form(&mut self, _id: &str) {}
    fn dock_waiting(&self, _id: &str) -> bool {
        false
    }
}

/// Starts the network thread: the first screen's state, then the live feed.
fn setup(s: &mut Host, waker: Waker) {
    let headless = std::env::args().any(|a| a == "--snap");
    s.view.setup(waker.clone(), headless);
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("runtime");
    s.runtime = Some(runtime);
    s.waker = Some(waker.clone());
    let api = s.api.clone();
    s.spawn(async move {
        loop {
            match api.state().await {
                Ok(state) => return Some(Incoming::State(state)),
                Err(e) => {
                    tracing_note(&format!("state: {e:#}"));
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }
    });
    let endpoint = s.endpoint.clone();
    let inbox = s.inbox.clone();
    if let Some(rt) = &s.runtime {
        rt.spawn(async move {
            let mut feed = client::connect(endpoint, None);
            while let Some(update) = feed.recv().await {
                inbox.lock().unwrap().push_back(Incoming::Update(update));
                waker();
            }
        });
    }
    s.rebuild();
}

/// The pid of the server the desktop app started in local mode (now or before it was reopened); quitting stops it.
static STARTED: std::sync::OnceLock<u32> = std::sync::OnceLock::new();

/// Local mode: joins the server on the data folder or starts one. A headless check only joins.
fn local_server(notes: &mut Vec<String>) -> Endpoint {
    let data = std::env::var_os("OPENRUSTBOT_DATA_DIR").map(std::path::PathBuf::from).unwrap_or_else(client::local::default_data_dir);
    let headless = std::env::args().any(|a| a == "--snap");
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("a runtime");
    let found = rt.block_on(async {
        if headless {
            client::local::joined(&data).await.ok_or_else(|| "no server runs there".to_owned())
        } else {
            client::local::join_or_start(&data, &client::local::server_bin(), &[]).await.map_err(|e| format!("{e:#}"))
        }
    });
    match found {
        Ok(local) => {
            if let Some(pid) = local.stop_on_quit {
                let _ = STARTED.set(pid);
            }
            local.endpoint
        }
        Err(e) => {
            notes.push(format!("Yerel sunucu açılamadı ({}): {e}", data.display()));
            Endpoint { base: "http://127.0.0.1:7420".into(), key: String::new() }
        }
    }
}

/// Stops the server the desktop app started; one started by hand goes on.
fn stop_started_server() {
    if let Some(pid) = STARTED.get() {
        client::local::stop(*pid);
    }
}

fn tracing_note(msg: &str) {
    eprintln!("openrustbot-desktop: {msg}");
}

fn poll(s: &mut Host, now: f64, tx: &mut Tx) -> bool {
    s.clock = now;
    s.now_ms = now_ms();
    let changed = s.drain();
    if changed {
        tx.instant();
    }
    changed | session_view::poll(s, now, tx)
}

fn view(s: &Host, cx: &mut Cx<Host>) -> El {
    session_view::scroller::set_device_scale(cx.env().scale);
    session_view::themes::set_active("");
    let p: &Pal = pal(s.dark);
    let chat = s.chat.clone().unwrap_or_default();
    let body = s
        .with_transcript(&chat, |t| session_view::timeline_area(s, p, &chat, Some(t), Vec::new(), None))
        .unwrap_or_else(|| session_view::timeline_area(s, p, &chat, None, Vec::new(), None));
    let status = if s.connected { "Bağlı" } else { "Bağlanıyor…" };
    let header = el().key("status").w_full().padding(8.0).child(text(format!("Claude · {status}")).color(p.faint));
    let card = col()
        .key("chat")
        .w_full()
        .max_w(820.0)
        .h_full()
        .fill(p.bg_base)
        .child(header)
        .child(body)
        .child(composer_dock(s, p));
    el().key("stage").w_full().h_full().fill(p.bg_deep).center().child(card).children(session_view::overlays(s, p, cx))
}

fn arg(flag: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn main() {
    let headless = std::env::args().any(|a| a == "--snap");
    let spec = AppSpec {
        fonts: rune_theme_opencode::FONTS,
        families: ("Inter", "OpenMono"),
        setup: Some(setup),
        poll: Some(poll),
        ..AppSpec::new("openrustbot", (1000.0, 760.0), Host::from_args, view)
    };
    let mut app = App::new(spec).gpu_backend(rune::GpuBackend::Metal).settle_ready(Duration::from_secs(60), Host::ready);
    // Closing the window keeps the app (and its connection) running; the menu bar icon brings it back.
    let mut _tray = None;
    if !headless {
        app = app.keep_running();
        let handle = app.handle();
        let icon = rune::TrayIcon::rgba(
            16,
            16,
            (0..16 * 16)
                .flat_map(|i| {
                    let (x, y) = ((i % 16) as i32 - 8, (i / 16) as i32 - 8);
                    if x * x + y * y <= 36 { [0, 0, 0, 255] } else { [0, 0, 0, 0] }
                })
                .collect(),
        )
        .template(true);
        let spec = rune::TraySpec::new("openrustbot", "openrustbot", icon)
            .tooltip("openrustbot")
            .menu(vec![rune::TrayItem::action("open", "Pencereyi aç"), rune::TrayItem::action("quit", "Çık")]);
        match rune::Tray::new(spec, move |ev| match ev {
            rune::TrayEvent::Activate { .. } => handle.open(),
            rune::TrayEvent::Menu(id) if id == "open" => handle.open(),
            rune::TrayEvent::Menu(id) if id == "quit" => {
                stop_started_server();
                handle.quit()
            }
            _ => {}
        }) {
            Ok(t) => _tray = Some(t),
            Err(e) => tracing_note(&format!("menu bar icon failed: {e}")),
        }
    }
    app.run();
    stop_started_server();
}
