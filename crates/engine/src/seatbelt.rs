//! On macOS, an agent that runs through the Agent Client Protocol is started inside a Seatbelt profile that lets it
//! write only where its work is: its working folder and the folders given beside it, the system's temporary folders,
//! and its own settings and caches (the dot folders of the home folder and `~/Library`). The permission gate already
//! refuses steps that name a path outside them, but a command can write anywhere without naming it; the profile
//! stops that at the system. The person's own folders (Documents, Desktop…), the shell's start files, `~/.ssh`,
//! launch agents, the folders the person keeps as they are and the server's private folder stay closed to writes.
//! An agent with full access runs as it is.

use crate::ChatSetup;
use std::path::{Path, PathBuf};

const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// Files and folders of the home folder a program changes to run something later, or to log in elsewhere: closed
/// even though the dot folders are open.
const HOME_CLOSED: [&str; 11] = [
    ".ssh",
    ".zshrc",
    ".zshenv",
    ".zprofile",
    ".zlogin",
    ".bashrc",
    ".bash_profile",
    ".profile",
    ".gitconfig",
    ".config/git",
    "Library/LaunchAgents",
];

/// A path as the kernel sees it (`/tmp` is `/private/tmp`), so the profile matches; as it is when it does not exist.
fn real(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_owned())
}

fn quoted(p: &Path) -> String {
    format!("\"{}\"", p.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\""))
}

fn regex_escaped(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if "\\.^$|?*+()[]{}\"".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The profile: writes only under `open` and, with `home`, its dot folders and `Library`; never under `closed`.
pub fn profile(open: &[PathBuf], closed: &[PathBuf], home: Option<&Path>) -> String {
    let mut allow: Vec<String> = open.iter().map(|p| format!("(subpath {})", quoted(&real(p)))).collect();
    allow.extend(["(literal \"/dev/null\")", "(literal \"/dev/zero\")", "(literal \"/dev/tty\")", "(regex #\"^/dev/fd/\")", "(regex #\"^/dev/ttys\")"].map(str::to_owned));
    let mut deny: Vec<String> = closed.iter().map(|p| format!("(subpath {})", quoted(&real(p)))).collect();
    if let Some(home) = home {
        let home = real(home);
        allow.push(format!("(regex #\"^{}/\\.\")", regex_escaped(&home.to_string_lossy())));
        allow.push(format!("(subpath {})", quoted(&home.join("Library"))));
        deny.extend(HOME_CLOSED.iter().map(|c| format!("(subpath {})", quoted(&home.join(c)))));
    }
    let mut out = String::from("(version 1)\n(allow default)\n(deny file-write*)\n");
    out.push_str(&format!("(allow file-write*\n  {})\n", allow.join("\n  ")));
    if !deny.is_empty() {
        // The last rule that matches decides, so these close what the rules before them open.
        out.push_str(&format!("(deny file-write*\n  {})\n", deny.join("\n  ")));
    }
    out
}

/// The program and arguments that start `bin args` for `setup`: inside the profile on macOS when the agent is held
/// by a gate, as they are otherwise.
pub fn wrap(bin: &Path, args: &[&str], setup: &ChatSetup) -> (PathBuf, Vec<String>) {
    let plain = (bin.to_owned(), args.iter().map(|a| (*a).to_owned()).collect());
    if !cfg!(target_os = "macos") || setup.permissions.is_none() || !Path::new(SANDBOX_EXEC).exists() {
        return plain;
    }
    let mut open = vec![PathBuf::from("/private/tmp"), PathBuf::from("/private/var/folders")];
    if let Some(tmp) = std::env::var_os("TMPDIR") {
        open.push(PathBuf::from(tmp));
    }
    if !setup.read_only {
        open.push(setup.workdir.clone());
        open.extend(setup.extra_dirs.iter().cloned());
    }
    let mut closed = setup.locked_dirs.clone();
    if !setup.private_dir.as_os_str().is_empty() {
        closed.push(setup.private_dir.clone());
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut wrapped = vec!["-p".to_owned(), profile(&open, &closed, home.as_deref()), bin.to_string_lossy().into_owned()];
    wrapped.extend(plain.1);
    (PathBuf::from(SANDBOX_EXEC), wrapped)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn a_command_in_the_profile_writes_only_where_it_may() {
        let dir = tempfile::tempdir().unwrap();
        let (work, outside) = (dir.path().join("work"), dir.path().join("outside"));
        let locked = work.join("kept");
        for d in [&work, &outside, &locked] {
            std::fs::create_dir_all(d).unwrap();
        }
        let p = profile(std::slice::from_ref(&work), std::slice::from_ref(&locked), None);
        let writes = |to: &Path| {
            std::process::Command::new(SANDBOX_EXEC)
                .args(["-p", &p, "/bin/sh", "-c", "echo x > \"$0\""])
                .arg(to)
                .status()
                .unwrap()
                .success()
        };
        assert!(writes(&work.join("a.txt")), "its working folder");
        assert!(!writes(&outside.join("a.txt")), "nowhere else");
        assert!(!writes(&locked.join("a.txt")), "nor in a folder kept as it is");
        assert!(!outside.join("a.txt").exists() && !locked.join("a.txt").exists());
        // Reading stays open.
        std::fs::write(outside.join("r.txt"), "hi").unwrap();
        let read = std::process::Command::new(SANDBOX_EXEC).args(["-p", &p, "/bin/cat"]).arg(outside.join("r.txt")).output().unwrap();
        assert_eq!(read.stdout, b"hi");
    }

    #[test]
    fn the_home_folder_is_open_only_for_settings_and_caches() {
        let p = profile(&[], &[], Some(Path::new("/Users/a.b")));
        assert!(p.contains("(regex #\"^/Users/a\\.b/\\.\")") && p.contains("(subpath \"/Users/a.b/Library\")"), "{p}");
        assert!(p.contains("(subpath \"/Users/a.b/.ssh\")") && p.contains("(subpath \"/Users/a.b/Library/LaunchAgents\")"), "{p}");
        let full = ChatSetup { permissions: None, ..Default::default() };
        assert_eq!(wrap(Path::new("/bin/agent"), &["--acp"], &full).0, PathBuf::from("/bin/agent"), "full access runs as it is");
    }
}
