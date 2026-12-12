//! Text search over messages with SQLite FTS5.
//!
//! FTS5's `unicode61` tokenizer lowercases `I` to `i` and leaves `ı` and `İ` apart, so Turkish words would
//! miss each other (`IŞIK` vs `ışık`). Text and queries are folded first: every form of the letter i becomes
//! `i`, then the rest is lowercased; the tokenizer then drops the other diacritics (ş, ğ, ç, ö, ü).

use sqlx::SqlitePool;

pub fn fold(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            'I' | 'ı' | 'İ' => out.push('i'),
            // A combining dot above left over from lowercasing `İ` elsewhere.
            '\u{0307}' => {}
            _ => out.extend(ch.to_lowercase()),
        }
    }
    out
}

/// [`fold`] with the diacritics taken off too (`ş` as `s`), as FTS5 compares words, for matching text in memory.
pub fn loose(text: &str) -> String {
    use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
    fold(text).nfd().filter(|c| !is_combining_mark(*c)).collect()
}

/// A message found by [`in_bot_chats`].
pub struct Hit {
    pub chat_title: String,
    pub author_kind: String,
    pub text: String,
    pub created_at: i64,
}

/// The FTS5 query for every word of `query`, each quoted; none when it holds no word.
pub(crate) fn match_terms(query: &str) -> Option<String> {
    terms(query, "")
}

/// As [`match_terms`], each word also matching the longer words it begins, for a search typed letter by letter. A
/// search of a single letter matches only that word: as the start of a word it would match nearly every message,
/// each ranked. A letter after other words narrows them as it is typed.
fn prefix_terms(query: &str) -> Option<String> {
    let folded = fold(query);
    let words: Vec<&str> = folded.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let lone_letter = matches!(words.as_slice(), [only] if only.chars().count() == 1);
    terms(query, if lone_letter { "" } else { "*" })
}

fn terms(query: &str, after: &str) -> Option<String> {
    let terms: Vec<String> = fold(query)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{w}\"{after}"))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

/// Messages of `person`'s chats with `bot` that hold every word of `query`, best match first.
pub async fn in_bot_chats(read: &SqlitePool, query: &str, bot: &str, person: &str, limit: i64) -> anyhow::Result<Vec<Hit>> {
    let Some(terms) = match_terms(query) else { return Ok(vec![]) };
    let rows: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT c.title, m.author_kind, m.text, m.created_at
         FROM messages_fts f JOIN messages m ON m.id = f.message JOIN chats c ON c.id = m.chat
         WHERE messages_fts MATCH ? AND c.bot = ? AND c.owner = ?
         ORDER BY f.rank LIMIT ?",
    )
    .bind(terms)
    .bind(bot)
    .bind(person)
    .bind(limit)
    .fetch_all(read)
    .await?;
    Ok(rows.into_iter().map(|(chat_title, author_kind, text, created_at)| Hit { chat_title, author_kind, text, created_at }).collect())
}

/// Message ids whose text holds every word of `query`, best match first.
pub async fn messages(read: &SqlitePool, query: &str, limit: i64) -> anyhow::Result<Vec<String>> {
    let Some(terms) = match_terms(query) else { return Ok(vec![]) };
    let rows: Vec<(String,)> =
        sqlx::query_as("SELECT message FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rank LIMIT ?")
            .bind(terms)
            .bind(limit)
            .fetch_all(read)
            .await?;
    Ok(rows.into_iter().map(|r| r.0).collect())
}

/// A message of one of a person's chats found by [`for_person`], with a piece of its text around the first word
/// looked for.
pub struct PersonHit {
    pub chat: String,
    pub message: String,
    pub author_kind: String,
    pub snippet: String,
    /// The first matched words as the message writes them.
    pub matched: Option<String>,
    pub created_at: i64,
    /// The id of the file the hit is, when it is a file sent with the message.
    pub file: Option<String>,
}

