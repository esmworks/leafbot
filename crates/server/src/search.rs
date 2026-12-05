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

/// A message found by [`in_bot_chats`].
pub struct Hit {
    pub chat_title: String,
    pub author_kind: String,
    pub text: String,
    pub created_at: i64,
}

/// The FTS5 query for every word of `query`, each quoted; none when it holds no word.
pub(crate) fn match_terms(query: &str) -> Option<String> {
    let terms: Vec<String> = fold(query)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{w}\""))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_every_i_together() {
        assert_eq!(fold("IŞIK"), fold("ışık"));
        assert_eq!(fold("İstanbul"), fold("istanbul"));
        assert_eq!(fold("ISTANBUL"), "istanbul");
    }

    #[tokio::test]
    async fn turkish_words_find_each_other_through_fts5() {
        let dir = tempfile::tempdir().unwrap();
        let (mut writer, read) = crate::db::open(dir.path()).await.unwrap();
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
