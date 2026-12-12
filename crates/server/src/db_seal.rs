//! Encrypting the database file, when the person turns it on in the vault's settings.
//!
//! The whole file is encrypted (SQLCipher, AES-256 per page), not column by column: conversation text also lives in
//! the search indexes, the event log and many tables, and one column left out would break the promise. With it on, a
//! copy of `openrustbot.sqlite` alone (a disk image, a file sync, a stolen backup of that file) reads as noise.
//!
//! The key is derived from the server's secret key (`secret-key` in the data folder, or `OPENRUSTBOT_SECRET_KEY`).
//! By default that file sits in the same folder and goes into the server's backups, so a backup restores whole;
//! whoever has the whole folder has the key too. Without the key the database cannot be read at all.
//!
//! What the person wants is a file in the data folder, not a row in the database, because it has to be known before
//! the database is opened. The file's own first bytes say how it is stored now. The two are brought together when
//! the server starts: the database is exported into a new file in the other form, checked, and moved over the old
//! one. A conversion cut short leaves the old file as it was.

use crate::api::{body, Body, Failure};
use anyhow::{bail, ensure, Context};
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteSynchronous};
use sqlx::{ConnectOptions, Connection, SqliteConnection};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const DB: &str = "openrustbot.sqlite";
/// Present when the person wants the database encrypted.
const WANTED: &str = "encrypt-database";
/// The new file while a conversion writes it.
const CONVERTING: &str = protocol::DATABASE_CONVERTING_FILE;
/// Every plain SQLite file starts with this; an encrypted one starts with random bytes.
const PLAIN_HEADER: &[u8; 16] = b"SQLite format 3\0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stored {
    Missing,
    Plain,
    Encrypted,
}

/// How the database file is stored now, from its first bytes.
pub fn stored(data_dir: &Path) -> std::io::Result<Stored> {
    use std::io::Read;
    let mut head = [0u8; 16];
    let mut f = match std::fs::File::open(data_dir.join(DB)) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Stored::Missing),
        Err(e) => return Err(e),
    };
    let mut n = 0;
    while n < head.len() {
        match f.read(head.get_mut(n..).unwrap_or_default())? {
            0 => break,
            k => n += k,
        }
    }
    Ok(match n {
        // An empty file is a database not yet written; SQLite takes it for a new one.
        0 => Stored::Missing,
        _ if &head == PLAIN_HEADER => Stored::Plain,
        _ => Stored::Encrypted,
    })
}

/// Whether the person wants the database encrypted.
pub fn wanted(data_dir: &Path) -> bool {
    data_dir.join(WANTED).exists()
}

