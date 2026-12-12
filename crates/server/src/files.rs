//! Files people send with their messages. Each is kept once under `<data>/files/<sha256>`, and the database holds
//! only who sent it, under what name and type. An agent gets a copy in a folder it reaches and the path in its prompt.

use crate::{App, new_id, now_ms};
use futures_util::StreamExt;
use protocol::FileInfo;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

/// The largest file taken.
pub const MAX_BYTES: u64 = 25 << 20;
/// The most files one message carries.
pub const MAX_PER_MESSAGE: usize = 10;

pub enum Refused {
    TooLarge,
    BadName,
    Other(anyhow::Error),
}

impl From<anyhow::Error> for Refused {
    fn from(e: anyhow::Error) -> Self {
        Refused::Other(e)
    }
}

impl From<std::io::Error> for Refused {
    fn from(e: std::io::Error) -> Self {
        Refused::Other(e.into())
    }
}

impl From<sqlx::Error> for Refused {
    fn from(e: sqlx::Error) -> Self {
        Refused::Other(e.into())
    }
}

fn dir(app: &App) -> PathBuf {
    app.config.data_dir.join("files")
}

/// Removes a file's bytes once no file has them.
pub async fn remove_bytes(app: &App, sha256: &str) {
    if let Err(e) = tokio::fs::remove_file(dir(app).join(sha256)).await
        && e.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!("cannot remove a deleted file's bytes: {e}");
    }
}

/// Removes the bytes of deleted files, by content hash, that no file has any more.
pub async fn remove_unused(app: &App, hashes: Vec<String>) -> anyhow::Result<()> {
    for sha in hashes {
        if !app.hub.file_bytes_used(&sha).await? {
            remove_bytes(app, &sha).await;
        }
    }
    Ok(())
}

/// What an upload is written to before it has its name.
pub const UPLOAD_PREFIX: &str = ".upload-";

/// Removes uploads a stopped server left half written.
pub fn clear_leftovers(data_dir: &Path) -> std::io::Result<()> {
    let Ok(entries) = std::fs::read_dir(data_dir.join("files")) else { return Ok(()) };
    for e in entries.flatten() {
        if e.file_name().to_string_lossy().starts_with(UPLOAD_PREFIX) {
            std::fs::remove_file(e.path())?;
        }
    }
    Ok(())
}

/// A file name as it may be shown and written into a folder: no path, no control characters, at most 200 characters.
pub fn clean_name(name: &str) -> Option<String> {
    let name = name.trim();
    let ok = !name.is_empty()
        && name.chars().count() <= 200
        && !name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
        && name != "."
        && name != ".."
        && !name.starts_with('.');
    ok.then(|| name.to_owned())
}

/// A media type as the client gave it, when it looks like one; `application/octet-stream` otherwise.
pub fn clean_mime(mime: Option<&str>) -> String {
    let m = mime.unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let ok = m.len() <= 100
        && m.split_once('/').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        && m.chars().all(|c| c.is_ascii_alphanumeric() || "/.+-_".contains(c));
    if ok { m } else { "application/octet-stream".into() }
}

/// Saves what the body holds, checking its size as it comes.
pub async fn save(app: &App, owner: &str, name: &str, mime: Option<&str>, body: axum::body::Body) -> Result<FileInfo, Refused> {
    let name = clean_name(name).ok_or(Refused::BadName)?;
    let dir = dir(app);
    tokio::fs::create_dir_all(&dir).await?;
    let temp = dir.join(format!("{UPLOAD_PREFIX}{}", new_id()));
    let result = async {
        let mut file = tokio::fs::File::create(&temp).await?;
        let (mut hash, mut size) = (Sha256::new(), 0u64);
        let mut stream = body.into_data_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| Refused::Other(anyhow::anyhow!("reading the upload: {e}")))?;
            size += chunk.len() as u64;
            if size > MAX_BYTES {
                return Err(Refused::TooLarge);
            }
            hash.update(&chunk);
            file.write_all(&chunk).await?;
        }
        file.sync_all().await?;
        let sha: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        let kept = dir.join(&sha);
        if tokio::fs::try_exists(&kept).await? {
            tokio::fs::remove_file(&temp).await?;
        } else {
            tokio::fs::rename(&temp, &kept).await?;
        }
        Ok((sha, size))
    }
    .await;
    let (sha, size) = match result {
        Ok(r) => r,
        Err(e) => {
            let _ = tokio::fs::remove_file(&temp).await;
            return Err(e);
        }
    };
    let info = FileInfo { id: new_id(), name, mime: clean_mime(mime), size };
    let mut w = app.hub.writer().await;
    sqlx::query("INSERT INTO files (id, owner, sha256, name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(&info.id)
        .bind(owner)
        .bind(&sha)
        .bind(&info.name)
        .bind(&info.mime)
        .bind(size as i64)
        .bind(now_ms())
        .execute(&mut *w)
        .await?;
    Ok(info)
}

