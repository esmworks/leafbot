//! Turns `locales/*.json` into a `Key` enum and one table per language. English and Turkish must have every key;
//! another language may lack some, and English stands in for them, so a text added in English is shown at once and
//! translated later. A text whose `{placeholders}` differ from English, or a key English does not have, stops the
//! build: a wrong key is a compile error, not a blank.
// A build script reports a failure by panicking; cargo shows its message and stops the build.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

const LANGUAGES: [&str; 15] = ["en", "tr", "ar", "de", "es", "fr", "hi", "id", "it", "pl", "pt", "ru", "uk", "vi", "zh"];
/// The languages every key must have.
const WHOLE: [&str; 2] = ["en", "tr"];

fn placeholders(text: &str) -> BTreeSet<String> {
    text.split('{').skip(1).filter_map(|s| s.split_once('}').map(|(name, _)| name.to_owned())).collect()
}

fn camel(key: &str) -> String {
    key.split('_').map(|w| w[..1].to_uppercase() + &w[1..]).collect()
}

fn main() {
    println!("cargo:rerun-if-changed=locales");
    let catalogs: Vec<BTreeMap<String, String>> = LANGUAGES
        .iter()
        .map(|l| {
            let path = format!("locales/{l}.json");
            println!("cargo:rerun-if-changed={path}");
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap_or_else(|e| panic!("{path}: {e}"))
        })
        .collect();
    let en = &catalogs[0];
    for (lang, catalog) in LANGUAGES.iter().zip(&catalogs) {
        for key in en.keys() {
            let Some(text) = catalog.get(key) else {
                assert!(!WHOLE.contains(lang), "{lang} has no text for {key}");
                continue;
            };
            assert_eq!(placeholders(text), placeholders(&en[key]), "{lang} {key}: the placeholders differ from English");
        }
        for key in catalog.keys() {
            assert!(en.contains_key(key), "{lang} has {key}, which English does not");
        }
    }
    for key in en.keys() {
        let words_ok = key.split('_').all(|w| w.starts_with(|c: char| c.is_ascii_lowercase()));
        assert!(words_ok && key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'), "key {key:?}: lowercase words joined by _");
    }

    let mut out = String::new();
    writeln!(out, "/// A text of the catalog.\n#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]\npub enum Key {{").unwrap();
    for key in en.keys() {
        writeln!(out, "    {},", camel(key)).unwrap();
    }
    writeln!(out, "}}\n\nimpl Key {{\n    pub const ALL: &[Key] = &[").unwrap();
    for key in en.keys() {
        writeln!(out, "        Key::{},", camel(key)).unwrap();
    }
    writeln!(out, "    ];\n\n    pub fn id(self) -> &'static str {{\n        match self {{").unwrap();
    for key in en.keys() {
        writeln!(out, "            Key::{} => {key:?},", camel(key)).unwrap();
    }
    writeln!(out, "        }}\n    }}\n}}\n").unwrap();
    for (lang, catalog) in LANGUAGES.iter().zip(&catalogs) {
        writeln!(out, "static {}: &[&str] = &[", lang.to_uppercase()).unwrap();
        for key in en.keys() {
            writeln!(out, "    {:?},", catalog.get(key).unwrap_or(&en[key])).unwrap();
        }
        writeln!(out, "];\n").unwrap();
    }
    std::fs::write(std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("catalog.rs"), out).unwrap();
}