/// Keeps what the person wants for the next start.
pub fn set_wanted(data_dir: &Path, on: bool) -> std::io::Result<()> {
    let path = data_dir.join(WANTED);
    if on {
        std::fs::write(&path, b"The server encrypts its database while this file is here.\n")
    } else {
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

/// The key as SQLCipher takes it in `PRAGMA key`: the raw key in hex, so no password stretching runs on each open.
fn raw(key: &[u8; 32]) -> String {
    let hex: String = key.iter().map(|b| format!("{b:02X}")).collect();
    format!("x'{hex}'")
}

/// The options every connection to the database at `path` opens with; the key comes first, as SQLCipher needs it
/// before anything is read.
pub fn options(path: &Path, key: Option<&[u8; 32]>) -> SqliteConnectOptions {
    let options = SqliteConnectOptions::new().filename(path);
    match key {
        Some(k) => options.pragma("key", format!("\"{}\"", raw(k))),
        None => options,
    }
}

/// The key the database of `data_dir` opens with as it is stored now: none for a plain file, the secret key's for an
/// encrypted one. For the commands that read a data folder beside a server or without one (backup, restore).
pub fn key_for(data_dir: &Path, secrets: Option<&crate::secrets::Sealer>) -> anyhow::Result<Option<[u8; 32]>> {
    match stored(data_dir)? {
        Stored::Encrypted => {
            let Some(s) = secrets else {
                bail!("the database is encrypted, and there is no secret key to open it: keep secret-key in the data folder or set OPENRUSTBOT_SECRET_KEY")
            };
            Ok(Some(*s.database_key()))
        }
        _ => Ok(None),
    }
}

/// As `key_for`, with the secret key of `data_dir` or of `OPENRUSTBOT_SECRET_KEY`, as the server would find it.
pub fn folder_key(data_dir: &Path) -> anyhow::Result<Option<[u8; 32]>> {
    let given = std::env::var("OPENRUSTBOT_SECRET_KEY").ok();
    key_for(data_dir, crate::secrets::Sealer::read(data_dir, given.as_deref())?.as_ref())
}

/// Brings the database file to the form the person wants before the server opens it, and returns the key to open
/// it with. An encrypted file the key does not open is never written over: the server refuses to start instead. A
/// conversion that fails (a full disk) leaves the file as it was, and the server opens it in that form rather than
/// not at all; the setting's status then shows the file is not yet as the switch says.
pub async fn prepare(data_dir: &Path, key: &[u8; 32]) -> anyhow::Result<Option<[u8; 32]>> {
    // What a conversion cut short left behind; the old file is whole, so these are only in the way.
    for leftover in [CONVERTING.to_owned(), format!("{CONVERTING}-journal")] {
        if let Err(e) = remove_if_there(&data_dir.join(&leftover)) {
            tracing::warn!("cannot remove {leftover} from the data folder: {e}");
        }
    }
    let want = wanted(data_dir);
    match (stored(data_dir)?, want) {
        (Stored::Missing, true) => Ok(Some(*key)),
        (Stored::Missing, false) | (Stored::Plain, false) => Ok(None),
        (Stored::Encrypted, _) => {
            check_opens(&data_dir.join(DB), Some(key)).await?;
            if want {
                return Ok(Some(*key));
            }
            if !converted(data_dir, key, false).await {
                return Ok(Some(*key));
            }
            tracing::info!("the database is stored plain again");
            Ok(None)
        }
        (Stored::Plain, true) => {
            if !converted(data_dir, key, true).await {
                return Ok(None);
            }
            tracing::info!("the database is encrypted now");
            Ok(Some(*key))
        }
    }
}

/// Whether the conversion went through; when it did not, the old file is as it was and the new one is gone.
async fn converted(data_dir: &Path, key: &[u8; 32], encrypt: bool) -> bool {
    match convert(data_dir, key, encrypt).await {
        Ok(()) => true,
        Err(e) => {
            let _ = std::fs::remove_file(data_dir.join(CONVERTING));
            let to = if encrypt { "encrypt" } else { "decrypt" };
            tracing::error!("cannot {to} the database, so it opens as it is; the next start tries again: {e:#}");
            false
        }
    }
}

async fn check_opens(path: &Path, key: Option<&[u8; 32]>) -> anyhow::Result<()> {
    let opened = async {
        let mut c = options(path, key).create_if_missing(false).read_only(true).connect().await?;
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master").fetch_one(&mut c).await?;
        c.close().await?;
        anyhow::Ok(n)
    };
    if let Err(e) = opened.await {
        bail!(
            "{} is encrypted with another key ({e}); start the server with the secret key it was encrypted with (secret-key in the data folder or OPENRUSTBOT_SECRET_KEY)",
            path.display()
        );
    }
    Ok(())
}

/// Writes the database into a new file, encrypted or plain, checks it, and moves it over the old one.
async fn convert(data_dir: &Path, key: &[u8; 32], encrypt: bool) -> anyhow::Result<()> {
    let path = data_dir.join(DB);
    let target = data_dir.join(CONVERTING);
    let mut source = options(&path, (!encrypt).then_some(key))
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(30))
        .connect()
        .await
        .with_context(|| format!("open {}", path.display()))?;
    // Everything still in the write-ahead log goes into the file first, so the old log can go with the old file.
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&mut source).await?;
    let before = counts(&mut source).await?;
    let target_text = target.to_str().context("the data folder's path is not UTF-8")?;
    // Made here, empty and readable by this user alone: the source is opened without creating files, which an
    // attached database inherits.
    drop(engine::platform::create_private(&target)?);
    sqlx::query("ATTACH DATABASE ? AS converted KEY ?")
        .bind(target_text)
        .bind(if encrypt { raw(key) } else { String::new() })
        .execute(&mut source)
        .await
        .context("make the converted database")?;
    sqlx::query("SELECT sqlcipher_export('converted')").execute(&mut source).await.context("copy the database")?;
    let version: i64 = sqlx::query_scalar("PRAGMA main.user_version").fetch_one(&mut source).await?;
    sqlx::query(&format!("PRAGMA converted.user_version = {version}")).execute(&mut source).await?;
    sqlx::query("DETACH DATABASE converted").execute(&mut source).await?;
    source.close().await?;

    let checked = async {
        let mut c = options(&target, encrypt.then_some(key)).create_if_missing(false).connect().await?;
        let result: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&mut c).await?;
        ensure!(result == "ok", "the converted database is damaged: {result}");
        ensure!(counts(&mut c).await? == before, "the converted database does not hold the same rows");
        c.close().await?;
        anyhow::Ok(())
    };
    if let Err(e) = checked.await {
        let _ = std::fs::remove_file(&target);
        return Err(e);
    }
    // The old file's log and index are empty after the checkpoint above; left beside the new file they would be
    // taken for its own.
    for end in ["-wal", "-shm", "-journal"] {
        remove_if_there(&PathBuf::from(format!("{}{end}", path.display())))?;
    }
    std::fs::rename(&target, &path).with_context(|| format!("move the converted database to {}", path.display()))?;
    engine::platform::set_mode(&path, 0o600)?;
    Ok(())
}

