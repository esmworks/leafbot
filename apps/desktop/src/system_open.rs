//! Hands a web address or a file to the system, which opens it in the program the person chose for it, or shows a
//! file in its folder. macOS has `open`, Windows the Explorer, Linux `xdg-open`.

use std::io;
use std::path::Path;
use std::process::Command;

/// Opens a web address in the browser, or a file in its program.
pub(crate) fn open(target: impl AsRef<std::ffi::OsStr>) -> io::Result<()> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    Command::new(program).arg(target).spawn().map(|_| ())
}

/// Shows the file selected in its folder. Linux has no common way to select it: the folder is opened.
pub(crate) fn reveal(path: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg("-R").arg(path).spawn().map(|_| ())
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn().map(|_| ())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        open(path.parent().unwrap_or(path))
    }
}

/// Whether a link the person clicked in a message may be handed to the system: a web or mail address. A message's
/// link can name any program by its scheme, or a file on this computer, and a bot's reply is not trusted to open them.
pub(crate) fn may_open_link(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once(':') else { return false };
    let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    let ok = if web { rest.starts_with("//") && rest.len() > 2 } else { scheme.eq_ignore_ascii_case("mailto") && !rest.is_empty() };
    ok && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}

#[cfg(test)]
mod tests {
    use super::may_open_link;

    #[test]
    fn only_web_and_mail_addresses_are_handed_to_the_system() {
        for url in ["https://example.com/a?b=c", "http://example.com", "HTTPS://Example.com", "mailto:someone@example.com"] {
            assert!(may_open_link(url), "{url}");
        }
        for url in ["file:///etc/passwd", "javascript:alert(1)", "vscode://file/x", "ssh://host", "/Applications/Calculator.app", "https:", "https://", "mailto:", "https://a.com/\nb", "-https://a.com", ""] {
            assert!(!may_open_link(url), "{url:?}");
        }
    }
}