/// `owner`'s file `id`, and where its bytes are.
pub async fn get(app: &App, owner: &str, id: &str) -> anyhow::Result<Option<(FileInfo, PathBuf)>> {
    let row = sqlx::query("SELECT name, mime, size, sha256 FROM files WHERE id = ? AND owner = ?").bind(id).bind(owner).fetch_optional(&app.hub.read).await?;
    Ok(row.map(|r| {
        let info = FileInfo { id: id.into(), name: r.get(0), mime: r.get(1), size: r.get::<i64, _>(2) as u64 };
        (info, dir(app).join(r.get::<String, _>(3)))
    }))
}

/// Copies the files where `chat`'s agent reads them (see [`crate::project_dir::attachments_home`]), and says where they
/// are, as a line to add to the prompt: by a path in its working folder, or the full path when they are beside it.
pub async fn hand_to_agent(app: &App, chat: &crate::hub::ChatRow, owner: &str, files: &[(FileInfo, PathBuf)]) -> anyhow::Result<String> {
    if files.is_empty() {
        return Ok(String::new());
    }
    let (home, working) = crate::project_dir::attachments_home(&app.config.data_dir, chat);
    let mut lines = vec![];
    for (rel, info) in copy_for_agent(&home, owner, files).await?.iter().zip(files.iter().map(|f| &f.0)) {
        let shown = if working { rel.clone() } else { home.join(rel) };
        lines.push(format!("- {} ({}, {} bytes)", shown.display(), info.mime, info.size));
    }
    let where_ = if working { ", in your working folder" } else { "" };
    Ok(format!("\n\n{}{where_}:\n{}", engine::pictures::FILES_HEADER, lines.join("\n")))
}

/// Copies the files into `home`, each under `attachments/<owner>/<id>/<name>`, and gives those paths: a folder may be
/// shared by everyone who uses the bot, so each person's files go in a folder of their own.
pub async fn copy_for_agent(home: &Path, owner: &str, files: &[(FileInfo, PathBuf)]) -> anyhow::Result<Vec<PathBuf>> {
    let mut paths = vec![];
    for (info, path) in files {
        let rel = Path::new("attachments").join(owner).join(&info.id).join(&info.name);
        let to = home.join(&rel);
        tokio::fs::create_dir_all(anyhow::Context::context(to.parent(), "a file has no folder")?).await?;
        if !tokio::fs::try_exists(&to).await? {
            tokio::fs::copy(path, &to).await?;
        }
        paths.push(rel);
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_inside_their_folder() {
        assert_eq!(clean_name(" rapor 2026.pdf ").as_deref(), Some("rapor 2026.pdf"));
        assert_eq!(clean_name("çizim.png").as_deref(), Some("çizim.png"));
        for bad in ["", "..", ".", "../x", "a/b", "a\\b", ".env", "a\nb", "C:x", &"a".repeat(201)] {
            assert_eq!(clean_name(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn types_are_kept_only_when_they_look_like_one() {
        assert_eq!(clean_mime(Some("image/PNG")), "image/png");
        assert_eq!(clean_mime(Some("text/plain; charset=utf-8")), "text/plain");
        assert_eq!(clean_mime(Some("text/html<script>")), "application/octet-stream");
        assert_eq!(clean_mime(None), "application/octet-stream");
    }
}
