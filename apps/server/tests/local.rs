//! Local mode with the real server program: the app starts it once, joins it after that, and stops it.

use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_openrustbot-server");

/// Running, not merely a zombie waiting for this test process (its parent) to read its end.
fn alive(pid: u32) -> bool {
    let out = std::process::Command::new("ps").args(["-o", "stat=", "-p", &pid.to_string()]).output().unwrap();
    let stat = String::from_utf8_lossy(&out.stdout);
    !stat.trim().is_empty() && !stat.trim_start().starts_with('Z')
}

#[tokio::test]
async fn the_app_starts_one_server_joins_it_and_stops_it() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    // The script engine installs no agent CLIs.
    let first = client::local::join_or_start(&data, BIN.as_ref(), &["--engine", "script"]).await.unwrap();
    let pid = first.started.expect("started by this call");
    assert!(alive(pid));
    let state = client::Api::new(first.endpoint.clone()).state().await.unwrap();
    assert_eq!(state.chats.len(), 1);

    // A second app finds it and starts nothing.
    let second = client::local::join_or_start(&data, BIN.as_ref(), &["--engine", "script"]).await.unwrap();
    assert_eq!((second.started, second.endpoint.base.as_str()), (None, first.endpoint.base.as_str()));

    client::local::stop(pid);
    let deadline = Instant::now() + Duration::from_secs(15);
    while alive(pid) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!alive(pid), "the server stops on TERM");
    assert!(!data.join(protocol::LOCAL_SERVER_FILE).exists(), "a stopped server takes its file away");
    assert!(client::local::running(&data).await.is_none());

    // A file left by a server that died without cleaning up is not taken for a running one.
    std::fs::write(data.join(protocol::LOCAL_SERVER_FILE), format!(r#"{{"pid":{pid},"port":1}}"#)).unwrap();
    let third = client::local::join_or_start(&data, BIN.as_ref(), &["--engine", "script"]).await.unwrap();
    let again = third.started.expect("a new server");
    assert_ne!(third.endpoint.base, "http://127.0.0.1:1");
    client::local::stop(again);
    let deadline = Instant::now() + Duration::from_secs(15);
    while alive(again) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!alive(again));
}

#[tokio::test]
async fn a_server_that_cannot_start_says_where_to_look() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let err = client::local::join_or_start(&data, BIN.as_ref(), &["--engine", "nope"]).await.unwrap_err();
    assert!(format!("{err:#}").contains("server.log"), "{err:#}");
}
