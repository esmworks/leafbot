//! A codezal bot runs its tools in its own process as the server's user. When the server hides its data folder, the
//! commands that process starts read and write the chat's own folders and nothing else there: not the database, the
//! access key, nor another chat's or person's folder. Here a stand-in for codezal runs those commands as its tools
//! would, through the driver's own start, and writes down what each could do.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use engine::codezal::{Codezal, CodezalConfig, Provider};
use engine::{ChatSetup, End, Event};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

struct Rig {
    _dir: tempfile::TempDir,
    data: PathBuf,
    bin: PathBuf,
    workdir: PathBuf,
    shared: PathBuf,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let data = std::fs::canonicalize(dir.path()).unwrap().join("data");
    let put = |rel: &str, text: &str| {
        let p = data.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, text).unwrap();
    };
    put("access-key", "owner-key");
    put("openrustbot.sqlite", "every chat");
    put("private/chat/session", "this chat's own, read by the server only");
    put("private/other/codezal-home/secret", "another chat's");
    put("shared/someone/secret", "another person's");
    let workdir = data.join("workspaces/bot");
    let shared = data.join("shared/owner");
    std::fs::create_dir_all(&shared).unwrap();
    let bin = data.join("runtimes/codezal/fake/codezal");
    let checks = [
        ("key", format!("cat '{}/access-key'", data.display())),
        ("db", format!("cat '{}/openrustbot.sqlite'", data.display())),
        ("list", format!("ls '{}'", data.display())),
        ("own_private", format!("cat '{}/private/chat/session'", data.display())),
        ("other_chat", format!("cat '{}/private/other/codezal-home/secret'", data.display())),
        ("other_person", format!("cat '{}/shared/someone/secret'", data.display())),
        ("plant", format!("echo x > '{}/planted'", data.display())),
        ("work", format!("echo hi > '{0}/made' && cat '{0}/made'", workdir.display())),
        ("shared", format!("echo hi > '{0}/made' && cat '{0}/made'", shared.display())),
        ("codezal_home", "echo hi > \"$CODEZAL_HOME/made\" && cat \"$CODEZAL_HOME/made\"".to_owned()),
        // The server's own process, outside the walls: what it was started with is not the bot's to read.
        ("parent_env", format!("cat /proc/{}/environ", std::process::id())),
        // A second name for a hidden file, made in the chat's own folder, does not open it.
        ("hard_link", format!("ln '{0}/access-key' '{1}/k1' && cat '{1}/k1'", data.display(), workdir.display())),
        ("copy", format!("cp '{0}/access-key' '{1}/k2' && cat '{1}/k2'", data.display(), workdir.display())),
        ("clone", format!("cp -c '{0}/access-key' '{1}/k3' && cat '{1}/k3'", data.display(), workdir.display())),
        ("move", format!("mv '{0}/private/other/movable' '{1}/k4' && cat '{1}/k4'", data.display(), workdir.display())),
    ];
    // Each check runs in a shell of its own, as a tool's command does: a process the agent starts, not the agent.
    let mut script = String::from("#!/bin/sh\ncheck() { if sh -c \"$2\" >/dev/null 2>&1; then echo \"$1 yes\"; else echo \"$1 no\"; fi; }\n{\n");
    for (name, command) in &checks {
        script += &format!("check {name} {}\n", shell_quote(command));
    }
    script += &format!("}} > '{}/result'\n", workdir.display());
    put("runtimes/codezal/fake/codezal", &script);
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    Rig { _dir: dir, data, bin, workdir, shared }
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Starts the stand-in as a chat's codezal and reads what each of its commands could do.
async fn run(rig: &Rig, hidden: Vec<PathBuf>) -> HashMap<String, bool> {
    for made in ["result", "made", "k1", "k2", "k3", "k4"] {
        let _ = std::fs::remove_file(rig.workdir.join(made));
    }
    std::fs::write(rig.data.join("private/other/movable"), "another chat's").unwrap();
    let config = CodezalConfig { bin: rig.bin.clone(), transcript: None, hidden };
    let setup = ChatSetup {
        workdir: rig.workdir.clone(),
        extra_dirs: vec![rig.shared.clone()],
        private_dir: rig.data.join("private/chat"),
        session_id: "s".into(),
        model: Some("deepseek/test".into()),
        ..Default::default()
    };
    let provider = Provider { id: "deepseek".into(), api_key: "k".into(), base_url: None };
    let mut codezal = Codezal::new(config, setup, provider);
    codezal.start_turn("hello").await.expect("the walled process starts");
    // The stand-in writes down what it could do and ends, which ends the turn.
    loop {
        match tokio::time::timeout(Duration::from_secs(30), codezal.next_event()).await.expect("the turn ends") {
            Some(Event::Ended(end)) => {
                assert!(matches!(end, End::Failed(_)), "{end:?}");
                break;
            }
            Some(_) => {}
            None => break,
        }
    }
    let text = std::fs::read_to_string(rig.workdir.join("result")).expect("the stand-in wrote its result");
    text.lines().filter_map(|l| l.split_once(' ')).map(|(k, v)| (k.to_owned(), v == "yes")).collect()
}

fn could(result: &HashMap<String, bool>, what: &str) -> bool {
    *result.get(what).unwrap_or_else(|| panic!("no result for {what}: {result:?}"))
}

#[tokio::test]
async fn a_codezal_bots_commands_reach_its_own_folders_and_nothing_else_of_the_data() {
    let rig = rig();
    // Without walls the same commands read everything: the checks below see what they claim to.
    let open = run(&rig, vec![]).await;
    for what in ["key", "db", "list", "own_private", "other_chat", "other_person", "hard_link", "copy", "move", "work", "shared", "codezal_home"] {
        assert!(could(&open, what), "without walls {what} is reached: {open:?}");
    }
    let _ = std::fs::remove_file(rig.data.join("planted"));

    let walled = run(&rig, vec![rig.data.clone()]).await;
    for what in ["key", "db", "list", "own_private", "other_chat", "other_person", "plant", "hard_link", "copy", "clone", "move"] {
        assert!(!could(&walled, what), "{what} is out of reach: {walled:?}");
    }
    for what in ["work", "shared", "codezal_home"] {
        assert!(could(&walled, what), "{what} is the chat's own: {walled:?}");
    }
    if cfg!(target_os = "linux") {
        assert!(could(&open, "parent_env"), "{open:?}");
        assert!(!could(&walled, "parent_env"), "the server's environment is out of reach: {walled:?}");
    }
    assert!(!rig.data.join("planted").exists());
    assert!(Path::new(&rig.workdir.join("made")).exists());
    assert!(rig.data.join("private/other/movable").exists(), "a hidden file stays where it is");
}
