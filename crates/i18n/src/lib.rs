//! The texts the server sends people, in English and Turkish, chosen by the request's `Accept-Language`.

include!(concat!(env!("OUT_DIR"), "/catalog.rs"));

/// A language with a catalog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Locale {
    #[default]
    En,
    Tr,
}

impl Locale {
    /// The language a request asks for first among those with a catalog; English when none is asked for.
    pub fn from_accept_language(header: &str) -> Locale {
        let mut asked: Vec<(f32, usize, Locale)> = header
            .split(',')
            .enumerate()
            .filter_map(|(i, part)| {
                let mut fields = part.split(';');
                let tag = fields.next()?.trim();
                let q = fields
                    .find_map(|f| f.trim().strip_prefix("q=").map(|q| q.trim().parse::<f32>().unwrap_or(0.0)))
                    .unwrap_or(1.0);
                let primary = tag.split(['-', '_']).next()?.to_ascii_lowercase();
                let locale = match primary.as_str() {
                    "en" => Locale::En,
                    "tr" => Locale::Tr,
                    _ => return None,
                };
                (q > 0.0).then_some((q, i, locale))
            })
            .collect();
        // Highest weight first; among equals, the order given.
        asked.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        asked.first().map(|a| a.2).unwrap_or_default()
    }

    pub fn tag(self) -> &'static str {
        match self {
            Locale::En => "en",
            Locale::Tr => "tr",
        }
    }

    fn table(self) -> &'static [&'static str] {
        match self {
            Locale::En => EN,
            Locale::Tr => TR,
        }
    }
}

/// A text to send: one from the catalog with its values, or one that has no entry (from a library, say), sent as
/// it is in every language.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Text {
    Key(Key, Vec<(&'static str, String)>),
    Raw(String),
}

impl Text {
    pub fn with(key: Key, values: impl IntoIterator<Item = (&'static str, String)>) -> Text {
        Text::Key(key, values.into_iter().collect())
    }

    pub fn render(&self, locale: Locale) -> String {
        match self {
            Text::Raw(s) => s.clone(),
            Text::Key(key, values) => {
                let mut out = locale.table()[*key as usize].to_owned();
                for (name, value) in values {
                    out = out.replace(&format!("{{{name}}}"), value);
                }
                out
            }
        }
    }
}

impl From<Key> for Text {
    fn from(key: Key) -> Text {
        Text::Key(key, vec![])
    }
}

impl From<String> for Text {
    fn from(s: String) -> Text {
        Text::Raw(s)
    }
}

impl From<&str> for Text {
    fn from(s: &str) -> Text {
        Text::Raw(s.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_language_asked_for_first_is_chosen() {
        assert_eq!(Locale::from_accept_language("tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"), Locale::Tr);
        assert_eq!(Locale::from_accept_language("en-GB, tr;q=0.5"), Locale::En);
        assert_eq!(Locale::from_accept_language("de-DE, tr;q=0.4, en;q=0.3"), Locale::Tr);
        assert_eq!(Locale::from_accept_language("en;q=0.2, TR"), Locale::Tr);
        assert_eq!(Locale::from_accept_language("tr;q=0, de"), Locale::En);
        assert_eq!(Locale::from_accept_language(""), Locale::En);
        assert_eq!(Locale::from_accept_language("*"), Locale::En);
    }

    #[test]
    fn texts_fill_their_values_in_each_language() {
        let t = Text::with(Key::BotNameLength, [("max", "80".to_owned())]);
        assert_eq!(t.render(Locale::En), "A bot's name needs 1 to 80 characters.");
        assert_eq!(t.render(Locale::Tr), "Bot adı 1 ile 80 karakter arasında olmalı.");
        assert_eq!(Text::from("as it is").render(Locale::Tr), "as it is");
        // Every key has a text in each language.
        for key in Key::ALL {
            for locale in [Locale::En, Locale::Tr] {
                assert!(!Text::from(*key).render(locale).is_empty(), "{} {}", locale.tag(), key.id());
            }
        }
    }
}
