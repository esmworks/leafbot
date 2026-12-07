//! The real CLIs' sign-ins, up to the link or code they show; nothing is signed in, and each runs in a new empty
//! home, never the person's own. Ignored by default because they need the CLIs and reach the vendors:
//!
//! ```sh
//! ORB_CLAUDE_BIN=… ORB_CODEX_BIN=… ORB_ANTIGRAVITY_BIN=… cargo test -p engine --test real_sign_in -- --ignored --nocapture
//! ```

use engine::sign_in::{self, Prompt, State};
use std::path::PathBuf;

fn bin(var: &str) -> PathBuf {
    std::env::var_os(var).map(PathBuf::from).unwrap_or_else(|| panic!("set {var}"))
}

fn url_of(prompt: &Prompt) -> &str {
    match prompt {
        Prompt::Code { url, .. } | Prompt::Paste { url } => url,
    }
}

#[tokio::test]
#[ignore]
async fn claude_shows_its_link_and_waits_for_the_code() {
    let home = tempfile::tempdir().unwrap();
    let s = sign_in::claude(&bin("ORB_CLAUDE_BIN"), Some(home.path())).await.unwrap();
    assert!(matches!(s.prompt, Prompt::Paste { .. }), "{:?}", s.prompt);
    assert!(url_of(&s.prompt).starts_with("https://claude"), "a claude page");
    assert_eq!(s.state(), State::Waiting);
    assert!(!sign_in::claude_signed_in(&bin("ORB_CLAUDE_BIN"), Some(home.path())).await.unwrap());
}

#[tokio::test]
#[ignore]
async fn codex_gives_a_device_code() {
    let home = tempfile::tempdir().unwrap();
    let s = sign_in::codex(&bin("ORB_CODEX_BIN"), home.path()).await.unwrap();
    let Prompt::Code { url, code } = &s.prompt else { panic!("{:?}", s.prompt) };
    assert!(url.starts_with("https://auth.openai.com/"), "{url}");
    assert!(!code.is_empty());
    assert_eq!(s.state(), State::Waiting);
    assert!(s.submit("x").is_err(), "a device code takes nothing back");
}

#[tokio::test]
#[ignore]
async fn antigravity_shows_googles_link_and_waits_for_the_code() {
    let home = tempfile::tempdir().unwrap();
    let s = sign_in::antigravity(&bin("ORB_ANTIGRAVITY_BIN"), home.path()).await.unwrap();
    assert!(matches!(s.prompt, Prompt::Paste { .. }), "{:?}", s.prompt);
    assert!(url_of(&s.prompt).starts_with("https://accounts.google.com/"), "a Google page");
    assert_eq!(s.state(), State::Waiting);
    // A wrong code reaches the CLI, which refuses it.
    s.submit("not-a-real-code").unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(60);
    while !matches!(s.state(), State::Failed(_)) {
        assert!(tokio::time::Instant::now() < deadline, "still {:?}", s.state());
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert!(!sign_in::antigravity_login(home.path()).exists());
}
