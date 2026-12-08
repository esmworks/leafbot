//! What bots remember: notes about a bot's work, seen in that bot's chats, and notes about a person, seen by all
//! of the person's bots.
//!
//! A note is either always given to the agent (in its instructions, within a byte budget per scope) or found with
//! `memory_search`. Search is SQLite FTS5 over the folded text (see `search.rs`), ranked by bm25; any word may match,
//! and words of six letters or more also match by their stem (all but the last three letters, at least four), so
//! Turkish suffixes (`kestaneler`, `kestaneyi`) find each other. There are no embeddings.

use crate::hub::Hub;
use crate::search::fold;
use i18n::{Key, Locale, Text};
use protocol::Note;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

/// The longest note, in characters.
pub const TEXT_MAX: usize = 2000;
/// The most notes of one scope.
pub const PER_SCOPE: i64 = 500;
/// Bytes of text the notes that are always given may take: for a bot, and for a person.
pub const BOT_BUDGET: u64 = 8192;
pub const PERSON_BUDGET: u64 = 4096;

/// Whose notes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Scope<'a> {
    /// About a bot's work.
    Bot(&'a str),
    /// About the person, for all their bots.
    Person,
}

impl Scope<'_> {
    fn bot(&self) -> Option<&str> {
        match self {
            Scope::Bot(b) => Some(b),
            Scope::Person => None,
        }
    }

    pub fn budget(&self) -> u64 {
        match self {
            Scope::Bot(_) => BOT_BUDGET,
            Scope::Person => PERSON_BUDGET,
        }
    }
}

#[derive(Debug)]
pub enum Error {
    /// Not done, for a reason the person or the agent can act on.
    Refused(Text),
    Other(anyhow::Error),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            // An agent reads it; agents get English.
            Error::Refused(why) => f.write_str(&why.render(Locale::En)),
            Error::Other(e) => write!(f, "{e:#}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Error::Other(e.into())
    }
}

impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        Error::Other(e)
    }
}

type Result<T> = std::result::Result<T, Error>;

const COLUMNS: &str = "id, bot, text, essential, origin, updated_at";

fn note_from(r: &SqliteRow) -> Note {
    Note {
        id: r.get("id"),
        bot: r.get("bot"),
        text: r.get("text"),
        essential: r.get::<i64, _>("essential") != 0,
        origin: r.get("origin"),
        updated_at: r.get("updated_at"),
    }
}

fn clean(text: &str) -> Result<String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Error::Refused(Key::NoteNeedsText.into()));
    }
    if text.chars().count() > TEXT_MAX {
        return Err(Error::Refused(Text::with(Key::NoteTooLong, [("max", TEXT_MAX.to_string())])));
    }
    Ok(text.to_owned())
}

fn over_budget(scope: Scope) -> Error {
    let key = if matches!(scope, Scope::Bot(_)) { Key::NotesBudgetBot } else { Key::NotesBudgetPerson };
    Error::Refused(Text::with(key, [("bytes", scope.budget().to_string())]))
}

/// A scope's notes, those always given first, newest first.
pub async fn list(read: &SqlitePool, owner: &str, scope: Scope<'_>) -> anyhow::Result<protocol::Notes> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM notes WHERE owner = ? AND bot IS ? ORDER BY essential DESC, updated_at DESC, id"
    ))
    .bind(owner)
    .bind(scope.bot())
    .fetch_all(read)
    .await?;
    let notes: Vec<Note> = rows.iter().map(note_from).collect();
    let essential_bytes = notes.iter().filter(|n| n.essential).map(|n| n.text.len() as u64).sum();
    Ok(protocol::Notes { notes, essential_bytes, essential_budget: scope.budget() })
}

/// A note and its owner.
pub async fn get(read: &SqlitePool, id: &str) -> anyhow::Result<Option<(String, Note)>> {
    let row = sqlx::query(&format!("SELECT owner, {COLUMNS} FROM notes WHERE id = ?")).bind(id).fetch_optional(read).await?;
    Ok(row.map(|r| (r.get("owner"), note_from(&r))))
}

async fn essential_bytes(conn: &mut sqlx::SqliteConnection, owner: &str, scope: Scope<'_>, except: Option<&str>) -> Result<u64> {
    let used: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(LENGTH(CAST(text AS BLOB))), 0) FROM notes
         WHERE owner = ? AND bot IS ? AND essential = 1 AND id IS NOT ?",
    )
    .bind(owner)
    .bind(scope.bot())
    .bind(except)
    .fetch_one(conn)
    .await?;
    Ok(used as u64)
}

