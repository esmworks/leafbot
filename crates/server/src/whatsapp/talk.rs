//! Talking to a bot in WhatsApp's "Message yourself" chat: what the person writes there goes to the bot they picked
//! with `/bot <name>`, and its answers come back there. Only the linked account's own chat with itself, so nobody
//! else reaches a bot this way. What the server sends there comes back as the person's own message too; those are
//! known by their ids and left alone, and a run of messages too fast for a person to write (another bot answering
//! on the same number) pauses the talk for a while.

use crate::App;
use anyhow::Context;
use i18n::{Key, Text};
use protocol::{Author, ChatMessage, MessageStatus, Part, ServerMsg};
use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};

use super::Incoming;

/// How many requests may come how fast before the talk pauses, and for how long it pauses.
const LIMITS: [(i64, usize); 2] = [(60_000, 8), (600_000, 30)];
const PAUSE_MS: i64 = 10 * 60_000;
/// How many of the server's own messages are remembered, per link.
const SENT_KEPT: usize = 200;

#[derive(Default)]
struct Talk {
    sent: VecDeque<String>,
    asked: VecDeque<i64>,
    paused_until: i64,
}

static TALKS: LazyLock<Mutex<HashMap<String, Talk>>> = LazyLock::new(Default::default);

fn with<T>(link: &str, f: impl FnOnce(&mut Talk) -> T) -> T {
    let mut all = TALKS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    f(all.entry(link.to_owned()).or_default())
}

/// The person's own words in a direct chat: what may be a message to a bot.
pub struct Said {
    chat: String,
    id: String,
    text: String,
}

/// The message as one the person wrote themselves in a direct chat, or none.
pub fn mine(m: &Incoming) -> Option<Said> {
    (m.from_me && !m.group).then(|| Said { chat: m.chat.clone(), id: m.id.clone(), text: m.text.clone() })
}

/// Whether the message is one to a bot (the person's own words in their chat with themselves), which is then taken
/// care of here and not kept with the chats a link reads.
pub async fn heard(app: &App, link: &str, m: &Said) -> bool {
    let Ok(Some(row)) = super::row(app, link).await else { return false };
    if row.number.as_deref() != Some(m.chat.as_str()) {
        return false;
    }
    if with(link, |t| t.sent.contains(&m.id)) {
        return true;
    }
    if let Err(e) = take(app, link, &row.person, m).await {
        tracing::warn!(link, "cannot pass a WhatsApp message to a bot: {e:#}");
    }
    true
}

async fn take(app: &App, link: &str, person: &str, m: &Said) -> anyhow::Result<()> {
    let locale = app.locale_of(person);
    let text = m.text.trim();
    if let Some(rest) = text.strip_prefix("/bot").filter(|r| r.is_empty() || r.starts_with(char::is_whitespace)) {
        let words = pick(app, link, person, rest.trim()).await?;
        return say(app, link, &m.chat, &words.render(locale)).await;
    }
    if text.is_empty() {
        return Ok(());
    }
    let talk: Option<(String, String)> = sqlx::query_as("SELECT bot, chat FROM whatsapp_talk WHERE link = ?").bind(link).fetch_optional(&app.hub.read).await?;
    let Some((bot, chat)) = talk else {
        let names = own_bots(app, person).await?.into_iter().map(|(_, n)| n).collect::<Vec<_>>().join(", ");
        return say(app, link, &m.chat, &Text::with(Key::WhatsappTalkPick, [("bots", names)]).render(locale)).await;
    };
    let now = crate::now_ms();
    let held = with(link, |t| {
        if now < t.paused_until {
            return Some(false);
        }
        t.asked.push_back(now);
        while t.asked.front().is_some_and(|at| now - at > LIMITS[1].0) {
            t.asked.pop_front();
        }
        let flood = LIMITS.iter().any(|(ms, count)| t.asked.iter().filter(|at| now - **at <= *ms).count() > *count);
        if flood {
            t.paused_until = now + PAUSE_MS;
            t.asked.clear();
            return Some(true);
        }
        None
    });
    match held {
        Some(true) => return say(app, link, &m.chat, &Text::from(Key::WhatsappTalkPaused).render(locale)).await,
        Some(false) => return Ok(()),
        None => {}
    }
    let me = app.hub.person(person).await?.context("the link's person is gone")?;
    let row = match app.hub.chat(&chat).await? {
        Some(row) if row.owner == person && row.bot.id == bot && !row.archived => row,
        _ => {
            let made = app.hub.create_chat(person, &bot, "WhatsApp").await?;
            set(app, link, &bot, &made.id).await?;
            app.hub.chat(&made.id).await?.context("the chat just made is gone")?
        }
    };
    let nonce = format!("whatsapp:{}:{}", m.chat, m.id);
    if let Err(crate::api::Failure(_, _, why)) = crate::api::deliver(app, &me, &row, &nonce, text, vec![], None).await {
        say(app, link, &m.chat, &why.render(locale)).await?;
    }
    Ok(())
}

