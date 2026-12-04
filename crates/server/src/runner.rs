//! One runner task per chat. It owns the chat's agent driver, runs one turn at a time and queues messages
//! that arrive while a turn runs (each becomes the next turn). The agent process stays open between turns and
//! is closed after a quiet spell.

use crate::{App, EngineChoice, hub::ChatRow};
use engine::{ChatSetup, Driver, End, Event};
use protocol::ToolStatus;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Weak};
use tokio::sync::{Mutex, mpsc};

/// The engines a turn can run on.
pub const RUNNABLE_ENGINES: &[&str] = &["claude", "script"];

/// What a turn started by "Continue" tells the agent.
const CONTINUE_PROMPT: &str = "The previous turn was cut off before it finished. Continue from where it stopped.";

#[derive(Debug)]
pub enum Command {
    /// A person's message, already saved.
    Message(String),
    Stop,
    Continue,
    /// The bot changed (instructions, model): the agent is started again with them once no turn runs.
    Reload(Box<ChatRow>),
    Close,
}

/// A chat's runner: where to send commands, and its task.
type Handle = (mpsc::UnboundedSender<Command>, tokio::task::JoinHandle<()>);

pub struct Runners {
    app: Weak<App>,
    map: Mutex<HashMap<String, Handle>>,
}

impl Runners {
    pub fn new(app: Weak<App>) -> Self {
        Runners { app, map: Mutex::new(HashMap::new()) }
    }

    /// Sends a command to the chat's runner, starting the runner first if needed.
    pub async fn send(&self, chat: &ChatRow, cmd: Command) {
        let mut map = self.map.lock().await;
        if let Some((tx, task)) = map.get(&chat.id)
            && !task.is_finished()
        {
            let _ = tx.send(cmd);
            return;
        }
        let Some(app) = self.app.upgrade() else { return };
        let (tx, rx) = mpsc::unbounded_channel();
        let _ = tx.send(cmd);
        let task = tokio::spawn(run(app, chat.clone(), rx));
        map.insert(chat.id.clone(), (tx, task));
    }

    /// Passes a changed bot to a chat's runner, if it has one; a chat without one reads the bot when it starts.
    pub async fn reload(&self, chat: &ChatRow) {
        let map = self.map.lock().await;
        if let Some((tx, task)) = map.get(&chat.id)
            && !task.is_finished()
        {
            let _ = tx.send(Command::Reload(Box::new(chat.clone())));
        }
    }

    /// Stops every runner and waits for its agent process to close.
    pub async fn close_all(&self) {
        let runners: Vec<_> = self.map.lock().await.drain().collect();
        for (_, (tx, task)) in runners {
            let _ = tx.send(Command::Close);
            let _ = tokio::time::timeout(std::time::Duration::from_secs(10), task).await;
        }
    }
}

/// A process key for `/mcp`, given back when the runner drops it.
struct McpKey<'a>(&'a App, String);

impl Drop for McpKey<'_> {
    fn drop(&mut self) {
        self.0.mcp_keys.revoke(&self.1);
    }
}

async fn run(app: Arc<App>, mut chat: ChatRow, mut rx: mpsc::UnboundedReceiver<Command>) {
    let (mut driver, mut _key) = make_driver(&app, &chat);
    let mut queue: VecDeque<String> = VecDeque::new();
    let mut running = false;
    let mut session_saved = chat.session_started;
    let mut reload: Option<Box<ChatRow>> = None;
    let idle = app.config.idle_close;
    loop {
        if !running && let Some(mut changed) = reload.take() {
            driver.close().await;
            // The session flag may have been set by this runner since the row was read.
            changed.session_started |= session_saved;
            chat = *changed;
            (driver, _key) = make_driver(&app, &chat);
        }
        if !running && let Some(text) = queue.pop_front() {
            running = start(&app, &chat, &mut driver, &text).await;
        }
        tokio::select! {
            cmd = rx.recv() => match cmd {
                Some(Command::Message(text)) => queue.push_back(text),
                // A second tap while the first continue waits or runs would ask the agent twice.
                Some(Command::Continue) => {
                    if !running && queue.is_empty() {
                        queue.push_back(CONTINUE_PROMPT.into());
                    }
                }
                Some(Command::Reload(changed)) => reload = Some(changed),
                Some(Command::Stop) => {
                    if running && let Err(e) = driver.stop().await {
                        tracing::warn!(chat = chat.id, "stop failed: {e:#}");
                    }
                }
                Some(Command::Close) | None => {
                    driver.close().await;
                    if running {
                        // The server is stopping mid-turn: leave the turn running in the database, so the
                        // next start marks it interrupted with what was written.
                        tracing::info!(chat = chat.id, "closed during a turn");
                    }
                    return;
                }
            },
            event = driver.next_event(), if running => {
                if let Some(event) = event
                    && apply(&app, &chat.id, event).await
                {
                    running = false;
                }
                if !session_saved && driver.session_started() {
                    match app.hub.mark_session_started(&chat.id).await {
                        Ok(()) => session_saved = true,
                        Err(e) => tracing::error!(chat = chat.id, "cannot save that the session started: {e:#}"),
                    }
                }
            }
            _ = tokio::time::sleep(idle), if !running && driver.is_open() => {
                tracing::info!(chat = chat.id, "closing idle agent");
                driver.close().await;
            }
        }
    }
}

