//! The kit every page gets: `openrustbot.ui`, pieces a bot puts its numbers, tables and charts in (a page, a grid of
//! cards, figures, label and amount lines, a table, a bar chart), with the style they are drawn in. Left to itself a
//! bot draws each page from nothing and the result goes by chance: charts whose text grows with their width, one
//! large bar flattening the rest, amounts breaking over two lines. With the kit the pages look alike and keep to the
//! same rules, in the person's light or dark theme.
//!
//! Its style touches only its own classes (`lb-…`) and variables (`--lb-…`), and comes before the page's own, so a
//! page that does not use the kit looks as it did and a page that does can still restyle it. It writes no words of
//! its own, only what the bot gives it, so it reads the same in any language.

/// The script: it sets `UI`, which the helper hands the page as `openrustbot.ui`.
pub const SCRIPT: &str = include_str!("kit.js");
/// The style, as one `<style>` element.
pub const STYLE: &str = concat!("<style>", include_str!("kit.css"), "</style>");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neither_part_can_end_the_element_it_sits_in() {
        assert!(!SCRIPT.to_ascii_lowercase().contains("</script"));
        let css = include_str!("kit.css").to_ascii_lowercase();
        assert!(!css.contains("</style") && !css.contains('<'));
    }

    #[test]
    fn it_styles_only_its_own_classes() {
        // Every selector names an `lb-` class, `:root` (for `--lb-` variables only) or sits inside a media rule, so a
        // page's own elements keep their look.
        let css = include_str!("kit.css");
        let mut depth = 0;
        let mut selector = String::new();
        for c in css.chars() {
            match c {
                '{' => {
                    let s = selector.trim();
                    if !s.starts_with('@') {
                        for part in s.split(',') {
                            let part = part.trim();
                            assert!(part.contains(".lb-") || part == ":root", "{part}");
                        }
                    }
                    depth += 1;
                    selector.clear();
                }
                '}' => {
                    depth -= 1;
                    selector.clear();
                }
                ';' => selector.clear(),
                _ => selector.push(c),
            }
        }
        assert_eq!(depth, 0);
    }
}
