//! The client against a real server running the script engine.

use client::{Api, ChatStore, Endpoint, Update};
use protocol::{Author, MessageStatus, ServerMsg};
use std::time::Duration;

const KEY: &str = "client-test-key-0123456789abcdef0123";

async fn start(dir: &std::path::Path) -> (Endpoint, tokio::sync::oneshot::Sender<()>, tokio::task::JoinHandle<()>) {
    let app = server::open(server::Config {
        data_dir: dir.to_owned(),
        listen: "127.0.0.1:0".parse().unwrap(),
        engine: server::EngineChoice::Script,
        extra_hosts: vec![],
        idle_close: Duration::from_secs(60),
        access_key: Some(KEY.into()),
        pi: Default::default(),
        secret_key: None,
            public_url: None,
            access_poll: Duration::from_secs(60),
            card_waits: Default::default(),
    })
    .await
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (tx, rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        server::serve_on(app, listener, async {
            let _ = rx.await;
        })
        .await
        .unwrap();
    });
    (Endpoint { base, key: KEY.into() }, tx, task)
}

#[tokio::test]
async fn sends_a_message_and_follows_the_answer_into_the_store() {
    let dir = tempfile::tempdir().unwrap();
    let (endpoint, stop, task) = start(dir.path()).await;
    let api = Api::new(endpoint.clone());
    let chat = api.state().await.unwrap().chats[0].id.clone();
    let mut feed = client::connect(endpoint.clone(), None);
    assert_eq!(feed.recv().await.unwrap(), Update::Connected);

    api.send(&chat, &client::nonce(), "selam").await.unwrap();
    let mut store = ChatStore::default();
    let answer = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(Update::Event(e)) = feed.recv().await {
                store.apply(e);
            }
            if let Some(m) = store.messages(&chat).iter().find(|m| matches!(m.author, Author::Bot { .. })) {
                return m.clone();
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(answer.status, MessageStatus::Done);
    assert!(store.live(&chat).is_none());
    assert_eq!(store.last_rev, Some(2));

    // A file goes up first, then with a message; the name keeps its letters.
    let file = api.upload("not defteri ü.txt", "text/plain", b"kalem".to_vec()).await.unwrap();
    assert_eq!((file.name.as_str(), file.size), ("not defteri ü.txt", 5));
    let sent = api.send_with_files(&chat, &client::nonce(), "", vec![file.id.clone()]).await.unwrap();
    assert!(matches!(sent.message.parts.as_slice(), [protocol::Part::File { id, .. }] if *id == file.id));
    let tr = Api::new(endpoint.clone()).with_language("tr");
    let err = tr.send_with_files(&chat, &client::nonce(), "", vec!["nope".into()]).await.unwrap_err().to_string();
    assert!(err.contains("Böyle bir dosya yok."), "{err}");

    let wrong = Api::new(Endpoint { key: "nope".into(), ..endpoint });
    let err = wrong.state().await.unwrap_err().to_string();
    assert!(err.contains("401"), "{err}");

    let _ = stop.send(());
    task.await.unwrap();
}

#[tokio::test]
async fn the_feed_reconnects_after_a_restart_and_brings_only_new_events() {
    let dir = tempfile::tempdir().unwrap();
    let (endpoint, stop, task) = start(dir.path()).await;
    let port = endpoint.base.rsplit(':').next().unwrap().to_owned();
    let api = Api::new(endpoint.clone());
    let chat = api.state().await.unwrap().chats[0].id.clone();
    let mut feed = client::connect(endpoint.clone(), None);
    api.send(&chat, "a", "one").await.unwrap();
    let mut revs = vec![];
    while revs.len() < 2 {
        if let Some(Update::Event(ServerMsg::Message { rev, .. })) = feed.recv().await {
            revs.push(rev);
        }
    }
    let _ = stop.send(());
    task.await.unwrap();

    // Same data, same port: the feed must find the server again on its own.
    let app = server::open(server::Config {
        data_dir: dir.path().to_owned(),
        listen: "127.0.0.1:0".parse().unwrap(),
        engine: server::EngineChoice::Script,
        extra_hosts: vec![],
        idle_close: Duration::from_secs(60),
        access_key: Some(KEY.into()),
        pi: Default::default(),
        secret_key: None,
            public_url: None,
            access_poll: Duration::from_secs(60),
            card_waits: Default::default(),
    })
    .await
    .unwrap();
    let listener = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}")).await.unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let task = tokio::spawn(async move {
        server::serve_on(app, listener, async {
            let _ = rx.await;
        })
        .await
        .unwrap();
    });
    api.send(&chat, "b", "two").await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        while revs.len() < 4 {
            if let Some(Update::Event(ServerMsg::Message { rev, .. })) = feed.recv().await {
                revs.push(rev);
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(revs, [1, 2, 3, 4], "nothing twice, nothing lost");
    let _ = tx.send(());
    task.await.unwrap();
}