/// Picks the bot the words go to by its name; without one, or with one not found, names the person's bots.
async fn pick(app: &App, link: &str, person: &str, name: &str) -> anyhow::Result<Text> {
    let bots = own_bots(app, person).await?;
    let names = bots.iter().map(|(_, n)| n.as_str()).collect::<Vec<_>>().join(", ");
    let wanted = name.to_lowercase();
    let Some((bot, bot_name)) = bots.iter().find(|(_, n)| !wanted.is_empty() && n.to_lowercase() == wanted).cloned() else {
        return Ok(Text::with(Key::WhatsappTalkPick, [("bots", names)]));
    };
    let chat = app.hub.create_chat(person, &bot, "WhatsApp").await?;
    set(app, link, &bot, &chat.id).await?;
    Ok(Text::with(Key::WhatsappTalkPicked, [("bot", bot_name)]))
}

async fn set(app: &App, link: &str, bot: &str, chat: &str) -> anyhow::Result<()> {
    let mut w = app.hub.writer().await;
    sqlx::query(
        "INSERT INTO whatsapp_talk (link, bot, chat, delivered_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (link) DO UPDATE SET bot = excluded.bot, chat = excluded.chat, delivered_at = excluded.delivered_at",
    )
    .bind(link)
    .bind(bot)
    .bind(chat)
    .bind(crate::now_ms())
    .execute(&mut *w)
    .await?;
    Ok(())
}

async fn own_bots(app: &App, person: &str) -> anyhow::Result<Vec<(String, String)>> {
    Ok(sqlx::query_as("SELECT id, name FROM bots WHERE owner = ? AND archived_at IS NULL ORDER BY created_at, id").bind(person).fetch_all(&app.hub.read).await?)
}

/// Sends words to the chat with oneself, remembering them so they are not read back as the person's.
async fn say(app: &App, link: &str, chat: &str, text: &str) -> anyhow::Result<()> {
    let session = app.whatsapp.session(link).context("WhatsApp is not connected")?;
    let id = session.send_text(chat, text).await?;
    with(link, |t| {
        t.sent.push_back(id);
        while t.sent.len() > SENT_KEPT {
            t.sent.pop_front();
        }
    });
    Ok(())
}

/// A bot's finished answer in a chat someone talks to over WhatsApp goes back to their chat with themselves.
pub async fn on_event(app: &App, msg: &ServerMsg) {
    let ServerMsg::Message { message, .. } = msg else { return };
    if !matches!(message.author, Author::Bot { .. }) || matches!(message.status, MessageStatus::Unknown) {
        return;
    }
    let talk: Option<(String, i64)> = sqlx::query_as("SELECT link, delivered_at FROM whatsapp_talk WHERE chat = ?").bind(&message.chat).fetch_optional(&app.hub.read).await.ok().flatten();
    let Some((link, delivered_at)) = talk else { return };
    if message.created_at <= delivered_at {
        return;
    }
    if let Err(e) = answer(app, &link, message).await {
        tracing::warn!(link, "cannot send a bot's answer to WhatsApp: {e:#}");
    }
}

async fn answer(app: &App, link: &str, message: &ChatMessage) -> anyhow::Result<()> {
    let row = super::row(app, link).await?.context("the link is gone")?;
    let number = row.number.context("the link has no number yet")?;
    let mut text = message.parts.iter().filter_map(|p| if let Part::Text { text } = p { Some(text.as_str()) } else { None }).collect::<Vec<_>>().join("\n\n");
    if message.status == MessageStatus::Failed {
        let why = Text::with(Key::ChatAppFailed, [("why", message.error.clone().unwrap_or_default())]).render(app.locale_of(&row.person));
        text = if text.trim().is_empty() { why } else { format!("{text}\n\n{why}") };
    }
    {
        let mut w = app.hub.writer().await;
        sqlx::query("UPDATE whatsapp_talk SET delivered_at = MAX(delivered_at, ?) WHERE link = ?").bind(message.created_at).bind(link).execute(&mut *w).await?;
    }
    if text.trim().is_empty() {
        return Ok(());
    }
    say(app, link, &number, text.trim()).await
}
