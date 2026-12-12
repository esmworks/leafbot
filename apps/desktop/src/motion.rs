//! Whether the app keeps still: the person asked the system to reduce motion, or the app was started with
//! `--reduced-motion` (headless pictures, which must not catch an animation half way).

use std::cell::Cell;
use std::time::{Duration, Instant};

/// How long a reading of the system's setting is kept: it is asked for on every frame.
const KEPT: Duration = Duration::from_secs(2);

pub fn reduced() -> bool {
    thread_local! {
        static READ: Cell<Option<(Instant, bool)>> = const { Cell::new(None) };
    }
    READ.with(|r| match r.get() {
        Some((at, reduced)) if at.elapsed() < KEPT => reduced,
        _ => {
            let reduced = std::env::args().any(|a| a == "--reduced-motion") || system();
            r.set(Some((Instant::now(), reduced)));
            reduced
        }
    })
}

#[cfg(target_os = "macos")]
fn system() -> bool {
    objc2_app_kit::NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

#[cfg(not(target_os = "macos"))]
fn system() -> bool {
    false
}
