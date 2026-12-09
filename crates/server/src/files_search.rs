//! `files_search`: finding a file among those the person and the bot have shared, by its name or by words inside it.
//! It looks through what the bot's library shows the person (files sent in their chats with the bot, the bot's pages,
//! the files of its folder they may see), reading the text of plain-text files and PDFs as it goes; nothing is
//! indexed ahead. A file found in a chat is put in the bot's folder, so the path given is one the bot can open.

use crate::App;
use crate::mcp::{Caller, Tool};
use anyhow::Context;
use protocol::{LibraryItem, LibraryKind};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const NAME: &str = "files_search";

/// The most files whose contents are read in one search: the newest.
const READ_MOST: usize = 100;
/// A file larger than this is found by its name only.
const READ_BYTES: u64 = 20 << 20;
/// The pages of a PDF searched.
const PDF_PAGES: u32 = 30;
/// How long one search may spend reading contents.
const BUDGET: Duration = Duration::from_secs(45);
const MAX_RESULTS: usize = 20;

pub fn tool() -> Tool {
    Tool {
        name: NAME,
        description: "Find a file the person and you have shared: those sent in your chats with them (by either of \
                      you), your pages, and the files of your folder. Searches the names, and the words inside text \
                      files and PDFs. Gives each match with a short excerpt and a path you can open (for a PDF, with \
                      pdf_read if you have it). Use it when the person mentions a file or document from before.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Words to find; a file matches when it has all of them, in its name or inside it." }
            },
            "required": ["query"]
        }),
    }
}

pub async fn call(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let query = args.get("query").and_then(Value::as_str).map(str::trim).filter(|q| !q.is_empty()).context("query is needed")?;
    let words: Vec<String> = query.split_whitespace().map(fold).collect();
    let library = crate::library::read(app, &caller.person, &caller.bot).await?;
    let bot_dir = crate::project_dir::bot_dir(&app.config.data_dir, &caller.bot);
    let started = Instant::now();
    let mut read = 0;
    let mut unread = 0;
    let mut found = vec![];
    for item in &library.items {
        if found.len() >= MAX_RESULTS {
            break;
        }
        let name = fold(&item.name);
        if words.iter().all(|w| name.contains(w.as_str())) {
            found.push((item, None));
            continue;
        }
        let Some(file) = &item.file else { continue };
        if !searchable(&file.mime, &file.name) || file.size > READ_BYTES {
            continue;
        }
        if read >= READ_MOST || started.elapsed() > BUDGET {
            unread += 1;
            continue;
        }
        read += 1;
        let Some(path) = source(app, &caller.person, &bot_dir, item).await else { continue };
        let Some(text) = text(&path, &file.mime).await else { continue };
        if let Some(excerpt) = excerpt(&text, &words) {
            found.push((item, Some(excerpt)));
        }
    }
    if found.is_empty() {
        let mut out = format!("No file matches \"{query}\" among the {} you share with the person.", library.items.len());
        if unread > 0 {
            out.push_str(&format!(" {unread} older files were not read inside; search for words of their names."));
        }
        return Ok(out);
    }
    let mut out = format!("{} matching \"{query}\", newest first:", found.len());
    for (item, excerpt) in found {
        let when = jiff::Timestamp::from_millisecond(item.at).map(|t| t.strftime("%Y-%m-%d").to_string()).unwrap_or_default();
        let by = if item.by_bot { "by you" } else { "by the person" };
        out.push_str(&format!("\n\n- {} ({when}, {by})", item.name));
        match item.kind {
            LibraryKind::Page => out.push_str(&format!("\n  page: {}", item.link.as_deref().unwrap_or_default())),
            _ => match readable_path(app, &caller.person, &caller.bot, &bot_dir, item).await {
                Some(p) => out.push_str(&format!("\n  path: {}", p.display())),
                None => out.push_str("\n  (the file is no longer kept)"),
            },
        }
        if let Some(e) = excerpt {
            out.push_str(&format!("\n  \"…{e}…\""));
        }
    }
    if unread > 0 {
        out.push_str(&format!("\n\n{unread} older files were not read inside."));
    }
    Ok(out)
}