/// Writes a note; the same text in the same scope is kept once. Returns the note and whether it is new.
pub async fn create(hub: &Hub, owner: &str, scope: Scope<'_>, text: &str, essential: bool, origin: &str) -> Result<(Note, bool)> {
    let text = clean(text)?;
    let mut conn = hub.writer().await;
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    let same = sqlx::query(&format!("SELECT {COLUMNS} FROM notes WHERE owner = ? AND bot IS ? AND text = ?"))
        .bind(owner)
        .bind(scope.bot())
        .bind(&text)
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(r) = same {
        return Ok((note_from(&r), false));
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notes WHERE owner = ? AND bot IS ?")
        .bind(owner)
        .bind(scope.bot())
        .fetch_one(&mut *tx)
        .await?;
    if count >= PER_SCOPE {
        return Err(Error::Refused(Text::with(Key::NotesFull, [("max", PER_SCOPE.to_string())])));
    }
    if essential && essential_bytes(&mut tx, owner, scope, None).await? + text.len() as u64 > scope.budget() {
        return Err(over_budget(scope));
    }
    let now = crate::now_ms();
    let note = Note { id: crate::new_id(), bot: scope.bot().map(Into::into), text, essential, origin: origin.into(), updated_at: now };
    sqlx::query("INSERT INTO notes (id, owner, bot, text, essential, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&note.id)
        .bind(owner)
        .bind(&note.bot)
        .bind(&note.text)
        .bind(essential)
        .bind(origin)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO notes_fts (folded, note) VALUES (?, ?)").bind(fold(&note.text)).bind(&note.id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((note, true))
}

/// Changes a note's text or whether it is always given.
pub async fn update(hub: &Hub, id: &str, text: Option<&str>, essential: Option<bool>, origin: &str) -> Result<Note> {
    let text = text.map(clean).transpose()?;
    let mut conn = hub.writer().await;
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    let Some(row) = sqlx::query(&format!("SELECT owner, {COLUMNS} FROM notes WHERE id = ?")).bind(id).fetch_optional(&mut *tx).await? else {
        return Err(Error::Refused(Key::NoSuchNote.into()));
    };
    let owner: String = row.get("owner");
    let mut note = note_from(&row);
    let scope = match note.bot.as_deref() {
        Some(b) => Scope::Bot(b),
        None => Scope::Person,
    };
    if let Some(t) = text {
        note.text = t;
    }
    if let Some(e) = essential {
        note.essential = e;
    }
    if note.essential && essential_bytes(&mut tx, &owner, scope, Some(id)).await? + note.text.len() as u64 > scope.budget() {
        return Err(over_budget(scope));
    }
    note.origin = origin.into();
    note.updated_at = crate::now_ms();
    sqlx::query("UPDATE notes SET text = ?, essential = ?, origin = ?, updated_at = ? WHERE id = ?")
        .bind(&note.text)
        .bind(note.essential)
        .bind(&note.origin)
        .bind(note.updated_at)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM notes_fts WHERE note = ?").bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO notes_fts (folded, note) VALUES (?, ?)").bind(fold(&note.text)).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(note)
}

/// Forgets a note; returns it, or `None` when there was none.
pub async fn delete(hub: &Hub, id: &str) -> anyhow::Result<Option<Note>> {
    let mut conn = hub.writer().await;
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    let Some(row) = sqlx::query(&format!("SELECT {COLUMNS} FROM notes WHERE id = ?")).bind(id).fetch_optional(&mut *tx).await? else {
        return Ok(None);
    };
    sqlx::query("DELETE FROM notes WHERE id = ?").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM notes_fts WHERE note = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Some(note_from(&row)))
}

/// The FTS5 query: any word of `query`, words of six letters or more also by their stem. `None` without a word.
pub fn match_any(query: &str) -> Option<String> {
    let mut terms: Vec<String> = vec![];
    for word in fold(query).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        terms.push(format!("\"{word}\""));
        let letters: Vec<char> = word.chars().collect();
        if letters.len() >= 6 {
            let stem: String = letters.iter().take((letters.len() - 3).max(4)).collect();
            terms.push(format!("\"{stem}\"*"));
        }
    }
    terms.dedup();
    (!terms.is_empty()).then(|| terms.join(" OR "))
}

