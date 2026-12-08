//! The texts the server sends people, in the language the request's `Accept-Language` asks for. English and Turkish
//! have every text; the other languages fall back to English for a text they do not have yet.

include!(concat!(env!("OUT_DIR"), "/catalog.rs"));

/// A language with a catalog.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Locale {
    #[default]
    En,
    Tr,
    Ar,
    De,
    Es,
    Fr,
    Hi,
    Id,
    It,
    Pl,
    Pt,
    Ru,
    Uk,
    Vi,
    Zh,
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
                let locale = Locale::from_tag(&primary)?;
                (q > 0.0).then_some((q, i, locale))
            })
            .collect();
        // Highest weight first; among equals, the order given.
        asked.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        asked.first().map(|a| a.2).unwrap_or_default()
    }

    pub const ALL: [Locale; 15] = [
        Locale::En,
        Locale::Tr,
        Locale::Ar,
        Locale::De,
        Locale::Es,
        Locale::Fr,
        Locale::Hi,
        Locale::Id,
        Locale::It,
        Locale::Pl,
        Locale::Pt,
        Locale::Ru,
        Locale::Uk,
        Locale::Vi,
        Locale::Zh,
    ];

    /// The language of a primary tag (`pt` of `pt-BR`), in any case.
    pub fn from_tag(tag: &str) -> Option<Locale> {
        let primary = tag.split(['-', '_']).next()?.to_ascii_lowercase();
        Locale::ALL.into_iter().find(|l| l.tag() == primary)
    }

    pub fn tag(self) -> &'static str {
        match self {
            Locale::En => "en",
            Locale::Tr => "tr",
            Locale::Ar => "ar",
            Locale::De => "de",
            Locale::Es => "es",
            Locale::Fr => "fr",
            Locale::Hi => "hi",
            Locale::Id => "id",
            Locale::It => "it",
            Locale::Pl => "pl",
            Locale::Pt => "pt",
            Locale::Ru => "ru",
            Locale::Uk => "uk",
            Locale::Vi => "vi",
            Locale::Zh => "zh",
        }
    }

    /// The language's name in English, for telling a model which language to write in.
    pub fn english_name(self) -> &'static str {
        match self {
            Locale::En => "English",
            Locale::Tr => "Turkish",
            Locale::Ar => "Arabic",
            Locale::De => "German",
            Locale::Es => "Spanish",
            Locale::Fr => "French",
            Locale::Hi => "Hindi",
            Locale::Id => "Indonesian",
            Locale::It => "Italian",
            Locale::Pl => "Polish",
            Locale::Pt => "Portuguese",
            Locale::Ru => "Russian",
            Locale::Uk => "Ukrainian",
            Locale::Vi => "Vietnamese",
            Locale::Zh => "Chinese",
        }
    }

    /// Whether the language is written right to left.
    pub fn right_to_left(self) -> bool {
        self == Locale::Ar
    }

    fn table(self) -> &'static [&'static str] {
        match self {
            Locale::En => EN,
            Locale::Tr => TR,
            Locale::Ar => AR,
            Locale::De => DE,
            Locale::Es => ES,
            Locale::Fr => FR,
            Locale::Hi => HI,
            Locale::Id => ID,
            Locale::It => IT,
            Locale::Pl => PL,
            Locale::Pt => PT,
            Locale::Ru => RU,
            Locale::Uk => UK,
            Locale::Vi => VI,
            Locale::Zh => ZH,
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
                // build.rs writes every table with one entry per key, so the fallback only guards a broken build.
                let mut out = locale.table().get(*key as usize).copied().unwrap_or_default().to_owned();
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


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_language_asked_for_first_is_chosen() {
        assert_eq!(Locale::from_accept_language("tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"), Locale::Tr);
        assert_eq!(Locale::from_accept_language("en-GB, tr;q=0.5"), Locale::En);
        assert_eq!(Locale::from_accept_language("de-DE, tr;q=0.4, en;q=0.3"), Locale::De);
        assert_eq!(Locale::from_accept_language("sv-SE, pt-BR;q=0.8, en;q=0.3"), Locale::Pt);
        assert_eq!(Locale::from_accept_language("zh-Hant-TW"), Locale::Zh);
        assert_eq!(Locale::from_accept_language("sv, ja"), Locale::En);
        assert_eq!(Locale::from_accept_language("en;q=0.2, TR"), Locale::Tr);
        assert_eq!(Locale::from_accept_language("tr;q=0, de"), Locale::De);
        assert_eq!(Locale::from_accept_language("tr;q=0, sv"), Locale::En);
        assert_eq!(Locale::from_accept_language(""), Locale::En);
        assert_eq!(Locale::from_accept_language("*"), Locale::En);
    }

    #[test]
    fn texts_fill_their_values_in_each_language() {
        let t = Text::with(Key::BotNameLength, [("max", "80".to_owned())]);
        assert_eq!(t.render(Locale::En), "A bot's name needs 1 to 80 characters.");
        assert_eq!(t.render(Locale::Tr), "Bot adı 1 ile 80 karakter arasında olmalı.");
        assert_eq!(Text::Raw("as it is".into()).render(Locale::Tr), "as it is");
        // Every key has a text in each language.
        for key in Key::ALL {
            for locale in Locale::ALL {
                assert!(!Text::from(*key).render(locale).is_empty(), "{} {}", locale.tag(), key.id());
            }
        }
    }
}