fn make_driver<'a>(app: &'a App, chat: &ChatRow) -> (Driver, Option<McpKey<'a>>) {
    match (&app.config.engine, chat.engine.as_str()) {
        (EngineChoice::Claude(config), "claude") => {
            let data = &app.config.data_dir;
            let key = app.mcp_url.get().map(|url| {
                let caller = crate::mcp::Caller { chat: chat.id.clone(), bot: chat.bot.id.clone(), person: chat.owner.clone() };
                (url.clone(), McpKey(app, app.mcp_keys.issue(caller)))
            });
            let mcp = key.as_ref().map(|(url, k)| engine::McpEndpoint { url: url.clone(), key: k.1.clone() });
            let driver = Driver::Claude(Box::new(engine::claude::Claude::new(
                config.clone(),
                ChatSetup {
                    workdir: data.join("workspaces").join(&chat.bot.id),
                    private_dir: data.join("private").join(&chat.id),
                    session_id: chat.session_id.clone(),
                    resume: chat.session_started,
                    model: chat.bot.model.clone(),
                    instructions: chat.bot.instructions.clone(),
                    mcp,
                },
            )));
            (driver, key.map(|(_, k)| k))
        }
        _ => (Driver::Script(engine::script::Script::new()), None),
    }
}

/// Starts a turn; false when it could not start. When the agent cannot start, the failure is saved as the
/// turn's message; when the turn cannot even be saved, it is only logged.
async fn start(app: &App, chat: &ChatRow, driver: &mut Driver, text: &str) -> bool {
    if let Err(e) = app.hub.start_turn(chat).await {
        tracing::error!(chat = chat.id, "cannot open a turn: {e:#}");
        return false;
    }
    // A bot brought over from elsewhere may use an engine this server does not run (yet).
    if !RUNNABLE_ENGINES.contains(&chat.engine.as_str()) {
        let why = format!("This bot uses the {} engine, which this server cannot run yet.", chat.engine);
        let _ = app.hub.end_turn(&chat.id, &End::Failed(why)).await;
        return false;
    }
    match driver.start_turn(text).await {
        Ok(()) => true,
        Err(e) => {
            tracing::warn!(chat = chat.id, "turn did not start: {e:#}");
            let _ = app.hub.end_turn(&chat.id, &End::Failed(format!("{e:#}"))).await;
            false
        }
    }
}

/// Applies one event; true when the turn ended.
async fn apply(app: &App, chat: &str, event: Event) -> bool {
    let result = match &event {
        Event::Text(t) => app.hub.text(chat, t).await,
        Event::ToolStarted { id, name } => app.hub.tool(chat, id, Some(name), ToolStatus::Running).await,
        Event::ToolEnded { id, failed } => {
            let status = if *failed { ToolStatus::Failed } else { ToolStatus::Completed };
            app.hub.tool(chat, id, None, status).await
        }
        Event::Ended(end) => app.hub.end_turn(chat, end).await,
    };
    if let Err(e) = result {
        tracing::error!(chat, "cannot save a turn event: {e:#}");
    }
    matches!(event, Event::Ended(_))
}
