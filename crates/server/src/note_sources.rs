//! The page a note was read from. A bot names it when it saves the note (`memory_write`'s `source`); each week the
//! page is read again with no AI, and when much of its text changed since, the bot that cited it gets a memory flag
//! on the note, for the person (or the bot, the next time it reads it) to say whether it still holds. The note itself
//! is never changed here: only a reader can tell whether a change touches it.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};

use sqlx::Row;

use crate::App;

/// How long a page rests between two looks, and how many pages one pass reads.
const EVERY_MS: i64 = 7 * 86_400_000;
const PER_PASS: i64 = 20;
/// The most of a page's text kept to compare with.
const PAGE_CHARS: usize = 20_000;
/// The share of a page's lines that differ past which it is another page, whatever the note says.
const REWRITTEN: f64 = 0.5;

static RUNNING: AtomicBool = AtomicBool::new(false);

/// The address a note was read from, kept for `bot`; another address starts the comparison over.
pub async fn keep(app: &App, note: &str, bot: &str, url: &str) -> anyhow::Result<String> {
    let url = url::Url::parse(url.trim())
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https"))
        .ok_or_else(|| anyhow::anyhow!("source is an http(s) address, not {url}"))?
        .to_string();
    let mut conn = app.hub.writer().await;
    sqlx::query(
        "INSERT INTO note_sources (note, bot, url) VALUES (?, ?, ?)
         ON CONFLICT(note) DO UPDATE SET bot = excluded.bot, url = excluded.url,
             page = CASE WHEN note_sources.url = excluded.url THEN note_sources.page END,
             checked_at = CASE WHEN note_sources.url = excluded.url THEN note_sources.checked_at END",
    )
    .bind(note)
    .bind(bot)
    .bind(&url)
    .execute(&mut *conn)
    .await?;
    Ok(url)
}

fn lines(t: &str) -> BTreeSet<String> {
    t.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect()
}

/// The words of a text that name something: numbers, and words of four letters or more, folded.
fn telling(t: &str) -> BTreeSet<String> {
    crate::search::fold(t)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 4 || w.chars().any(|c| c.is_ascii_digit()))
        .map(str::to_owned)
        .collect()
}

/// Whether the page changed where it matters to the note: a line gone that held one of the note's telling words (a
/// time, a price, a name), or most of the page. A date, a counter or an ad elsewhere on it is no change.
fn changed_for(note: &str, old: &str, new: &str) -> bool {
    let (a, b) = (lines(old), lines(new));
    let all = a.union(&b).count();
    if all > 0 && a.symmetric_difference(&b).count() as f64 / all as f64 >= REWRITTEN {
        return true;
    }
    let words = telling(note);
    a.difference(&b).any(|gone| !telling(gone).is_disjoint(&words))
}

/// Reads again the pages whose week is over, a few at a time; one pass at once.
pub async fn check_due(app: &App) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(e) = pass(app, crate::now_ms()).await {
        tracing::warn!("looking at notes' pages again failed: {e:#}");
    }
    RUNNING.store(false, Ordering::SeqCst);
}

/// One pass at `now`: how many notes' pages were found changed.
pub async fn pass(app: &App, now: i64) -> anyhow::Result<usize> {
    let rows = sqlx::query(
        "SELECT s.note, s.bot, s.url, s.page, n.owner, n.text FROM note_sources s JOIN notes n ON n.id = s.note
          WHERE s.checked_at IS NULL OR s.checked_at <= ? ORDER BY s.checked_at IS NOT NULL, s.checked_at LIMIT ?",
    )
    .bind(now - EVERY_MS)
    .bind(PER_PASS)
    .fetch_all(&app.hub.read)
    .await?;
    let mut changed = 0;
    for r in rows {
        let (note, bot, url, old, owner, text): (String, String, String, Option<String>, String, String) =
            (r.get(0), r.get(1), r.get(2), r.get(3), r.get(4), r.get(5));
        let page = match crate::fetch::read(app, &owner, &url).await {
            Ok(text) => Some(text.chars().take(PAGE_CHARS).collect::<String>()),
            // A page that cannot be read now is tried again next week; it says nothing about the note.
            Err(why) => {
                tracing::debug!(note, url, "a note's page could not be read: {why}");
                None
            }
        };
        let moved = matches!((&old, &page), (Some(old), Some(new)) if changed_for(&text, old, new));
        let mut conn = app.hub.writer().await;
        sqlx::query("UPDATE note_sources SET page = COALESCE(?, page), checked_at = ?, changed_at = CASE WHEN ? THEN ? ELSE changed_at END WHERE note = ?")
            .bind(&page)
            .bind(now)
            .bind(moved)
            .bind(now)
            .bind(&note)
            .execute(&mut *conn)
            .await?;
        if moved {
            changed += 1;
            flag(&mut conn, &owner, &bot, &note, &url, page.as_deref().unwrap_or_default(), now).await?;
        }
    }
    Ok(changed)
}

/// Asks whether the note still holds, through the bot's memory flags: once while one is open, within their limit.
async fn flag(conn: &mut sqlx::SqliteConnection, owner: &str, bot: &str, note: &str, url: &str, page: &str, now: i64) -> anyhow::Result<()> {
    let open: Option<String> = sqlx::query_scalar("SELECT id FROM memory_flags WHERE owner = ? AND bot = ? AND note = ? AND state = 'open' AND kind = 'wrong'")
        .bind(owner)
        .bind(bot)
        .bind(note)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some(id) = open {
        sqlx::query("UPDATE memory_flags SET times = times + 1, last_at = ? WHERE id = ?").bind(now).bind(&id).execute(&mut *conn).await?;
        return Ok(());
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM memory_flags WHERE bot = ? AND owner = ? AND state = 'open'").bind(bot).bind(owner).fetch_one(&mut *conn).await?;
    if count >= crate::memory_flags::OPEN_PER_BOT {
        return Ok(());
    }
    let about: String = format!("The page this note was read from changed: {url}").chars().take(300).collect();
    let seen: String = page.chars().take(1000).collect();
    sqlx::query(
        "INSERT INTO memory_flags (id, owner, bot, chat, turn, kind, about, seen, note, source, created_at, last_at)
         VALUES (?, ?, ?, NULL, NULL, 'wrong', ?, ?, ?, ?, ?, ?)",
    )
    .bind(crate::new_id())
    .bind(owner)
    .bind(bot)
    .bind(&about)
    .bind(&seen)
    .bind(note)
    .bind(url)
    .bind(now)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_changed_where_the_note_reads_it_not_elsewhere() {
        let note = "The shop opens 9 to 18 on weekdays";
        let old = "Opening hours\nMon to Fri 9 to 18\nPrices from 120 TL\nUpdated 1 May";
        assert!(!changed_for(note, old, &old.replace("1 May", "2 May")), "a date moving");
        assert!(!changed_for(note, old, &old.replace("120", "180")), "a price the note does not hold");
        assert!(changed_for("Prices start at 120 TL", old, &old.replace("120", "180")));
        assert!(changed_for(note, old, &old.replace("9 to 18", "10 to 20")));
        assert!(changed_for("Anything", old, "Closed for the summer\nSee you in September"), "another page");
        assert!(!changed_for(note, "", ""));
    }
}
