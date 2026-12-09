//! What the tools that make pictures and videos share. Each one is paid for with a provider key the bot's owner saved,
//! so a turn makes only a few (a looping bot must not run up a bill), what a provider says back is kept clear of the
//! key, and what was made is handed to the person in the chat as a file of the bot's.

use crate::App;
use crate::hub::ChatRow;
use crate::mcp::Caller;
use anyhow::{Context, bail};
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

/// A provider's address and the headers that carry the owner's key.
pub struct Key {
    pub provider: &'static str,
    pub base: String,
    pub headers: Vec<(String, String)>,
    secret: String,
}

impl Key {
    /// `text` with the key put out of sight: a provider may echo the request back, and the key must not reach the bot.
    pub fn hide(&self, text: &str) -> String {
        if self.secret.is_empty() { text.to_owned() } else { text.replace(&self.secret, "***") }
    }

    pub fn request(&self, http: &reqwest::Client, method: reqwest::Method, url: &str) -> reqwest::RequestBuilder {
        let mut r = http.request(method, url);
        for (k, v) in &self.headers {
            r = r.header(k, v);
        }
        r
    }
}

/// Whose keys pay: the bot's owner, as for the bot's own model.
fn payer(chat: &ChatRow) -> &str {
    chat.bot.owner.as_deref().unwrap_or(&chat.owner)
}

/// The first of `providers` the owner saved a key for.
pub async fn owner_key(app: &App, chat: &ChatRow, providers: &[&'static str]) -> anyhow::Result<Option<Key>> {
    let owner = payer(chat);
    for provider in providers {
        let Some((sealed, base_url)) = app.hub.provider_key(owner, provider).await? else { continue };
        let secret = app.secrets.open(&sealed, &crate::secrets::provider_bound(owner, provider)).with_context(|| format!("the key for {provider} cannot be read"))?;
        let given = engine::codezal::Provider { id: (*provider).to_owned(), api_key: secret.clone(), base_url };
        let (_, base, headers) = engine::codezal::endpoint(&given);
        return Ok(Some(Key { provider, base, headers, secret }));
    }
    Ok(None)
}

/// Whether the owner has a key for any of `providers`, without opening it: for deciding what to offer.
pub async fn has_key(app: &App, caller: &Caller, providers: &[&str]) -> bool {
    let Ok(Some(chat)) = app.hub.chat(&caller.chat).await else { return false };
    let owner = payer(&chat);
    for p in providers {
        if matches!(app.hub.provider_key(owner, p).await, Ok(Some(_))) {
            return true;
        }
    }
    false
}

/// A chat and one of these tools, and the latest turn it made something in with how many it made.
type Made = HashMap<(String, String), (String, u32)>;

/// What each chat's latest turn has made, by tool. Only the latest turn of a chat is kept, so it does not grow.
static MADE: Mutex<Option<Made>> = Mutex::new(None);

/// Counts one thing `tool` makes in the chat's running turn; an error when the turn has made `max` already.
pub async fn count(app: &App, caller: &Caller, tool: &str, max: u32) -> anyhow::Result<()> {
    let turn = app.hub.running_turn(&caller.chat).await.unwrap_or_default();
    if counted(&caller.chat, tool, &turn, max) {
        Ok(())
    } else {
        bail!("This turn has already made {max} with {tool}; each one is paid for. Ask the person before making more.")
    }
}

fn counted(chat: &str, tool: &str, turn: &str, max: u32) -> bool {
    let mut guard = MADE.lock().unwrap_or_else(PoisonError::into_inner);
    let entry = guard.get_or_insert_with(HashMap::new).entry((chat.to_owned(), tool.to_owned())).or_insert_with(|| (turn.to_owned(), 0));
    if entry.0 != turn {
        *entry = (turn.to_owned(), 0);
    }
    if entry.1 >= max {
        return false;
    }
    entry.1 += 1;
    true
}

/// `2026-12-09-153045` (UTC): a name that sorts by when the thing was made.
pub fn stamp() -> String {
    jiff::Timestamp::now().strftime("%Y-%m-%d-%H%M%S").to_string()
}

/// Keeps `data` in the bot's folder under `made/`, for it to work on, and shows it in the chat as the bot's file.
/// The copy is written first: what was paid for is kept even when it is too large for a chat. Gives the name it was
/// shown under, if it was, and its path in the bot's folder.
pub async fn hand_over(app: &App, caller: &Caller, name: &str, mime: &str, data: axum::body::Bytes) -> anyhow::Result<(Option<String>, String)> {
    let dir = crate::project_dir::bot_dir(&app.config.data_dir, &caller.bot).join("made");
    tokio::fs::create_dir_all(&dir).await?;
    let name = &free_name(&dir, name);
    tokio::fs::write(dir.join(name), &data).await?;
    let rel = format!("made/{name}");
    let info = match crate::files::save(app, &caller.person, name, Some(mime), axum::body::Body::from(data)).await {
        Ok(i) => i,
        Err(crate::files::Refused::TooLarge) => return Ok((None, rel)),
        Err(crate::files::Refused::BadName) => bail!("The file could not be named."),
        Err(crate::files::Refused::Other(e)) => return Err(e),
    };
    let (_, bot) = app.hub.bot(&caller.bot).await?.context("this bot is gone")?;
    app.hub.add_bot_file(&caller.chat, &bot, &info).await?;
    Ok((Some(info.name), rel))
}

/// `name`, or `name-2`, `name-3`… before its extension when the folder has one by that name: two things made in the
/// same second must not overwrite each other.
fn free_name(dir: &std::path::Path, name: &str) -> String {
    let (stem, ext) = name.rsplit_once('.').map_or((name, String::new()), |(s, e)| (s, format!(".{e}")));
    let mut candidate = name.to_owned();
    let mut n = 2;
    while dir.join(&candidate).exists() {
        candidate = format!("{stem}-{n}{ext}");
        n += 1;
    }
    candidate
}

/// What the bot is told of a file it made with `provider`.
pub fn handed(what: &str, provider: &str, shown: Option<String>, path: &str) -> String {
    match shown {
        Some(name) => format!("Made the {what} with {provider} and showed it in the chat as {name}; a copy is at {path} in your folder."),
        None => format!(
            "Made the {what} with {provider}, but it is larger than a chat holds ({} MB), so it was not shown; it is at {path} in your folder.",
            crate::files::MAX_BYTES >> 20
        ),
    }
}

/// The error a provider answered with, in its words, or its status.
pub fn provider_error(v: &serde_json::Value, status: reqwest::StatusCode) -> String {
    v.pointer("/error/message")
        .and_then(serde_json::Value::as_str)
        .or_else(|| v.get("error").and_then(serde_json::Value::as_str))
        .map_or_else(|| format!("HTTP {status}"), str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::counted;

    #[test]
    fn a_turn_makes_only_so_many_and_the_next_turn_starts_again() {
        assert!(counted("c", "image_create", "t1", 2));
        assert!(counted("c", "image_create", "t1", 2));
        assert!(!counted("c", "image_create", "t1", 2));
        assert!(counted("c", "video_create", "t1", 2), "each tool counts on its own");
        assert!(counted("c", "image_create", "t2", 2));
    }

    #[test]
    fn a_second_file_by_the_same_name_gets_a_number() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(super::free_name(dir.path(), "picture-1.png"), "picture-1.png");
        std::fs::write(dir.path().join("picture-1.png"), b"").unwrap();
        assert_eq!(super::free_name(dir.path(), "picture-1.png"), "picture-1-2.png");
    }
}
