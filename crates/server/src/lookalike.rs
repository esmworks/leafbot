//! Addresses that imitate a known site without being it: its name written with look-alike letters (`faceb00k`, a
//! punycode `іnstagram` in Cyrillic), one letter off (`facebok`), or set inside another domain
//! (`paypal.com.login.io`, `paypal-login.net`). A copy of a site people sign in or pay on is where a sign-in or a
//! payment would be taken, so a step that opens one is always asked, with the card saying so.

use unicode_normalization::UnicodeNormalization;

/// Sites copies are made of to take a sign-in or a payment. Their own domains, on any suffix, are the site.
const OFTEN_COPIED: &[&str] = &[
    "facebook", "instagram", "whatsapp", "telegram", "linkedin", "twitter", "tiktok", "youtube", "google", "gmail", "apple", "icloud",
    "microsoft", "outlook", "office365", "yahoo", "paypal", "stripe", "amazon", "netflix", "spotify", "dropbox", "github", "binance",
    "coinbase", "revolut", "wise", "trendyol", "hepsiburada", "sahibinden", "yemeksepeti", "edevlet", "turkiye", "garanti",
    "garantibbva", "akbank", "ziraat", "isbank", "yapikredi", "halkbank", "vakifbank", "enpara", "denizbank", "kuveytturk", "papara",
    "iyzico",
];

/// Text compared without case or accents, so `İnstagram` and `instagram` match.
fn fold(s: &str) -> String {
    s.to_lowercase().nfkd().filter(|c| !unicode_normalization::char::is_combining_mark(*c)).collect()
}

/// Letters of other alphabets drawn like Latin ones, and the digits and pairs a copy puts in place of letters.
fn unmask(s: &str) -> String {
    let mut out: String = s
        .chars()
        .map(|c| match c {
            'ı' | 'і' => 'i',
            'а' | 'α' | '4' => 'a',
            'е' | '3' => 'e',
            'о' | 'ο' | '0' => 'o',
            'р' => 'p',
            'с' => 'c',
            'х' => 'x',
            'у' => 'y',
            'ԁ' => 'd',
            'ѕ' | '5' => 's',
            '7' => 't',
            '1' => 'l',
            other => other,
        })
        .collect();
    out = out.replace("rn", "m").replace("vv", "w");
    out
}

/// Whether `a` becomes `b` by changing, adding or dropping one letter.
fn one_edit_apart(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if a == b || a.len().abs_diff(b.len()) > 1 {
        return false;
    }
    let i = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let tail = |v: &[char], from: usize| v.get(from..).unwrap_or_default().to_vec();
    tail(&a, i + 1) == tail(&b, i + 1) || tail(&a, i) == tail(&b, i + 1) || tail(&a, i + 1) == tail(&b, i)
}

/// The site's name of a host: its domain without the public suffix (`google` of `mail.google.com.tr`).
fn own_name(host: &str) -> Option<String> {
    let domain = psl::domain(host.as_bytes())?;
    let suffix = domain.suffix().as_bytes().len();
    let d = std::str::from_utf8(domain.as_bytes()).ok()?;
    d.get(..d.len().checked_sub(suffix + 1)?).map(str::to_owned)
}

/// The known site `url` imitates without being it; none when it is that site, or resembles none. `known` adds the
/// domains of sites the person signs in to.
pub fn resembled(url: &str, known: &[String]) -> Option<String> {
    let with_scheme = if url.contains("://") { url.to_owned() } else { format!("https://{url}") };
    let parsed = url::Url::parse(&with_scheme).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return None;
    }
    let host = parsed.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    let own = own_name(&host)?;
    let suffix = psl::suffix_str(&host)?;
    let (unicode, _) = idna::domain_to_unicode(host.get(..host.len().checked_sub(suffix.len() + 1)?)?);
    let labels: Vec<String> = fold(&unicode).split('.').filter(|l| !l.is_empty() && *l != "www").map(str::to_owned).collect();
    let parts: std::collections::HashSet<String> =
        labels.iter().flat_map(|l| std::iter::once(l.clone()).chain(l.split('-').map(str::to_owned))).map(|p| unmask(&p)).collect();
    let own_folded = fold(&idna::domain_to_unicode(&own).0);
    let names: Vec<String> = OFTEN_COPIED
        .iter()
        .map(|s| (*s).to_owned())
        .chain(known.iter().filter_map(|k| own_name(&k.to_ascii_lowercase())).filter(|n| n.chars().count() >= 4).map(|n| fold(&n)))
        .collect();
    // The site itself, under its own name.
    if names.contains(&own_folded) {
        return None;
    }
    for name in names {
        let plain = unmask(&name);
        for part in &parts {
            if *part == plain || (plain.chars().count() >= 6 && one_edit_apart(part, &plain)) {
                return Some(name);
            }
        }
    }
    None
}

/// The addresses in a step's input: the values of fields that hold one, and words that start like one.
pub fn addresses(input: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(v: &serde_json::Value, key: &str, out: &mut Vec<String>, depth: usize) {
        if depth > 8 || out.len() > 50 {
            return;
        }
        match v {
            serde_json::Value::String(s) => {
                let named = ["url", "uri", "href", "link", "address", "domain", "host", "site", "page"].iter().any(|w| key.to_ascii_lowercase().contains(w));
                if named {
                    out.push(s.trim().to_owned());
                }
                out.extend(s.split_whitespace().filter(|w| w.starts_with("http://") || w.starts_with("https://")).map(|w| w.trim_matches(['"', '\'', '(', ')', '<', '>']).to_owned()));
            }
            serde_json::Value::Array(list) => list.iter().for_each(|x| walk(x, key, out, depth + 1)),
            serde_json::Value::Object(map) => map.iter().for_each(|(k, x)| walk(x, k, out, depth + 1)),
            _ => {}
        }
    }
    walk(input, "", &mut out, 0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_of_a_known_site_is_told_from_the_site() {
        let none: Vec<String> = vec![];
        for (url, site) in [
            ("https://faceb00k.com/login", "facebook"),
            ("paypal.com.giris-yap.io", "paypal"),
            ("https://paypal-login.net", "paypal"),
            ("https://garantibbvaa.com", "garantibbva"),
            ("https://rnicrosoft.com", "microsoft"),
        ] {
            assert_eq!(resembled(url, &none).as_deref(), Some(site), "{url}");
        }
        // In Cyrillic letters, as an address carries them.
        let cyrillic = format!("https://{}/", idna::domain_to_ascii("іnstаgram.com").unwrap());
        assert!(cyrillic.contains("xn--"), "{cyrillic}");
        assert_eq!(resembled(&cyrillic, &none).as_deref(), Some("instagram"));
        for url in ["https://www.facebook.com", "https://google.com.tr/search", "https://mail.google.com", "https://example.com", "https://leafbot.app", "ftp://faceb00k.com"] {
            assert_eq!(resembled(url, &none), None, "{url}");
        }
        // A site the person signs in to counts too.
        assert_eq!(resembled("https://leafdesk-login.com", &["leafdesk.com".to_owned()]).as_deref(), Some("leafdesk"));
        assert_eq!(resembled("https://app.leafdesk.com", &["leafdesk.com".to_owned()]), None);
    }

    #[test]
    fn the_addresses_of_a_step_are_found_in_its_input() {
        let input = serde_json::json!({ "url": "faceb00k.com", "command": "curl -s https://paypal-login.net/x && ls", "n": 2 });
        let found = addresses(&input);
        assert!(found.contains(&"faceb00k.com".to_owned()) && found.contains(&"https://paypal-login.net/x".to_owned()), "{found:?}");
    }
}
