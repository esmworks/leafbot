//! The search path the person's own shell sets up. An app opened from the Finder or a desktop menu gets only the
//! system's short one, so programs put in place by a version manager or Homebrew (node, an agent's CLI) are not
//! found; the server started from such an app is given the shell's path as well.

use std::ffi::OsString;
use std::process::{Command, Stdio};
use std::time::Duration;

/// Around the path in the shell's output, which may hold whatever its start-up files print.
const MARK: &str = "__OPENRUSTBOT_PATH__";
/// A shell whose start-up files hang is not waited for longer than this.
const WAIT: Duration = Duration::from_secs(5);

/// The path a login shell of the person's sets, with the entries of `current` it lacks after it; `current` alone when
/// the shell gives none in time.
pub(crate) fn widened(current: Option<OsString>) -> Option<OsString> {
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
    let Some(login) = login_path(&shell) else { return current };
    Some(merged(&login, current.as_deref()))
}

fn login_path(shell: &std::ffi::OsStr) -> Option<String> {
    if cfg!(windows) {
        return None;
    }
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    // Read apart and waited for with a limit: a program the start-up files leave running may hold the output open.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut out, &mut bytes);
        let _ = tx.send(bytes);
    });
    let bytes = rx.recv_timeout(WAIT).ok();
    let _ = child.kill();
    let _ = child.wait();
    marked(&String::from_utf8_lossy(&bytes?))
}

/// The path between the marks, if one is there.
fn marked(output: &str) -> Option<String> {
    let (_, rest) = output.split_once(MARK)?;
    let (path, _) = rest.split_once(MARK)?;
    let path = path.trim();
    (!path.is_empty()).then(|| path.to_owned())
}

/// `login`'s entries, then those of `current` not among them, each once.
fn merged(login: &str, current: Option<&std::ffi::OsStr>) -> OsString {
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    for d in std::env::split_paths(login).chain(current.map(|c| std::env::split_paths(c).collect::<Vec<_>>()).unwrap_or_default()) {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| login.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_path_is_read_between_the_marks_and_put_before_the_current_one() {
        let said = format!("Welcome back!\n{MARK}/Users/a/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin{MARK}\nmore noise");
        let login = marked(&said).unwrap();
        assert_eq!(login, "/Users/a/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin");
        assert_eq!(merged(&login, Some("/usr/bin:/bin".as_ref())), "/Users/a/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin:/bin");
        assert_eq!(merged("/a:/b:/a", None), "/a:/b", "a start-up file that adds a folder twice");
        assert_eq!(marked("no path here"), None);
        assert_eq!(marked(&format!("{MARK}{MARK}")), None);
    }

    #[test]
    #[cfg(unix)]
    fn a_login_shell_gives_a_path() {
        // The plain shell every such system has, not the person's: any path at all shows the call works.
        assert!(login_path("/bin/sh".as_ref()).is_some_and(|p| !p.is_empty()));
    }
}