/// The number of rows of every table, to tell a whole copy from a partial one.
async fn counts(c: &mut SqliteConnection) -> anyhow::Result<Vec<(String, i64)>> {
    let names: Vec<String> = sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").fetch_all(&mut *c).await?;
    let mut out = Vec::with_capacity(names.len());
    for name in names {
        let quoted = name.replace('"', "\"\"");
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM \"{quoted}\"")).fetch_one(&mut *c).await?;
        out.push((name, n));
    }
    Ok(out)
}

fn remove_if_there(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The options of the server's own connections, for the form the file is in after `prepare`.
pub fn server_options(data_dir: &Path, key: Option<&[u8; 32]>) -> SqliteConnectOptions {
    options(&data_dir.join(DB), key)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
        // 8 MiB of pages per connection, not SQLite's 2: a search or a long chat read again then stays in memory. It
        // is filled only as pages are read, and the five connections stay well under what the app uses otherwise.
        .pragma("cache_size", "-8192")
}

type AppState = std::sync::Arc<crate::App>;

pub(crate) fn routes() -> axum::Router<AppState> {
    axum::Router::new().route("/api/database/encryption", axum::routing::get(status).put(set))
}

fn status_of(app: &crate::App) -> Result<protocol::DatabaseEncryption, Failure> {
    let dir = &app.config.data_dir;
    let encrypted = stored(dir).map_err(anyhow::Error::from)? == Stored::Encrypted;
    Ok(protocol::DatabaseEncryption { on: wanted(dir), encrypted })
}

/// `GET /api/database/encryption`.
async fn status(State(app): State<AppState>) -> Result<Json<protocol::DatabaseEncryption>, Failure> {
    Ok(Json(status_of(&app)?))
}

/// `PUT /api/database/encryption`: kept for the next start, as the file is converted while nothing has it open.
async fn set(
    State(app): State<AppState>,
    axum::Extension(caller): axum::Extension<crate::access::Caller>,
    b: Body<protocol::SetDatabaseEncryption>,
) -> Result<Json<protocol::DatabaseEncryption>, Failure> {
    let change = body(b)?;
    if caller.role != protocol::account::Role::Owner {
        return Err(Failure(StatusCode::FORBIDDEN, protocol::ErrorCode::Forbidden, i18n::Key::DatabaseOwnerOnly.into()));
    }
    set_wanted(&app.config.data_dir, change.on).map_err(anyhow::Error::from)?;
    tracing::info!(on = change.on, "the database's encryption is applied at the next start");
    Ok(Json(status_of(&app)?))
}