/// Messages of the chats `person` can see (the ones they own and the group chats they are in) that hold every word
/// of `query` or a longer word it begins, best match first.
pub async fn for_person(read: &SqlitePool, query: &str, person: &str, limit: i64) -> anyhow::Result<Vec<PersonHit>> {
    let Some(terms) = prefix_terms(query) else { return Ok(vec![]) };
    let rows: Vec<(String, String, String, String, i64)> = sqlx::query_as(
        "SELECT m.chat, m.id, m.author_kind, m.text, m.created_at
         FROM messages_fts f JOIN messages m ON m.id = f.message JOIN chats c ON c.id = m.chat
         WHERE messages_fts MATCH ?
           AND (c.owner = ? OR c.id IN (SELECT chat FROM group_chat_members WHERE person = ?))
         ORDER BY f.rank LIMIT ?",
    )
    .bind(terms)
    .bind(person)
    .bind(person)
    .bind(limit)
    .fetch_all(read)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(chat, message, author_kind, text, created_at)| PersonHit {
            snippet: snippet(&text, query, SNIPPET_CHARS),
            matched: matched(&text, query),
            chat,
            message,
            author_kind,
            created_at,
            file: None,
        })
        .collect())
}

/// A file part of a message: its chat, message, author kind, file id and name, and when it was sent.
type FileRow = (String, String, String, Option<String>, Option<String>, i64);

/// How many of the newest files sent in the person's chats a search of file names looks through.
const FILES_LOOKED_AT: i64 = 2000;

/// Files sent in the chats `person` can see whose name holds every word of `query` (each word may begin a longer
/// one), the newest first.
pub async fn files_for_person(read: &SqlitePool, query: &str, person: &str, limit: usize) -> anyhow::Result<Vec<PersonHit>> {
    let words: Vec<String> = loose(query).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_owned).collect();
    if words.is_empty() {
        return Ok(vec![]);
    }
    let rows: Vec<FileRow> = sqlx::query_as(
        "SELECT m.chat, m.id, m.author_kind, json_extract(j.value, '$.id'), json_extract(j.value, '$.name'), m.created_at
         FROM messages m JOIN chats c ON c.id = m.chat, json_each(m.parts) j
         WHERE m.parts LIKE '%\"file\"%' AND json_extract(j.value, '$.kind') = 'file'
           AND (c.owner = ? OR c.id IN (SELECT chat FROM group_chat_members WHERE person = ?))
         ORDER BY m.created_at DESC LIMIT ?",
    )
    .bind(person)
    .bind(person)
    .bind(FILES_LOOKED_AT)
    .fetch_all(read)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(chat, message, author_kind, id, name, created_at)| {
            let (id, name) = (id.filter(|i| !i.is_empty())?, name?);
            let folded = loose(&name);
            let names: Vec<&str> = folded.split(|c: char| !c.is_alphanumeric()).collect();
            words.iter().all(|w| names.iter().any(|n| n.starts_with(w.as_str()))).then_some(PersonHit {
                chat,
                message,
                author_kind,
                snippet: name,
                matched: None,
                created_at,
                file: Some(id),
            })
        })
        .take(limit)
        .collect())
}

/// How many characters of a message a hit shows.
pub const SNIPPET_CHARS: usize = 160;

/// The text folded the way FTS5 sees it, letter by letter: [`fold`] and the diacritics taken off, each folded letter
/// with the place of the letter it came from.
fn fold_marked(text: &str) -> (Vec<char>, Vec<usize>) {
    use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
    let mut folded = vec![];
    let mut from = vec![];
    let mut one = [0u8; 4];
    for (at, ch) in text.chars().enumerate() {
        for c in fold(ch.encode_utf8(&mut one)).nfd().filter(|c| !is_combining_mark(*c)) {
            folded.push(c);
            from.push(at);
        }
    }
    (folded, from)
}

/// Where the first word of `query` (or the start of a longer word) is in `text`: the place of its first letter and
/// the letter after it, counted in characters of `text`.
fn first_match(text: &str, query: &str) -> Option<(usize, usize)> {
    let (folded, from) = fold_marked(text);
    let words: Vec<Vec<char>> = fold_marked(query)
        .0
        .split(|c| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| w.to_vec())
        .collect();
    let (at, len) = words
        .iter()
        .filter_map(|w| folded.windows(w.len()).position(|win| win == w.as_slice()).map(|i| (i, w.len())))
        .min()?;
    Some((*from.get(at)?, *from.get(at + len - 1)? + 1))
}

