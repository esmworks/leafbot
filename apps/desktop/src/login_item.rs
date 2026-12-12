//! Starting OpenRustBot when the person signs in to their computer, so routines, notices and the bots' way out through
//! this computer work without the app being opened by hand. It starts with its window hidden ([`FLAG`]), in the menu
//! bar, as the app is after its window is closed.
//!
//! Each system keeps the list in a place of its own: a launch agent on macOS, an autostart entry on Linux and the Run
//! key on Windows. What is there is the setting, so a person who removes it in the system's own settings sees it off
//! here too.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The argument the app is started with at sign-in: it keeps its window hidden.
pub(crate) const FLAG: &str = "--at-login";

/// The name the entry has in the system's list.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const LABEL: &str = "com.openrustbot.desktop.login";

/// What the system's list said last, read once and kept, so the settings page does not ask on every frame.
static ON: Mutex<Option<bool>> = Mutex::new(None);

/// Whether the app starts at sign-in.
pub(crate) fn is_on() -> bool {
    let mut on = ON.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    *on.get_or_insert_with(read)
}

/// Turns starting at sign-in on or off.
pub(crate) fn set(on: bool) -> std::io::Result<()> {
    let done = if on { write() } else { remove() };
    *ON.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(read());
    done
}

/// Writes the entry again with where the app is now, when it is on: an app moved or updated in place keeps starting.
pub(crate) fn refresh() {
    if read() {
        let _ = write();
    }
}

/// Whether this run was started at sign-in.
pub(crate) fn started_at_login() -> bool {
    std::env::args().any(|a| a == FLAG)
}

/// What starts the app: on macOS the app bundle through `open`, so it starts as an app with its icon and name; the
/// program itself otherwise, and on macOS when it runs outside a bundle.
fn command(program: &Path) -> Vec<String> {
    let bundle = program.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"));
    match bundle {
        Some(app) if cfg!(target_os = "macos") => {
            vec!["/usr/bin/open".into(), "-a".into(), app.display().to_string(), "--args".into(), FLAG.into()]
        }
        _ => vec![program.display().to_string(), FLAG.into()],
    }
}

fn program() -> std::io::Result<PathBuf> {
    std::env::current_exe()
}

#[cfg_attr(windows, allow(dead_code))]
fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// A launch agent that runs `command` once, when the person signs in.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn plist(command: &[String]) -> String {
    let args: String = command.iter().map(|a| format!("\n        <string>{}</string>", xml(a))).collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{LABEL}</string>
    <key>ProgramArguments</key>
    <array>{args}
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"#
    )
}

/// An autostart entry that runs `command`, each argument quoted as the desktop entry format asks.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_entry(command: &[String]) -> String {
    let quote = |a: &String| {
        let escaped: String = a
            .chars()
            .flat_map(|c| match c {
                '"' | '`' | '$' | '\\' => vec!['\\', c],
                _ => vec![c],
            })
            .collect();
        format!("\"{}\"", escaped.replace('%', "%%"))
    };
    let exec: Vec<String> = command.iter().map(quote).collect();
    format!("[Desktop Entry]\nType=Application\nName=OpenRustBot\nExec={}\nX-GNOME-Autostart-enabled=true\n", exec.join(" "))
}

#[cfg(target_os = "macos")]
fn place() -> Option<PathBuf> {
    Some(home()?.join("Library/LaunchAgents").join(format!("{LABEL}.plist")))
}

