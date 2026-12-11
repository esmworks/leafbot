//! What a link leads to, for the person who presses it: the page's title, description and site, read from its head
//! with no AI and kept for a while. Read through the same guards as a routine's fetch, and only when a person asks:
//! a link in a bot's reply is never read by itself, as reading it would tell its site that the message was seen.

use std::collections::HashMap;
use std::sync::Mutex;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use i18n::{Key, Text};
use protocol::{ErrorCode, LinkPreview, Person};
use serde::Deserialize;

use crate::api::{AppState, Failure};

/// The most of a page read: its head is near the top.
const HEAD_MAX: usize = 256_000;
const TITLE_CHARS: usize = 200;
const DESCRIPTION_CHARS: usize = 400;
/// How long a preview is kept, and how many.
const KEEP_MS: i64 = 6 * 3_600_000;
const KEPT: usize = 500;

static KEPT_PREVIEWS: Mutex<Option<HashMap<String, (i64, LinkPreview)>>> = Mutex::new(None);

#[derive(Deserialize)]
pub(crate) struct Asked {
    url: String,
}

pub(crate) async fn get_preview(State(app): State<AppState>, axum::Extension(me): axum::Extension<Person>, Query(q): Query<Asked>) -> Result<Json<LinkPreview>, Failure> {
    let url = url::Url::parse(q.url.trim()).ok().filter(|u| matches!(u.scheme(), "http" | "https")).ok_or_else(|| crate::api::bad(Text::with(Key::LinkPreviewFailed, [("why", "not an http(s) address".to_owned())])))?;
    let key = format!("{}\n{url}", crate::connections::private_allowed(&app, &me.id));
    let now = crate::now_ms();
    if let Some(p) = kept(&key, now) {
        return Ok(Json(p));
    }
    let (kind, body, at) = crate::fetch::read_raw(&app, &me.id, url.as_str(), HEAD_MAX).await.map_err(|why| Failure(StatusCode::BAD_GATEWAY, ErrorCode::Internal, Text::with(Key::LinkPreviewFailed, [("why", why)])))?;
    let preview = if kind.contains("html") || (kind.is_empty() && body.trim_start().starts_with('<')) { from_head(&body, &at) } else { bare(&at) };
    keep(key, now, preview.clone());
    Ok(Json(preview))
}

fn kept(key: &str, now: i64) -> Option<LinkPreview> {
    let all = KEPT_PREVIEWS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    all.as_ref()?.get(key).filter(|(at, _)| now - at < KEEP_MS).map(|(_, p)| p.clone())
}

fn keep(key: String, now: i64, preview: LinkPreview) {
    let mut all = KEPT_PREVIEWS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let all = all.get_or_insert_with(HashMap::new);
    if all.len() >= KEPT {
        all.retain(|_, (at, _)| now - *at < KEEP_MS);
        if all.len() >= KEPT {
            all.clear();
        }
    }
    all.insert(key, (now, preview));
}

fn host(url: &str) -> String {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_owned())).unwrap_or_default()
}

fn bare(url: &str) -> LinkPreview {
    LinkPreview { url: url.to_owned(), title: None, description: None, site: host(url) }
}

/// Plain words of a value in the page's head: entities written out, unseen characters and runs of space gone, cut.
fn plain(text: &str, max: usize) -> Option<String> {
    let text = crate::fetch::without_unseen(&crate::fetch::entities(text));
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return None;
    }
    Some(if text.chars().count() <= max { text } else { text.chars().take(max - 1).chain(['…']).collect() })
}

/// The value of attribute `name` in one tag's text (`<meta property="og:title" content="…">`).
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(name).map(|n| from + n) {
        from = at + name.len();
        let before = lower[..at].chars().last();
        if !before.is_some_and(char::is_whitespace) {
            continue;
        }
        let rest = lower[from..].trim_start();
        let Some(rest) = rest.strip_prefix('=') else { continue };
        let start = tag.len() - rest.len();
        let value = tag[start..].trim_start();
        let begin = tag.len() - value.len();
        return match value.chars().next() {
            Some(q @ ('"' | '\'')) => tag[begin + 1..].find(q).map(|end| &tag[begin + 1..begin + 1 + end]),
            _ => Some(value.split(|c: char| c.is_whitespace() || c == '>').next().unwrap_or_default()),
        };
    }
    None
}

/// The preview a page's head gives: its Open Graph words, else its `<title>` and description.
fn from_head(html: &str, url: &str) -> LinkPreview {
    let lower = html.to_ascii_lowercase();
    // The head only: a page's body may quote other pages' tags.
    let head = &html[..lower.find("<body").unwrap_or(html.len())];
    let mut metas: HashMap<String, String> = HashMap::new();
    let mut i = 0;
    let lower_head = &lower[..head.len()];
    while let Some(at) = lower_head[i..].find("<meta").map(|n| i + n) {
        let end = lower_head[at..].find('>').map_or(head.len(), |n| at + n + 1);
        let tag = &head[at..end];
        if let (Some(name), Some(content)) = (attribute(tag, "property").or_else(|| attribute(tag, "name")), attribute(tag, "content")) {
            metas.entry(name.to_ascii_lowercase()).or_insert_with(|| content.to_owned());
        }
        i = end;
    }
    let title_tag = lower_head.find("<title").and_then(|at| {
        let open = lower_head[at..].find('>')? + at + 1;
        let close = lower_head[open..].find("</title")? + open;
        Some(&head[open..close])
    });
    let meta = |names: &[&str], max| names.iter().find_map(|n| metas.get(*n).and_then(|v| plain(v, max)));
    LinkPreview {
        url: url.to_owned(),
        title: meta(&["og:title", "twitter:title"], TITLE_CHARS).or_else(|| title_tag.and_then(|t| plain(t, TITLE_CHARS))),
        description: meta(&["og:description", "twitter:description", "description"], DESCRIPTION_CHARS),
        site: meta(&["og:site_name"], TITLE_CHARS).unwrap_or_else(|| host(url)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_head_gives_its_open_graph_words_then_its_title() {
        let page = r#"<html><head><title>Fallback &amp; more</title>
            <meta property="og:title" content="Çiçekçi &amp; Bahçe">
            <meta name='description' content='Kesme çiçek,   saksı ve
               bahçe'>
            <meta property=og:site_name content=Bahce>
            </head><body><meta property="og:description" content="not this"></body></html>"#;
        let p = from_head(page, "https://www.bahce.example/x");
        assert_eq!(p.title.as_deref(), Some("Çiçekçi & Bahçe"));
        assert_eq!(p.description.as_deref(), Some("Kesme çiçek, saksı ve bahçe"));
        assert_eq!(p.site, "Bahce");
        let p = from_head("<title>Only a title</title>", "https://www.bahce.example/");
        assert_eq!((p.title.as_deref(), p.description, p.site.as_str()), (Some("Only a title"), None, "bahce.example"));
        assert_eq!(from_head("<meta data-name=\"og:title\" content=\"x\">", "https://a.example/").title, None);
    }
}