/// The words of `text` that matched `query` first, as they are written there, for the app to light in the chat.
pub fn matched(text: &str, query: &str) -> Option<String> {
    let (start, end) = first_match(text, query)?;
    Some(text.chars().skip(start).take(end - start).collect())
}

/// At most `width` characters of `text` on one line, starting a little before the first place any word of `query`
/// is, cut at spaces and marked with "…" where text was left out.
pub fn snippet(text: &str, query: &str, width: usize) -> String {
    let chars: Vec<char> = text.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).collect();
    let first = first_match(text, query).map(|m| m.0).unwrap_or(0);
    let mut start = first.saturating_sub(width / 3);
    if start > 0 {
        // Begin at a word, unless that would leave the found word out.
        if let Some(space) = chars.get(start..first).and_then(|s| s.iter().position(|c| *c == ' ')) {
            start += space + 1;
        }
    }
    let mut end = (start + width).min(chars.len());
    if end < chars.len() && let Some(space) = chars.get(first.max(start)..end).and_then(|s| s.iter().rposition(|c| *c == ' ')) {
        end = first.max(start) + space;
    }
    // `start..end` always lies within `chars`; the empty fallback only keeps the function total.
    let body: String = chars.get(start..end).unwrap_or_default().iter().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    let lead = if start > 0 { "…" } else { "" };
    let tail = if end < chars.len() { "…" } else { "" };
    format!("{lead}{body}{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_every_i_together() {
        assert_eq!(fold("IŞIK"), fold("ışık"));
        assert_eq!(fold("İstanbul"), fold("istanbul"));
        assert_eq!(fold("ISTANBUL"), "istanbul");
        assert_eq!(loose("IŞIK Çağrı"), loose("isik cagri"));
    }

    #[test]
    fn a_snippet_shows_the_word_looked_for() {
        let long = format!("{} Kombi arızası için servis çağrıldı. {}", "önce ".repeat(60), "sonra ".repeat(60));
        let got = snippet(&long, "ARIZA", 60);
        assert!(got.starts_with('…') && got.ends_with('…'), "{got}");
        assert!(got.contains("arızası"), "{got}");
        assert!(got.chars().count() <= 62, "{got}");
        assert_eq!(snippet("Kısa\nbir   metin", "yok", 60), "Kısa bir metin");
        assert_eq!(snippet("IŞIK açık", "acik", 60), "IŞIK açık");
        assert_eq!(matched("Kombi arızası için", "ARIZ").as_deref(), Some("arız"));
        assert_eq!(matched("İstanbul'da", "istan").as_deref(), Some("İstan"));
        assert_eq!(matched("başka", "yok"), None);
    }

    #[tokio::test]
    async fn turkish_words_find_each_other_through_fts5() {
        let dir = tempfile::tempdir().unwrap();
        let (mut writer, read) = crate::db::open(dir.path(), &[7; 32]).await.unwrap();
        for (id, text) in [("m1", "IŞIK açık mı?"), ("m2", "İstanbul'da güzel bir gün"), ("m3", "nothing here")] {
            sqlx::query("INSERT INTO messages_fts (folded, message) VALUES (?, ?)")
                .bind(fold(text))
                .bind(id)
                .execute(&mut writer)
                .await
                .unwrap();
        }
        assert_eq!(messages(&read, "ışık", 10).await.unwrap(), ["m1"]);
        assert_eq!(messages(&read, "acik", 10).await.unwrap(), ["m1"]);
        assert_eq!(messages(&read, "istanbul GÜZEL", 10).await.unwrap(), ["m2"]);
        assert_eq!(messages(&read, "ISTANBUL", 10).await.unwrap(), ["m2"]);
        assert!(messages(&read, "\"", 10).await.unwrap().is_empty());
    }
}
