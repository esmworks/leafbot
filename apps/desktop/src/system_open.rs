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