/// Lower case, with Turkish dotted and dotless i read as one, so "İstanbul" and "istanbul" match.
fn fold(s: &str) -> String {
    s.chars().flat_map(char::to_lowercase).filter(|c| *c != '\u{307}').map(|c| if c == 'ı' { 'i' } else { c }).collect()
}

/// Whether the file's words can be read here.
fn searchable(mime: &str, name: &str) -> bool {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    mime.starts_with("text/")
        || matches!(mime, "application/json" | "application/xml" | "application/pdf")
        || matches!(ext.as_str(), "md" | "txt" | "csv" | "tsv" | "json" | "xml" | "html" | "htm" | "log" | "yaml" | "yml" | "pdf")
}

/// Where the item's bytes are on this server.
async fn source(app: &App, person: &str, bot_dir: &Path, item: &LibraryItem) -> Option<PathBuf> {
    let file = item.file.as_ref()?;
    if item.chat.is_some() {
        crate::files::get(app, person, &file.id).await.ok().flatten().map(|(_, p)| p)
    } else {
        Some(bot_dir.join(&file.id))
    }
}

/// A path the bot's agent can open: a folder file where it is, a chat file copied into the bot's folder as files sent
/// with a message are.
async fn readable_path(app: &App, person: &str, bot: &str, bot_dir: &Path, item: &LibraryItem) -> Option<PathBuf> {
    let file = item.file.as_ref()?;
    if item.chat.is_none() {
        return Some(bot_dir.join(&file.id));
    }
    let (info, path) = crate::files::get(app, person, &file.id).await.ok().flatten()?;
    crate::files::hand_to_agent(app, bot, person, &[(info.clone(), path)]).await.ok()?;
    Some(bot_dir.join("attachments").join(person).join(&info.id).join(&info.name))
}

async fn text(path: &Path, mime: &str) -> Option<String> {
    if mime == "application/pdf" || path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
        return crate::pdf_read::text_of(path, PDF_PAGES).await;
    }
    let bytes = tokio::fs::read(path).await.ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// About 160 characters around the first of `words` in `text`, when it has every one of them.
fn excerpt(text: &str, words: &[String]) -> Option<String> {
    let folded: Vec<char> = fold(text).chars().collect();
    let hay: String = folded.iter().collect();
    if !words.iter().all(|w| hay.contains(w.as_str())) {
        return None;
    }
    let first = words.first()?;
    let at = hay.find(first.as_str())?;
    let at = hay.get(..at)?.chars().count();
    let start = at.saturating_sub(70);
    let end = (at + first.chars().count() + 90).min(folded.len());
    // Folding keeps one character for each of the original's nearly always, and then the excerpt is cut from the
    // original as written; otherwise it is shown folded.
    let original: Vec<char> = text.chars().collect();
    let from = if original.len() == folded.len() { &original } else { &folded };
    let piece: String = from.get(start..end)?.iter().collect();
    Some(piece.split_whitespace().collect::<Vec<_>>().join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turkish_letters_match_whichever_case_they_are_written_in() {
        assert_eq!(fold("İSTANBUL Iğdır"), "istanbul iğdir");
        assert!(excerpt("Fatura: İstanbul şubesi, Ekim", &[fold("istanbul"), fold("ekim")]).is_some());
        assert!(excerpt("Fatura: Ankara", &[fold("istanbul")]).is_none());
    }

    #[test]
    fn the_excerpt_is_around_the_word_in_one_line() {
        let text = format!("{}needle\nin the\thay{}", "a ".repeat(100), " b".repeat(100));
        let e = excerpt(&text, &["needle".into()]).unwrap();
        assert!(e.contains("needle in the hay") && e.chars().count() < 170, "{e}");
        assert!(excerpt("Fatura İstanbul", &[fold("istanbul")]).unwrap().contains("İstanbul"), "shown as written");
    }

    #[test]
    fn only_text_and_pdfs_are_read_inside() {
        assert!(searchable("application/pdf", "a.pdf"));
        assert!(searchable("application/octet-stream", "notes.md"));
        assert!(!searchable("image/png", "scan.png"));
    }
}
