//! Sign-ins brought into the vault from an exported passwords file.
// A test crate: a panic here is a failed test, which is what it should be.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

mod common;

use common::*;
use serde_json::{Value, json};

#[tokio::test]
async fn a_passwords_file_is_previewed_then_kept_without_its_passwords_showing() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(dir.path()).await;
    let kept = json!({ "site": "github.com", "username": "ada", "password": "Old-Pass-1" });
    assert_eq!(s.http("POST", "/api/vault/logins", Some(&kept.to_string()), &[]).await.0, 200);

    let csv = "name,url,username,password,totp\n\
               GitHub,https://github.com/login,ada,New-Pass-1,\n\
               Dev,https://dev.to/enter,\"co,dezal\",Pass-Dev-1,JBSWY3DPEHPK3PXP\n\
               Dev again,https://www.dev.to,\"co,dezal\",Pass-Dev-2,\n\
               Old,http://example.com,ada,Pass-Http-1,\n\
               App,android://com.example,ada,Pass-App-1,\n\
               Shop,https://shop.example.com,,Pass-Shop-1,\n\
               Bank,https://bank.example.com,ada,Pass-Bank-1,not a secret\n";
    let ask = |apply: bool| json!({ "csv": csv, "apply": apply }).to_string();
    let (status, text) = s.http("POST", "/api/vault/logins/import", Some(&ask(false)), &[]).await;
    assert_eq!(status, 200, "{text}");
    assert!(!text.contains("Pass-"), "{text}");
    let got: Value = serde_json::from_str(&text).unwrap();
    let added: Vec<(&str, &str, bool)> = got["add"].as_array().unwrap().iter().map(|a| (a["site"].as_str().unwrap(), a["username"].as_str().unwrap(), a["hasTotp"].as_bool().unwrap())).collect();
    assert_eq!(added, [("dev.to", "co,dezal", true), ("example.com", "ada", false)]);
    let why: Vec<(u64, &str)> = got["skipped"].as_array().unwrap().iter().map(|k| (k["line"].as_u64().unwrap(), k["reason"].as_str().unwrap())).collect();
    assert_eq!(why, [(2, "exists"), (4, "duplicate"), (5, "notHttps"), (6, "noSite"), (7, "noUsername")]);
    assert_eq!((got["totpDropped"].as_u64(), got["saved"].as_u64()), (Some(1), Some(0)));
    let (_, listed) = s.http("GET", "/api/vault/logins", None, &[]).await;
    assert!(!listed.contains("dev.to"), "a preview keeps nothing: {listed}");

    let (status, text) = s.http("POST", "/api/vault/logins/import", Some(&ask(true)), &[]).await;
    assert_eq!(status, 200, "{text}");
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["saved"], 2);
    let (_, listed) = s.http("GET", "/api/vault/logins", None, &[]).await;
    assert!(listed.contains("\"dev.to\"") && listed.contains("\"example.com\"") && !listed.contains("Pass-"), "{listed}");
    // What was there stays as it was.
    let raw: Vec<Vec<u8>> = sqlx::query_scalar("SELECT secret FROM vault_logins").fetch_all(&s.app.hub.read).await.unwrap();
    assert!(raw.iter().all(|r| !String::from_utf8_lossy(r).contains("Pass")));

    let (status, text) = s.http("POST", "/api/vault/logins/import", Some(&json!({ "csv": "title,notes\na,b\n" }).to_string()), &[]).await;
    assert_eq!(status, 400, "{text}");
    s.shutdown().await;
}
