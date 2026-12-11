//! Rewinding a chat puts back the files its turns changed in the bot's folder: a changed file gets its earlier
//! content, a new one goes, and one changed again since the turn is kept. The script engine answers slowly, so the
//! test changes the folder while the turn runs, as an agent would.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use protocol::{Rewound, ServerMsg};

#[tokio::test]
async fn a_rewind_puts_back_what_its_turns_changed_and_keeps_what_changed_since() {
    if std::process::Command::new("git").arg("--version").output().is_err() {
        eprintln!("git is not installed: nothing to test");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let chat = s.chat().await;
    let bot = s.app.hub.chat(&chat).await.unwrap().unwrap().bot.id;
    let folder = server::project_dir::bot_dir(dir.path(), &bot);
    std::fs::create_dir_all(folder.join("notes")).unwrap();
    std::fs::write(folder.join("notes/a.txt"), "one").unwrap();
    std::fs::write(folder.join("keep.txt"), "before").unwrap();
    std::fs::write(folder.join("*"), "star before").unwrap();
    let mut feed = s.connect(None).await;

    let asked = s.send(&chat, "t1", "slow change the files please").await.message;
    loop {
        if let ServerMsg::TurnStarted { .. } = feed.next().await {
            break;
        }
    }
    // What the bot does during its turn.
    std::fs::write(folder.join("notes/a.txt"), "two").unwrap();
    std::fs::write(folder.join("new.txt"), "fresh").unwrap();
    std::fs::write(folder.join("keep.txt"), "by the bot").unwrap();
    std::fs::write(folder.join("*"), "star by the bot").unwrap();
    // Mail the server takes in meanwhile is not the turn's.
    std::fs::create_dir_all(folder.join("mail/m1")).unwrap();
    std::fs::write(folder.join("mail/m1/1.pdf"), "%PDF").unwrap();
    feed.until_bot_message().await;
    // And what someone does after it.
    std::fs::write(folder.join("keep.txt"), "by hand").unwrap();

    let (status, body) = s.http("POST", &format!("/api/messages/{}/rewind", asked.id), None, &[]).await;
    assert_eq!(status, 200, "{body}");
    let back: Rewound = serde_json::from_str(&body).unwrap();
    let said: Vec<(&str, &str)> = back.files.iter().map(|f| (f.path.as_str(), f.how.as_str())).collect();
    assert_eq!(said, [("*", "restored"), ("keep.txt", "kept"), ("new.txt", "removed"), ("notes/a.txt", "restored")]);
    assert_eq!(std::fs::read_to_string(folder.join("*")).unwrap(), "star before");
    assert!(folder.join("mail/m1/1.pdf").exists(), "the server's own files stay");
    assert_eq!(std::fs::read_to_string(folder.join("notes/a.txt")).unwrap(), "one");
    assert!(!folder.join("new.txt").exists());
    assert_eq!(std::fs::read_to_string(folder.join("keep.txt")).unwrap(), "by hand");

    // A turn that changed nothing puts nothing back.
    let asked = s.send(&chat, "t2", "hello").await.message;
    feed.until_bot_message().await;
    let (_, body) = s.http("POST", &format!("/api/messages/{}/rewind", asked.id), None, &[]).await;
    assert!(serde_json::from_str::<Rewound>(&body).unwrap().files.is_empty(), "{body}");
    s.shutdown().await;
}
