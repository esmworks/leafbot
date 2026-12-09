//! The SQLite database and the access key file.
//!
//! Writes go through one connection (held by the hub), so agent events and HTTP requests never meet as two
//! writers and SQLite never answers `SQLITE_BUSY`. Reads use a small pool; WAL lets them run beside the writer.

use rand::RngCore;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::{ConnectOptions, SqliteConnection, SqlitePool};
use std::path::Path;

/// The database migrations this server knows; a backup from a server with more is refused.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Opens the database, encrypting or decrypting it first when the person changed that (see `db_seal`); `key` is
/// the one the file is encrypted with.
pub async fn open(data_dir: &Path, key: &[u8; 32]) -> anyhow::Result<(SqliteConnection, SqlitePool)> {
    let key = crate::db_seal::prepare(data_dir, key).await?;
    let options = crate::db_seal::server_options(data_dir, key.as_ref());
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
    let mut f = engine::platform::create_private(&path)?;
    std::io::Write::write_all(&mut f, key.as_bytes())?;
    Ok(key)
}