#[cfg(target_os = "linux")]
fn place() -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME").filter(|c| !c.is_empty()).map(PathBuf::from).or_else(|| Some(home()?.join(".config")))?;
    Some(config.join("autostart").join("leafbot.desktop"))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn read() -> bool {
    place().is_some_and(|p| p.is_file())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn write() -> std::io::Result<()> {
    write_for(&program()?)
}

/// Writes the entry again for the app now at `app`, when it is on: an update that gave the app another name keeps it
/// starting at sign-in, before the app itself runs and writes it ([`refresh`]).
#[cfg(target_os = "macos")]
#[cfg_attr(test, allow(dead_code))]
pub(crate) fn moved(app: &Path) {
    if read() {
        let _ = write_for(&app.join("Contents/MacOS/openrustbot-desktop"));
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn write_for(program: &Path) -> std::io::Result<()> {
    let place = place().ok_or_else(|| std::io::Error::other("no home folder"))?;
    let command = command(program);
    let body = if cfg!(target_os = "macos") { plist(&command) } else { desktop_entry(&command) };
    if let Some(folder) = place.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(place, body)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn remove() -> std::io::Result<()> {
    match place().map(std::fs::remove_file) {
        Some(Err(e)) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(windows)]
const RUN: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

/// `reg` with these arguments, without a console window flashing up.
#[cfg(windows)]
fn reg(args: &[&str]) -> std::io::Result<std::process::Output> {
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("reg").args(args).creation_flags(NO_WINDOW).output()
}

#[cfg(windows)]
fn read() -> bool {
    reg(&["query", RUN, "/v", "Leaf Bot"]).is_ok_and(|o| o.status.success())
}

#[cfg(windows)]
fn write() -> std::io::Result<()> {
    let command = command(&program()?);
    let line: Vec<String> = command.iter().map(|a| if a.contains(' ') { format!("\"{a}\"") } else { a.clone() }).collect();
    let out = reg(&["add", RUN, "/v", "Leaf Bot", "/t", "REG_SZ", "/d", &line.join(" "), "/f"])?;
    if out.status.success() { Ok(()) } else { Err(std::io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_owned())) }
}

#[cfg(windows)]
fn remove() -> std::io::Result<()> {
    if !read() {
        return Ok(());
    }
    let out = reg(&["delete", RUN, "/v", "Leaf Bot", "/f"])?;
    if out.status.success() { Ok(()) } else { Err(std::io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_owned())) }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn read() -> bool {
    false
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn write() -> std::io::Result<()> {
    Err(std::io::Error::other("not on this system"))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn remove() -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn on_a_mac_the_bundle_is_opened_hidden_and_a_bare_program_is_run_itself() {
        let in_bundle = command(Path::new("/Applications/OpenRustBot.app/Contents/MacOS/openrustbot-desktop"));
        if cfg!(target_os = "macos") {
            assert_eq!(in_bundle, ["/usr/bin/open", "-a", "/Applications/OpenRustBot.app", "--args", FLAG]);
        } else {
            assert_eq!(in_bundle.last().map(String::as_str), Some(FLAG));
        }
        assert_eq!(command(Path::new("/opt/leafbot/openrustbot-desktop")), ["/opt/leafbot/openrustbot-desktop", FLAG]);
    }

    #[test]
    fn the_launch_agent_runs_at_sign_in_with_each_argument_escaped() {
        let body = plist(&["/usr/bin/open".into(), "-a".into(), "/Apps/A & B <x>.app".into(), "--args".into(), FLAG.into()]);
        assert!(body.contains("<key>RunAtLoad</key>\n    <true/>"), "{body}");
        assert!(body.contains(&format!("<string>{LABEL}</string>")), "{body}");
        assert!(body.contains("<string>/Apps/A &amp; B &lt;x&gt;.app</string>"), "{body}");
        assert!(body.contains(&format!("<string>{FLAG}</string>")), "{body}");
    }

    #[test]
    fn the_autostart_entry_quotes_a_path_with_spaces_and_the_formats_special_characters() {
        let body = desktop_entry(&["/home/a b/$x/leaf\"bot%".into(), FLAG.into()]);
        assert!(body.contains(r#"Exec="/home/a b/\$x/leaf\"bot%%" "--at-login""#), "{body}");
        assert!(body.starts_with("[Desktop Entry]\nType=Application\n"), "{body}");
    }
}
