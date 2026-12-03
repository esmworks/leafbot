//! Saved state and the live stream, kept in step.
//!
//! Every lasting change is written and broadcast while the writer lock is held, and a client subscribes
//! under the same lock. So the backlog a client reads and the live events it receives next meet without a
//! gap or a repeat.

use crate::{new_id, now_ms, search};
use engine::End;
use protocol::{Author, ChatMessage, MessageStatus, Part, Person, ServerMsg, ToolStatus};
use sqlx::{Row, SqliteConnection, SqlitePool};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, broadcast};

/// A running turn's parts are saved at most this often while text streams; tool events save at once.
const SAVE_EVERY: Duration = Duration::from_secs(1);

pub type Feed = broadcast::Receiver<Arc<ServerMsg>>;

pub struct Hub {
    inner: Mutex<Inner>,
    tx: broadcast::Sender<Arc<ServerMsg>>,
    pub read: SqlitePool,
}

struct Inner {
    conn: SqliteConnection,
    live: HashMap<String, Live>,
}

/// The turn a chat is running.
struct Live {
    turn: String,
    bot: protocol::Bot,
    parts: Vec<Part>,
    saved_at: Instant,
}

/// A chat with what a runner needs to start its agent.
#[derive(Debug, Clone)]
pub struct ChatRow {
    pub id: String,
    pub owner: String,
    pub bot: protocol::Bot,
    pub engine: String,
    pub session_id: String,
    pub session_started: bool,
}

impl Hub {
    pub fn new(conn: SqliteConnection, read: SqlitePool) -> Self {
        let (tx, _) = broadcast::channel(1024);
        Hub { inner: Mutex::new(Inner { conn, live: HashMap::new() }), tx, read }
    }

    /// The owner, with one bot and one chat on a new database.
    pub async fn ensure_owner(&self, script: bool) -> anyhow::Result<Person> {
        let mut inner = self.inner.lock().await;
        let conn = &mut inner.conn;
        if let Some(row) = sqlx::query("SELECT id, name FROM people ORDER BY created_at LIMIT 1").fetch_optional(&mut *conn).await? {
            return Ok(Person { id: row.get(0), name: row.get(1) });
        }
        let now = now_ms();
        let person = Person { id: new_id(), name: "Owner".into() };
        let (bot, chat) = (new_id(), new_id());
        let engine = if script { "script" } else { "claude" };
        let mut tx = sqlx::Connection::begin(&mut *conn).await?;
        sqlx::query("INSERT INTO people (id, name, created_at) VALUES (?, ?, ?)")
            .bind(&person.id)
            .bind(&person.name)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO bots (id, owner, name, engine, created_at) VALUES (?, ?, 'Claude', ?, ?)")
            .bind(&bot)
            .bind(&person.id)
            .bind(engine)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO chats (id, owner, bot, title, session_id, created_at) VALUES (?, ?, ?, 'Claude', ?, ?)")
            .bind(&chat)
            .bind(&person.id)
            .bind(&bot)
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(now)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(person)
    }

    pub async fn person(&self, id: &str) -> anyhow::Result<Option<Person>> {
        let row = sqlx::query("SELECT id, name FROM people WHERE id = ?").bind(id).fetch_optional(&self.read).await?;
        Ok(row.map(|r| Person { id: r.get(0), name: r.get(1) }))
    }

    /// The chats a person may see. Every record has an owner; for now only the owner sees a chat.
    pub async fn chats(&self, person: &str) -> anyhow::Result<Vec<protocol::Chat>> {
        let rows = sqlx::query("SELECT id, title, bot FROM chats WHERE owner = ? ORDER BY created_at")
            .bind(person)
            .fetch_all(&self.read)
            .await?;
        let inner = self.inner.lock().await;
        Ok(rows
            .into_iter()
            .map(|r| {
                let id: String = r.get(0);
                let running_turn = inner.live.get(&id).map(|l| l.turn.clone());
                protocol::Chat { id, title: r.get(1), bot: r.get(2), running_turn }
            })
            .collect())
    }

    pub async fn bots(&self, person: &str) -> anyhow::Result<Vec<protocol::Bot>> {
        let rows = sqlx::query("SELECT id, name FROM bots WHERE owner = ? ORDER BY created_at")
            .bind(person)
            .fetch_all(&self.read)
            .await?;
        Ok(rows.into_iter().map(|r| protocol::Bot { id: r.get(0), name: r.get(1) }).collect())
    }

