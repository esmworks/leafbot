//! A link in a message, previewed when the person asks from the message's menu: the server reads the page's head and
//! the chat shows its site, title and description. Never read by itself, as reading a link in a bot's reply would
//! tell its site that the message was seen.

use crate::Host;
use crate::text::t;

/// The most links of one message offered to preview.
pub(crate) const OFFERED: usize = 3;

/// The http(s) links of a text, each once, in the order they come, without the punctuation that ends a sentence.
pub(crate) fn links(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (at, _) in text.match_indices("http") {
        let rest = &text[at..];
        if !(rest.starts_with("http://") || rest.starts_with("https://")) {
            continue;
        }
        let end = rest.find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '`' | ')' | ']')).unwrap_or(rest.len());
        let link = rest[..end].trim_end_matches(['.', ',', ';', ':', '!', '?', '\'', '*']);
        if reqwest::Url::parse(link).is_ok_and(|u| u.host_str().is_some()) && !out.iter().any(|l| l == link) {
            out.push(link.to_owned());
        }
    }
    out
}

/// A link's host, as it is shown in the menu.
pub(crate) fn host(link: &str) -> String {
    reqwest::Url::parse(link).ok().and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_owned())).unwrap_or_else(|| link.to_owned())
}

/// The lines a preview shows in the chat.
fn shown(p: &protocol::LinkPreview) -> String {
    match (&p.title, &p.description) {
        (None, None) => t!("link_preview_nothing", host = host(&p.url)),
        (title, description) => {
            let head = title.as_deref().map_or_else(|| p.site.clone(), |t| format!("{} · {t}", p.site));
            match description {
                Some(d) => format!("{head}\n{d}\n{}", p.url),
                None => format!("{head}\n{}", p.url),
            }
        }
    }
}

impl Host {
    /// Asks the server about `link`; the answer, or why there is none, is shown in the chat.
    pub(crate) fn preview_link(&mut self, link: String) {
        let api = self.api.clone();
        self.spawn(async move {
            Some(match api.link_preview(&link).await {
                Ok(p) => crate::Incoming::Failed(shown(&p)),
                Err(e) => crate::Incoming::Failed(format!("{e:#}")),
            })
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_s_links_are_found_once_without_the_sentence_s_end() {
        let text = "See https://www.example.com/a?b=1. And (https://example.org/x) or http://example.com/a?b=1, \
                    and [here](https://docs.example.net/p) but not ftp://x.example nor https://";
        assert_eq!(
            links(text),
            ["https://www.example.com/a?b=1", "https://example.org/x", "http://example.com/a?b=1", "https://docs.example.net/p"]
        );
        assert_eq!(host("https://www.example.com/a"), "example.com");
    }
}
