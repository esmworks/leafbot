//! An app's icon as a bot draws it: SVG markup with an svg root. The apps show it only as a picture, where scripts,
//! links and outside files do nothing; the check keeps out what would not draw there, so the bot hears what to change
//! and draws it again instead of the person seeing an empty tile.

/// The most an icon may hold.
pub const ICON_MAX: usize = 16_000;

const SVG_NS: &str = "http://www.w3.org/2000/svg";

/// The icon to keep, or what the bot has to change in it.
pub fn checked(raw: &str) -> Result<String, &'static str> {
    let mut svg = raw.trim();
    if let Some(rest) = svg.strip_prefix("<?xml") {
        svg = rest.split_once("?>").map_or("", |(_, after)| after).trim_start();
    }
    if let Some(rest) = svg.strip_prefix("<!--") {
        svg = rest.split_once("-->").map_or("", |(_, after)| after).trim_start();
    }
    if svg.len() > ICON_MAX {
        return Err("The icon is too large: keep it under 16000 characters, with simple shapes.");
    }
    let lower = svg.to_ascii_lowercase();
    let root_end = lower.find('>').filter(|_| lower.starts_with("<svg") && lower[4..].starts_with(|c: char| c.is_whitespace() || c == '>'));
    let Some(root_end) = root_end.filter(|_| lower.trim_end().ends_with("</svg>")) else {
        return Err("The icon must be SVG markup: one <svg …>…</svg> element.");
    };
    let root = &lower[..=root_end];
    if !root.contains("viewbox") {
        return Err("The icon's <svg> needs a viewBox, square like viewBox=\"0 0 64 64\", so it scales to the tile.");
    }
    if lower.contains("<script") || lower.contains("<foreignobject") || has_handler(&lower) {
        return Err("The icon may not have scripts, foreignObject or on… handlers: it is shown as a plain picture.");
    }
    if reaches_out(&lower) {
        return Err("The icon may not load anything from elsewhere (an image, font or style by address): draw it all inside the SVG.");
    }
    if root.contains("xmlns=") {
        return Ok(svg.to_owned());
    }
    Ok(format!("<svg xmlns=\"{SVG_NS}\"{}", &svg[4..]))
}

/// An attribute like ` onload=`: a space, `on`, letters, then `=`.
fn has_handler(svg: &str) -> bool {
    let b = svg.as_bytes();
    b.iter().enumerate().any(|(i, c)| {
        // `i` is an ASCII space, so `i + 1` is a char boundary; the `on` check guarantees `i + 3` is in range.
        c.is_ascii_whitespace() && svg.get(i + 1..).is_some_and(|t| t.starts_with("on")) && {
            let rest = b.get(i + 3..).unwrap_or_default();
            let letters = rest.iter().take_while(|c| c.is_ascii_lowercase()).count();
            letters > 0 && rest.iter().skip(letters).find(|c| !c.is_ascii_whitespace()) == Some(&b'=')
        }
    })
}

/// A reference to another address: an href or url() to http(s) or `//`, or an @import.
fn reaches_out(svg: &str) -> bool {
    if svg.contains("@import") {
        return true;
    }
    let outside = |after: &str| {
        let after = after.trim_start().trim_start_matches(['"', '\'']).trim_start();
        after.starts_with("http:") || after.starts_with("https:") || after.starts_with("//")
    };
    let after_href = svg.match_indices("href").any(|(i, _)| svg[i + 4..].trim_start().strip_prefix('=').is_some_and(outside));
    let after_url = svg.match_indices("url(").any(|(i, _)| outside(&svg[i + 4..]));
    after_href || after_url
}

#[cfg(test)]
mod tests {
    use super::checked;

    #[test]
    fn an_icon_is_kept_only_when_it_draws_as_a_plain_picture() {
        let ok = checked("<svg viewBox=\"0 0 64 64\"><rect width=\"64\" height=\"64\" rx=\"14\" fill=\"#2b8152\"/></svg>").unwrap();
        assert!(ok.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox"), "{ok}");
        let with_ns = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1 1\"></svg>";
        assert_eq!(checked(&format!("<?xml version=\"1.0\"?>\n{with_ns}")).unwrap(), with_ns);
        assert!(checked("<svg><rect/></svg>").unwrap_err().contains("viewBox"));
        assert!(checked("<svgx viewBox=\"0 0 1 1\"></svgx>").unwrap_err().contains("SVG markup"));
        assert!(checked("hello").unwrap_err().contains("SVG markup"));
        assert!(checked("<svg viewBox=\"0 0 1 1\"><script>x()</script></svg>").unwrap_err().contains("scripts"));
        assert!(checked("<svg viewBox=\"0 0 1 1\" onload=\"x()\"></svg>").unwrap_err().contains("scripts"));
        assert!(checked("<svg viewBox=\"0 0 1 1\"><g opacity=\"1\"/></svg>").is_ok(), "an attribute starting with o is fine");
        assert!(checked("<svg viewBox=\"0 0 1 1\"><image href = 'https://x.example/a.png'/></svg>").unwrap_err().contains("elsewhere"));
        assert!(checked("<svg viewBox=\"0 0 1 1\"><rect fill=\"url(//x.example/p)\"/></svg>").unwrap_err().contains("elsewhere"));
        assert!(checked("<svg viewBox=\"0 0 1 1\"><rect fill=\"url(#g)\"/></svg>").is_ok(), "a gradient of its own is fine");
        assert!(checked(&format!("<svg viewBox=\"0 0 1 1\">{}</svg>", " ".repeat(16_000))).unwrap_err().contains("too large"));
    }
}