    pub async fn chat(&self, id: &str) -> anyhow::Result<Option<ChatRow>> {
        let row = sqlx::query(
            "SELECT c.id, c.owner, b.id, b.name, b.engine, c.session_id, c.session_started
             FROM chats c JOIN bots b ON b.id = c.bot WHERE c.id = ?",
        )
        .bind(id)
        .fetch_optional(&self.read)
        .await?;
        Ok(row.map(|r| ChatRow {
            id: r.get(0),
            owner: r.get(1),
            bot: protocol::Bot { id: r.get(2), name: r.get(3) },
            engine: r.get(4),
            session_id: r.get(5),
            session_started: r.get::<i64, _>(6) != 0,
        }))
    }

    /// Whether `person` may see what happens in `chat`. The one place the access rule lives.
    pub async fn can_see(&self, person: &str, chat: &str) -> bool {
        matches!(self.chat(chat).await, Ok(Some(c)) if c.owner == person)
    }

    /// `hello`, the saved changes after `since`, and the turns running now, followed by the live feed.
    pub async fn subscribe(&self, since: Option<u64>) -> anyhow::Result<(Vec<ServerMsg>, Feed)> {
        let mut inner = self.inner.lock().await;
        let rev = current_rev(&mut inner.conn).await?;
        let mut out = vec![ServerMsg::Hello {
            rev,
            min_app: protocol::MIN_APP.into(),
            server_version: env!("CARGO_PKG_VERSION").into(),
        }];
        let rows = sqlx::query("SELECT payload FROM events WHERE rev > ? ORDER BY rev")
            .bind(since.unwrap_or(0) as i64)
            .fetch_all(&mut inner.conn)
            .await?;
        for row in rows {
            out.push(serde_json::from_str(row.get::<&str, _>(0))?);
        }
        for (chat, live) in &inner.live {
            out.push(ServerMsg::TurnSnapshot {
                chat: chat.clone(),
                turn: live.turn.clone(),
                bot: live.bot.id.clone(),
                parts: live.parts.clone(),
            });
        }
        let feed = self.tx.subscribe();
        Ok((out, feed))
    }

    /// Saves a person's message. With a nonce seen before in this chat it returns the saved one and
    /// `created: false`, so a retried send never starts a second turn.
    pub async fn add_person_message(&self, chat: &str, person: &Person, nonce: &str, text: &str) -> anyhow::Result<protocol::Sent> {
        let mut inner = self.inner.lock().await;
        let existing = sqlx::query("SELECT id, rev FROM messages WHERE chat = ? AND client_nonce = ?")
            .bind(chat)
            .bind(nonce)
            .fetch_optional(&mut inner.conn)
            .await?;
        if let Some(row) = existing {
            let id: String = row.get(0);
            let rev: i64 = row.get(1);
            let message = load_message(&mut inner.conn, &id).await?;
            return Ok(protocol::Sent { message, rev: rev as u64, created: false });
        }
        let message = ChatMessage {
            id: new_id(),
            chat: chat.into(),
            author: Author::Person { id: person.id.clone(), name: person.name.clone() },
            parts: vec![Part::Text { text: text.into() }],
            created_at: now_ms(),
            turn: None,
            client_nonce: Some(nonce.into()),
            status: MessageStatus::Done,
            error: None,
        };
        let rev = self.commit_message(&mut inner, &message).await?;
        Ok(protocol::Sent { message, rev, created: true })
    }

    /// Opens a turn: saved as running, so a restart finds and closes it.
    pub async fn start_turn(&self, chat: &ChatRow) -> anyhow::Result<String> {
        let mut inner = self.inner.lock().await;
        let turn = new_id();
        sqlx::query("INSERT INTO turns (id, chat, bot, status, started_at) VALUES (?, ?, ?, 'running', ?)")
            .bind(&turn)
            .bind(&chat.id)
            .bind(&chat.bot.id)
            .bind(now_ms())
            .execute(&mut inner.conn)
            .await?;
        inner.live.insert(
            chat.id.clone(),
            Live { turn: turn.clone(), bot: chat.bot.clone(), parts: vec![], saved_at: Instant::now() },
        );
        let _ = self.tx.send(Arc::new(ServerMsg::TurnStarted { chat: chat.id.clone(), turn: turn.clone(), bot: chat.bot.id.clone() }));
        Ok(turn)
    }

