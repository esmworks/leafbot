//! The SQLite database and the access key file.
//!
//! Writes go through one connection (held by the hub), so agent events and HTTP requests never meet as two
//! writers and SQLite never answers `SQLITE_BUSY`. Reads use a small pool; WAL lets them run beside the writer.

use rand::RngCore;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{ConnectOptions, SqliteConnection, SqlitePool};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::time::Duration;

/// The database migrations this server knows; a backup from a server with more is refused.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

pub async fn open(data_dir: &Path) -> anyhow::Result<(SqliteConnection, SqlitePool)> {
    let options = SqliteConnectOptions::new()
        .filename(data_dir.join("openrustbot.sqlite"))
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let mut writer = options.clone().connect().await?;
    MIGRATOR.run(&mut writer).await?;
    let read = SqlitePoolOptions::new().max_connections(4).connect_with(options.read_only(true)).await?;
    Ok((writer, read))
}

/// The key every client sends as `Authorization: Bearer`. Made once and kept in a 0600 file.
pub fn access_key(data_dir: &Path) -> anyhow::Result<String> {
    let path = data_dir.join("access-key");
    if let Ok(key) = std::fs::read_to_string(&path) {
        let key = key.trim().to_owned();
        anyhow::ensure!(key.len() >= 32, "{} is too short", path.display());
        return Ok(key);
    }
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let key: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let mut f = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&path)?;
    std::io::Write::write_all(&mut f, key.as_bytes())?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    Ok(key)
}
