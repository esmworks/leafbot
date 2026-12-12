//! Files on Telegram. A photo, document, audio, voice note, video, round video or animation the paired account sends
//! is downloaded and reaches the bot as a file, as if sent from the app; a voice note stays the sound file it is. The
//! bot's files go back as a photo (a picture small enough) or a document.
//!
//! A download address holds the token, so no download error is logged or kept with its address.

use super::{CallError, Client, Link};
use crate::App;
use crate::chatapp_in::{Fetched, save};
use i18n::{Key, Text};
use protocol::FileInfo;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The Bot API gives a bot files of at most 20 MB.
const DOWNLOAD_MAX: u64 = 20 << 20;
/// `sendPhoto` takes pictures of at most 10 MB; a larger one goes as a document.
const PHOTO_MAX: usize = 10 << 20;
/// `sendDocument` takes files of at most 50 MB.
const SEND_MAX: usize = 50 << 20;

/// A file of a message, as Telegram names it.
pub(super) struct Media {
    file_id: String,
    name: String,
    mime: Option<String>,
    size: Option<u64>,
}

/// The files of a message `id`; a sticker, a location or a contact is none.
pub(super) fn found(m: &Value, id: i64) -> Vec<Media> {
    let mut media = vec![];
    // A photo comes in several sizes, the largest last.
    if let Some(photo) = m.get("photo").and_then(Value::as_array).and_then(|sizes| sizes.last()) {
        media.extend(one(photo, format!("photo-{id}.jpg"), Some("image/jpeg")));
    }
    for (kind, fallback, mime) in [
        ("document", format!("file-{id}"), None),
        ("audio", format!("audio-{id}.mp3"), None),
        ("voice", format!("voice-{id}.ogg"), Some("audio/ogg")),
        ("video", format!("video-{id}.mp4"), None),
        ("video_note", format!("video-note-{id}.mp4"), Some("video/mp4")),
        ("animation", format!("animation-{id}.mp4"), None),
    ] {
        if let Some(f) = m.get(kind).filter(|f| f.is_object()) {
            let name = f.get("file_name").and_then(Value::as_str).filter(|n| !n.trim().is_empty()).map(str::to_owned).unwrap_or(fallback);
            media.extend(one(f, name, mime));
        }
    }
    // A GIF comes as both a document and an animation of the same file: it is taken once.
    let mut seen = std::collections::HashSet::new();
    media.retain(|m| seen.insert(m.file_id.clone()));
    media
}

fn one(f: &Value, name: String, mime: Option<&str>) -> Option<Media> {
    Some(Media {
        file_id: f.get("file_id").and_then(Value::as_str)?.to_owned(),
        name,
        mime: f.get("mime_type").and_then(Value::as_str).or(mime).map(str::to_owned),
        size: f.get("file_size").and_then(Value::as_u64),
    })
}

/// Downloads the files and keeps them as the link's person's; one that cannot be taken is named in the chat.
pub(super) async fn take(app: &App, client: &Client, link: &Link, media: &[Media]) -> Vec<(FileInfo, PathBuf)> {
    let mut taken = vec![];
    for (i, f) in media.iter().enumerate() {
        let key = if i >= crate::files::MAX_PER_MESSAGE || f.size.is_some_and(|s| s > DOWNLOAD_MAX.min(crate::files::MAX_BYTES)) {
            Some(Key::ChatAppFileTooLarge)
        } else {
            match fetch(app, client, link, f).await {
                Ok(file) => {
                    taken.push(file);
                    None
                }
                Err(Fetched::TooLarge) => Some(Key::ChatAppFileTooLarge),
                Err(Fetched::Failed(why)) => {
                    tracing::debug!(bot = link.bot, "cannot take a file from Telegram: {why}");
                    Some(Key::ChatAppFileFailed)
                }
            }
        };
        if let Some(key) = key {
            let note = Text::with(key, [("name", f.name.clone())]).render(link.locale());
            if let Err(e) = client.say(link.tg_chat.unwrap_or_default(), &note).await {
                tracing::warn!(bot = link.bot, "cannot tell Telegram of a file: {e}");
            }
        }
    }
    taken
}

async fn fetch(app: &App, client: &Client, link: &Link, f: &Media) -> Result<(FileInfo, PathBuf), Fetched> {
    let got = client.send("getFile", json!({ "file_id": f.file_id })).await.map_err(|e| Fetched::Failed(e.to_string()))?;
    let path = got.get("file_path").and_then(Value::as_str).ok_or_else(|| Fetched::Failed("Telegram gave no file path".into()))?;
    let response = client
        .http
        .get(client.file_url(path))
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| Fetched::Failed(e.without_url().to_string()))?;
    if !response.status().is_success() {
        return Err(Fetched::Failed(format!("the download answered {}", response.status())));
    }
    if response.content_length().is_some_and(|n| n > crate::files::MAX_BYTES) {
        return Err(Fetched::TooLarge);
    }
    save(app, &link.person, &f.name, f.mime.as_deref(), response).await
}

/// One of the bot's files to the paired chat: a picture small enough as a photo, anything else as a document.
pub(super) async fn send(client: &Client, chat: i64, name: &str, mime: &str, path: &Path) -> Result<(), CallError> {
    let bytes = tokio::fs::read(path).await.map_err(|e| CallError::Other(format!("cannot read the file: {e}")))?;
    if bytes.len() > SEND_MAX {
        return Err(CallError::Other("the file is larger than Telegram takes from a bot".into()));
    }
    let photo = matches!(mime, "image/png" | "image/jpeg" | "image/webp") && bytes.len() <= PHOTO_MAX;
    let (method, field) = if photo { ("sendPhoto", "photo") } else { ("sendDocument", "document") };
    let part = reqwest::multipart::Part::bytes(bytes).file_name(name.to_owned()).mime_str(mime).map_err(|e| CallError::Other(e.without_url().to_string()))?;
    let form = reqwest::multipart::Form::new().text("chat_id", chat.to_string()).part(field, part);
    client.upload(method, form).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_names_its_files() {
        let m = json!({
            "photo": [{ "file_id": "small", "file_size": 10 }, { "file_id": "large", "file_size": 90 }],
            "voice": { "file_id": "v", "mime_type": "audio/ogg", "file_size": 5 },
            "document": { "file_id": "d", "file_name": "rapor.pdf", "mime_type": "application/pdf" },
            "sticker": { "file_id": "s" },
        });
        let got = found(&m, 7);
        let names: Vec<(&str, &str)> = got.iter().map(|f| (f.file_id.as_str(), f.name.as_str())).collect();
        assert_eq!(names, [("large", "photo-7.jpg"), ("d", "rapor.pdf"), ("v", "voice-7.ogg")]);
        assert_eq!(got[2].mime.as_deref(), Some("audio/ogg"));
        assert!(found(&json!({ "text": "hi" }), 1).is_empty());
        let gif = json!({ "document": { "file_id": "g", "file_name": "cat.mp4" }, "animation": { "file_id": "g", "file_name": "cat.mp4" } });
        assert_eq!(found(&gif, 2).len(), 1, "a GIF is a document and an animation of one file");
    }
}