    /// Notes that the agent created its session, so a later process resumes it instead of creating it again.
    /// Saved only once the agent says so: a turn that failed before that must not leave a session to resume
    /// that never existed.
    pub async fn mark_session_started(&self, chat: &str) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().await;
        sqlx::query("UPDATE chats SET session_started = 1 WHERE id = ?").bind(chat).execute(&mut inner.conn).await?;
        Ok(())
    }

    pub async fn text(&self, chat: &str, text: &str) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().await;
        let Inner { conn, live } = &mut *inner;
        let Some(l) = live.get_mut(chat) else { return Ok(()) };
        match l.parts.last_mut() {
            Some(Part::Text { text: t }) => t.push_str(text),
            _ => l.parts.push(Part::Text { text: text.into() }),
        }
        let _ = self.tx.send(Arc::new(ServerMsg::Delta { chat: chat.into(), turn: l.turn.clone(), text: text.into() }));
        if l.saved_at.elapsed() >= SAVE_EVERY {
            save_parts(conn, l).await?;
        }
        Ok(())
    }

    pub async fn tool(&self, chat: &str, id: &str, name: Option<&str>, status: ToolStatus) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().await;
        let Inner { conn, live } = &mut *inner;
        let Some(l) = live.get_mut(chat) else { return Ok(()) };
        let existing = l.parts.iter_mut().find_map(|p| match p {
            Part::Tool { id: i, name, status: s } if i == id => Some((name.clone(), s)),
            _ => None,
        });
        let name = match existing {
            Some((n, s)) => {
                *s = status;
                n
            }
            None => {
                let n = name.unwrap_or("tool").to_owned();
                l.parts.push(Part::Tool { id: id.into(), name: n.clone(), status });
                n
            }
        };
        let _ = self.tx.send(Arc::new(ServerMsg::Tool { chat: chat.into(), turn: l.turn.clone(), id: id.into(), name, status }));
        save_parts(conn, l).await
    }

    /// Closes the running turn with the bot's message.
    pub async fn end_turn(&self, chat: &str, end: &End) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().await;
        let Some(live) = inner.live.remove(chat) else { return Ok(()) };
        let (status, error) = match end {
            End::Done => (MessageStatus::Done, None),
            End::Stopped => (MessageStatus::Stopped, None),
            End::Failed(e) => (MessageStatus::Failed, Some(e.clone())),
        };
        let message = bot_message(chat, &live.turn, &live.bot, live.parts, status, error);
        self.close_turn(&mut inner, &live.turn, &message).await
    }

    /// Turns a previous run left running end as interrupted, each with the bot message written so far.
    pub async fn interrupt_leftover_turns(&self) -> anyhow::Result<usize> {
        let mut inner = self.inner.lock().await;
        let rows = sqlx::query(
            "SELECT t.id, t.chat, t.parts, b.id, b.name FROM turns t JOIN bots b ON b.id = t.bot WHERE t.status = 'running'",
        )
        .fetch_all(&mut inner.conn)
        .await?;
        for row in &rows {
            let turn: String = row.get(0);
            let chat: String = row.get(1);
            let parts: Vec<Part> = serde_json::from_str(row.get::<&str, _>(2)).unwrap_or_default();
            let bot = protocol::Bot { id: row.get(3), name: row.get(4) };
            let message = bot_message(&chat, &turn, &bot, parts, MessageStatus::Interrupted, None);
            self.close_turn(&mut inner, &turn, &message).await?;
        }
        Ok(rows.len())
    }

    /// Saves a message with its change-log entry in one transaction, then broadcasts it.
    async fn commit_message(&self, inner: &mut Inner, message: &ChatMessage) -> anyhow::Result<u64> {
        let mut tx = sqlx::Connection::begin(&mut inner.conn).await?;
        let (rev, event) = write_message(&mut tx, message).await?;
        tx.commit().await?;
        let _ = self.tx.send(Arc::new(event));
        Ok(rev)
    }

    /// Ends a turn with its bot message in one transaction, so a turn is never closed without its message.
    async fn close_turn(&self, inner: &mut Inner, turn: &str, message: &ChatMessage) -> anyhow::Result<()> {
        let mut tx = sqlx::Connection::begin(&mut inner.conn).await?;
        sqlx::query("UPDATE turns SET status = ?, parts = ?, error = ?, ended_at = ? WHERE id = ?")
            .bind(status_str(message.status))
            .bind(serde_json::to_string(&message.parts)?)
            .bind(&message.error)
            .bind(now_ms())
            .bind(turn)
            .execute(&mut *tx)
            .await?;
        let (_, event) = write_message(&mut tx, message).await?;
        tx.commit().await?;
        let _ = self.tx.send(Arc::new(event));
        Ok(())
    }
}