/// The notes `person` sees with `bot` that match `query`, best first: the bot's notes and the person's own.
pub async fn search(read: &SqlitePool, person: &str, bot: &str, query: &str, limit: i64) -> anyhow::Result<Vec<Note>> {
    let Some(expr) = match_any(query) else { return Ok(vec![]) };
    let rows = sqlx::query(&format!(
        "SELECT {} FROM notes_fts f JOIN notes n ON n.id = f.note
         WHERE notes_fts MATCH ? AND (n.bot = ? OR n.bot IS NULL) AND n.owner = ?
         ORDER BY f.rank, n.updated_at DESC LIMIT ?",
        COLUMNS.split(", ").map(|c| format!("n.{c}")).collect::<Vec<_>>().join(", ")
    ))
    .bind(expr)
    .bind(bot)
    .bind(person)
    .bind(limit)
    .fetch_all(read)
    .await?;
    Ok(rows.iter().map(note_from).collect())
}

/// Whether `person`, talking with `bot`, may see and change `note`. Notes are the person's own, also those about
/// a bot's work: on a shared bot each person's are apart.
pub fn visible(note: &Note, owner: &str, person: &str, bot: &str) -> bool {
    owner == person && note.bot.as_deref().is_none_or(|b| b == bot)
}

/// The notes always given to `bot` working for `person`, as a part of its instructions; `None` without any.
pub async fn context(read: &SqlitePool, person: &str, bot: &str) -> anyhow::Result<Option<String>> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM notes WHERE essential = 1 AND (bot = ? OR bot IS NULL) AND owner = ?
         ORDER BY bot IS NULL, updated_at, id"
    ))
    .bind(bot)
    .bind(person)
    .fetch_all(read)
    .await?;
    let notes: Vec<Note> = rows.iter().map(note_from).collect();
    Ok(render(&notes))
}

/// Running agents keep the notes they were started with. When a note that is always given changes, the agents
/// that see it are started again once their turn ends.
pub async fn restart_agents(app: &crate::App, owner: &str, bot: Option<&str>) -> anyhow::Result<()> {
    let chats: Vec<String> = match bot {
        Some(b) => app.hub.bot_chats(b).await?,
        None => app.hub.chats(owner).await?.into_iter().map(|c| c.id).collect(),
    };
    for chat in chats {
        // On a shared bot only the note owner's chats see the note.
        if let Some(row) = app.hub.chat(&chat).await?
            && row.owner == owner
        {
            app.runners.reload(&row).await;
        }
    }
    Ok(())
}

fn render(notes: &[Note]) -> Option<String> {
    if notes.is_empty() {
        return None;
    }
    let mut out = String::from(
        "# Notes you keep\n\nThese notes are always given to you. Find your other notes with the memory_search tool; \
         save, change and forget notes with memory_write and memory_forget.\n",
    );
    for (title, about_bot) in [("About your work", true), ("About the person you work for", false)] {
        let part: Vec<&Note> = notes.iter().filter(|n| n.bot.is_some() == about_bot).collect();
        if part.is_empty() {
            continue;
        }
        out.push_str(&format!("\n## {title}\n\n"));
        for n in part {
            out.push_str(&format!("- (note {}) {}\n", n.id, n.text.replace('\n', " ")));
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_words_also_match_by_their_stem() {
        assert_eq!(match_any("Kestaneler İzmir").unwrap(), r#""kestaneler" OR "kestane"* OR "izmir""#);
        assert_eq!(match_any("kebap").unwrap(), r#""kebap""#);
        // Six letters keep a stem of four.
        assert_eq!(match_any("ağaçlı").unwrap(), r#""ağaçli" OR "ağaç"*"#);
        assert_eq!(match_any("\" * -"), None);
    }

    #[test]
    fn the_context_lists_bot_notes_then_the_persons() {
        let note = |id: &str, bot: Option<&str>, text: &str| Note {
            id: id.into(),
            bot: bot.map(Into::into),
            text: text.into(),
            essential: true,
            origin: "person".into(),
            updated_at: 0,
        };
        assert_eq!(render(&[]), None);
        let text = render(&[note("a", Some("b"), "Reports go out on Fridays."), note("p", None, "Ada\nprefers Turkish.")]).unwrap();
        let work = text.find("About your work").unwrap();
        let person = text.find("About the person").unwrap();
        assert!(work < person);
        assert!(text.contains("- (note p) Ada prefers Turkish."));
    }
}
