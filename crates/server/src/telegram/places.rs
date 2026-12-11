//! Where a chat of the bot is talked to on Telegram: the paired account's private chat with the bot, or a group (and
//! its forum topic) the account spoke to the bot in. Each group has a chat of its own, so what is said in one place
//! is answered there and nowhere else.

use super::{Client, Link, load};
use crate::App;
use anyhow::Context;
use sqlx::Row;

pub(super) struct Place {
    /// The bot's chat its words go into.
    pub chat: String,
    pub tg_chat: i64,
    /// The forum topic, in a group with topics.
    pub thread: Option<i64>,
    /// The account's last message in a group, which answers reply to.
    pub reply: Option<i64>,
    /// The time of the last answer sent there.
    pub delivered_at: i64,
    pub group: bool,
}

impl Place {
    /// A client that writes there.
    pub fn client(&self, app: &App, link: &Link) -> Client {
        Client::new(app, &link.token).placed(self.thread, self.reply)
    }
}

/// The link's private chat, once it is paired and has a chat.
pub(super) fn private(link: &Link) -> Option<Place> {
    let (Some(chat), Some(_), Some(tg_chat)) = (&link.chat, link.paired_user, link.tg_chat) else { return None };
    Some(Place { chat: chat.clone(), tg_chat, thread: None, reply: None, delivered_at: link.delivered_at, group: false })
}

fn group_of(r: &sqlx::sqlite::SqliteRow) -> Place {
    let thread: i64 = r.get("tg_thread");
    Place { chat: r.get("chat"), tg_chat: r.get("tg_chat"), thread: (thread != 0).then_some(thread), reply: r.get("reply"), delivered_at: r.get("delivered_at"), group: true }
}

/// The link's groups.
pub(super) async fn groups(app: &App, bot: &str) -> Vec<Place> {
    let rows = sqlx::query("SELECT chat, tg_chat, tg_thread, reply, delivered_at FROM telegram_group_chats WHERE bot = ?").bind(bot).fetch_all(&app.hub.read).await.unwrap_or_default();
    rows.iter().map(group_of).collect()
}

/// The group (and topic) of the link, if the account spoke to the bot there before.
pub(super) async fn group(app: &App, bot: &str, tg_chat: i64, thread: Option<i64>) -> anyhow::Result<Option<Place>> {
    let row = sqlx::query("SELECT chat, tg_chat, tg_thread, reply, delivered_at FROM telegram_group_chats WHERE bot = ? AND tg_chat = ? AND tg_thread = ?")
        .bind(bot)
        .bind(tg_chat)
        .bind(thread.unwrap_or(0))
        .fetch_optional(&app.hub.read)
        .await?;
    Ok(row.as_ref().map(group_of))
}

/// The same place read again, for its newest mark of what was sent.
pub(super) async fn again(app: &App, link: &Link, place: &Place) -> Option<Place> {
    if place.group {
        group(app, &link.bot, place.tg_chat, place.thread).await.ok().flatten()
    } else {
        private(&load(app, &link.bot).await.ok().flatten()?)
    }
}

/// The paired link and the place that write into `chat`, if one does.
pub(super) async fn of_chat(app: &App, chat: &str) -> Option<(Link, Place)> {
    let private_bot: Option<String> = sqlx::query_scalar("SELECT bot FROM telegram_links WHERE chat = ? AND paired_user IS NOT NULL AND tg_chat IS NOT NULL")
        .bind(chat)
        .fetch_optional(&app.hub.read)
        .await
        .ok()
        .flatten();
    if let Some(bot) = private_bot {
        let link = load(app, &bot).await.ok().flatten()?;
        let place = private(&link)?;
        return Some((link, place));
    }
    let row = sqlx::query("SELECT bot, chat, tg_chat, tg_thread, reply, delivered_at FROM telegram_group_chats WHERE chat = ?").bind(chat).fetch_optional(&app.hub.read).await.ok().flatten()?;
    let link = load(app, row.get("bot")).await.ok().flatten().filter(|l| l.paired_user.is_some())?;
    Some((link, group_of(&row)))
}

/// Notes that answers up to `at` were sent to `place`.
pub(super) async fn delivered(app: &App, link: &Link, place: &Place, at: i64) {
    let mut w = app.hub.writer().await;
    let done = if place.group {
        sqlx::query("UPDATE telegram_group_chats SET delivered_at = MAX(delivered_at, ?) WHERE bot = ? AND tg_chat = ? AND tg_thread = ?")
            .bind(at)
            .bind(&link.bot)
            .bind(place.tg_chat)
            .bind(place.thread.unwrap_or(0))
            .execute(&mut *w)
            .await
    } else {
        sqlx::query("UPDATE telegram_links SET delivered_at = MAX(delivered_at, ?) WHERE bot = ?").bind(at).bind(&link.bot).execute(&mut *w).await
    };
    if let Err(e) = done {
        tracing::warn!(bot = link.bot, "cannot mark a Telegram answer sent: {e}");
    }
}

/// The group's chat for the account's message `reply` there: the one it has, or a new one (also with `fresh`, for
/// `/new`), named after the group.
pub(super) async fn group_chat(app: &App, link: &Link, tg_chat: i64, thread: Option<i64>, title: &str, reply: i64, fresh: bool) -> anyhow::Result<crate::hub::ChatRow> {
    let had = group(app, &link.bot, tg_chat, thread).await?;
    if !fresh && let Some(place) = &had && let Some(row) = app.hub.chat(&place.chat).await?.filter(|r| r.owner == link.person) {
        let mut w = app.hub.writer().await;
        sqlx::query("UPDATE telegram_group_chats SET reply = ? WHERE bot = ? AND tg_chat = ? AND tg_thread = ?")
            .bind(reply)
            .bind(&link.bot)
            .bind(tg_chat)
            .bind(thread.unwrap_or(0))
            .execute(&mut *w)
            .await?;
        return Ok(row);
    }
    let made = app.hub.create_chat(&link.person, &link.bot, title).await?;
    {
        let mut w = app.hub.writer().await;
        sqlx::query(
            "INSERT INTO telegram_group_chats (bot, tg_chat, tg_thread, chat, reply, delivered_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (bot, tg_chat, tg_thread) DO UPDATE SET chat = excluded.chat, reply = excluded.reply,
                 delivered_at = MAX(telegram_group_chats.delivered_at, excluded.delivered_at)",
        )
        .bind(&link.bot)
        .bind(tg_chat)
        .bind(thread.unwrap_or(0))
        .bind(&made.id)
        .bind(reply)
        .bind(crate::now_ms())
        .execute(&mut *w)
        .await?;
    }
    app.hub.chat(&made.id).await?.context("the chat just made is gone")
}