/// Writes a message, its change-log entry and its search row. The caller commits and broadcasts.
async fn write_message(tx: &mut SqliteConnection, message: &ChatMessage) -> anyhow::Result<(u64, ServerMsg)> {
    let now = now_ms();
    let rev: i64 = sqlx::query_scalar("INSERT INTO events (chat, payload, created_at) VALUES (?, '', ?) RETURNING rev")
        .bind(&message.chat)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
    let event = ServerMsg::Message { rev: rev as u64, message: message.clone() };
    sqlx::query("UPDATE events SET payload = ? WHERE rev = ?")
        .bind(serde_json::to_string(&event)?)
        .bind(rev)
        .execute(&mut *tx)
        .await?;
    let text = plain_text(&message.parts);
    let (kind, author) = match &message.author {
        Author::Person { id, .. } => ("person", id.clone()),
        Author::Bot { id, .. } => ("bot", id.clone()),
        Author::Unknown => anyhow::bail!("a message needs an author"),
    };
    sqlx::query(
        "INSERT INTO messages (id, chat, author_kind, author_id, parts, text, status, error, turn, client_nonce, created_at, rev)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&message.id)
    .bind(&message.chat)
    .bind(kind)
    .bind(author)
    .bind(serde_json::to_string(&message.parts)?)
    .bind(&text)
    .bind(status_str(message.status))
    .bind(&message.error)
    .bind(&message.turn)
    .bind(&message.client_nonce)
    .bind(message.created_at)
    .bind(rev)
    .execute(&mut *tx)
    .await?;
    if !text.is_empty() {
        sqlx::query("INSERT INTO messages_fts (folded, message) VALUES (?, ?)")
            .bind(search::fold(&text))
            .bind(&message.id)
            .execute(&mut *tx)
            .await?;
    }
    Ok((rev as u64, event))
}

async fn current_rev(conn: &mut SqliteConnection) -> anyhow::Result<u64> {
    let rev: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(rev), 0) FROM events").fetch_one(conn).await?;
    Ok(rev as u64)
}

async fn save_parts(conn: &mut SqliteConnection, live: &mut Live) -> anyhow::Result<()> {
    sqlx::query("UPDATE turns SET parts = ? WHERE id = ?")
        .bind(serde_json::to_string(&live.parts)?)
        .bind(&live.turn)
        .execute(conn)
        .await?;
    live.saved_at = Instant::now();
    Ok(())
}

async fn load_message(conn: &mut SqliteConnection, id: &str) -> anyhow::Result<ChatMessage> {
    let payload: String = sqlx::query_scalar(
        "SELECT e.payload FROM messages m JOIN events e ON e.rev = m.rev WHERE m.id = ?",
    )
    .bind(id)
    .fetch_one(conn)
    .await?;
    match serde_json::from_str(&payload)? {
        ServerMsg::Message { message, .. } => Ok(message),
        _ => anyhow::bail!("event of message {id} is not a message"),
    }
}

fn bot_message(chat: &str, turn: &str, bot: &protocol::Bot, mut parts: Vec<Part>, status: MessageStatus, error: Option<String>) -> ChatMessage {
    // A tool call still open when the turn ends never got its result.
    for p in &mut parts {
        if let Part::Tool { status: s @ ToolStatus::Running, .. } = p {
            *s = if status == MessageStatus::Done { ToolStatus::Completed } else { ToolStatus::Failed };
        }
    }
    ChatMessage {
        id: new_id(),
        chat: chat.into(),
        author: Author::Bot { id: bot.id.clone(), name: bot.name.clone() },
        parts,
        created_at: now_ms(),
        turn: Some(turn.into()),
        client_nonce: None,
        status,
        error,
    }
}

fn plain_text(parts: &[Part]) -> String {
    parts
        .iter()
        .filter_map(|p| match p {
            Part::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn status_str(s: MessageStatus) -> &'static str {
    match s {
        MessageStatus::Done => "done",
        MessageStatus::Stopped => "stopped",
        MessageStatus::Interrupted => "interrupted",
        MessageStatus::Failed => "failed",
        MessageStatus::Unknown => "unknown",
    }
}
