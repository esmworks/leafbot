//! `video_create`: a short video made from a description by xAI, with the key the bot's owner saved, shown in the chat
//! as the bot's file. It works as a job: the request gives an id, the job is asked about until it is done, and the
//! finished video is fetched from a temporary address. Offered only while the owner has an xAI key.

use crate::App;
use crate::mcp::{Caller, Tool};
use crate::made_files;
use crate::paid_media::{self, Key};
use anyhow::{Context, bail};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub const NAME: &str = "video_create";

const PROVIDERS: &[&str] = &["xai"];
const MODEL: &str = "grok-imagine-video-1.5";
/// One video a turn: each is slow and costs far more than a picture.
const PER_TURN: u32 = 1;
const SECONDS: (u64, u64, u64) = (1, 15, 6);
/// How long the job may take in all; under the engine's limit on one tool call (`engine::MCP_TOOL_TIMEOUT`), so the
/// bot hears our words and not the engine's.
const WAIT: Duration = Duration::from_secs(10 * 60);
/// The longest pause between asking about the job; the first ones are shorter, as a short clip is quick.
const POLL_MAX: Duration = Duration::from_secs(5);
/// A 15-second 720p clip is a few tens of megabytes; anything far bigger is not what was asked for.
const MAX_BYTES: usize = 200 << 20;

pub async fn offered(app: &App, caller: &Caller) -> bool {
    paid_media::has_key(app, caller, PROVIDERS).await
}

pub fn tool() -> Tool {
    Tool {
        name: NAME,
        description: "Make a short video (1 to 15 seconds, 720p) from a description and show it to the person in the \
                      chat; a copy is kept in your folder under made/. Describe the scene, the motion and the camera. \
                      Making it takes a minute or more. It is paid for with the person's xAI key, so make one only \
                      when asked, at most one in a turn.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "prompt": { "type": "string", "description": "What happens in the video, in detail." },
                "seconds": { "type": "integer", "minimum": 1, "maximum": 15, "description": "How long; 6 by default." },
                "shape": { "type": "string", "enum": ["landscape", "portrait", "square"], "description": "Landscape by default." }
            },
            "required": ["prompt"]
        }),
    }
}

fn body(prompt: &str, seconds: u64, shape: &str) -> Value {
    let ratio = match shape {
        "portrait" => "9:16",
        "square" => "1:1",
        _ => "16:9",
    };
    json!({ "model": MODEL, "prompt": prompt, "duration": seconds, "aspect_ratio": ratio, "resolution": "720p" })
}

pub async fn call(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let prompt = args.get("prompt").and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty()).context("prompt is needed")?;
    if prompt.chars().count() > 4000 {
        bail!("The description is longer than 4000 characters.");
    }
    let (min, max, default) = SECONDS;
    let seconds = args.get("seconds").and_then(Value::as_u64).unwrap_or(default).clamp(min, max);
    let shape = args.get("shape").and_then(Value::as_str).unwrap_or("landscape");
    let chat = app.hub.chat(&caller.chat).await?.context("this chat is gone")?;
    let key = paid_media::owner_key(app, &chat, PROVIDERS).await?.context("No xAI key is saved, so no video can be made; the person adds one under Settings.")?;
    paid_media::count(app, caller, NAME, PER_TURN).await?;
    let started = Instant::now();
    let (status, v) = ask(app, &key, reqwest::Method::POST, &format!("{}/videos/generations", key.base), Some(body(prompt, seconds, shape))).await?;
    if !status.is_success() {
        bail!("xAI refused the video: {}", key.hide(&paid_media::provider_error(&v, status)));
    }
    // The id goes into the address it is asked about by, so only the characters an id is made of.
    let id = v
        .get("request_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        .context("xAI started no video")?
        .to_owned();
    let url = wait(app, &key, &id, started).await?;
    let data = fetch(app, &url, started).await?;
    if !is_mp4(&data) {
        bail!("What xAI sent is not a video.");
    }
    let (shown, path) = made_files::hand_over(app, caller, &format!("video-{}.mp4", made_files::stamp()), "video/mp4", data).await?;
    Ok(made_files::handed(&format!("the {seconds}-second video with xai"), shown, &path))
}

/// Asks about the job until it is done, and gives the address of the finished video.
async fn wait(app: &App, key: &Key, id: &str, started: Instant) -> anyhow::Result<String> {
    let mut pause = Duration::from_secs(1);
    loop {
        if started.elapsed() + pause > WAIT {
            bail!("The video was not ready after {} minutes; xAI may still be making it, but it cannot be fetched now.", WAIT.as_secs() / 60);
        }
        tokio::time::sleep(pause).await;
        pause = (pause * 2).min(POLL_MAX);
        let (status, v) = ask(app, key, reqwest::Method::GET, &format!("{}/videos/{id}", key.base), None).await?;
        if !status.is_success() {
            bail!("xAI could not say how the video is going: {}", key.hide(&paid_media::provider_error(&v, status)));
        }
        match v.get("status").and_then(Value::as_str) {
            Some("pending") => continue,
            Some("done") => {}
            _ => bail!("xAI could not make the video: {}", key.hide(&paid_media::provider_error(&v, status))),
        }
        // The provider's own filter held the video back.
        if v.pointer("/video/respect_moderation") == Some(&Value::Bool(false)) {
            bail!("xAI's filter held the video back; describe it differently.");
        }
        return v
            .pointer("/video/url")
            .and_then(Value::as_str)
            // A provider at a plain http address (one on the person's own network) may hand out one too.
            .filter(|u| u.starts_with("https://") || (key.base.starts_with("http://") && u.starts_with("http://")))
            .map(str::to_owned)
            .context("xAI said the video is done but gave no address for it");
    }
}

async fn ask(app: &App, key: &Key, method: reqwest::Method, url: &str, body: Option<Value>) -> anyhow::Result<(reqwest::StatusCode, Value)> {
    let mut r = key.request(&app.http, method, url).timeout(Duration::from_secs(60));
    if let Some(b) = body {
        r = r.json(&b);
    }
    let response = r.send().await.map_err(|e| anyhow::anyhow!("xAI could not be reached: {}", key.hide(&e.without_url().to_string())))?;
    let status = response.status();
    Ok((status, response.json().await.unwrap_or(Value::Null)))
}

/// The finished video, from the provider's temporary address and without the key, counted as it arrives.
async fn fetch(app: &App, url: &str, started: Instant) -> anyhow::Result<axum::body::Bytes> {
    let left = WAIT.saturating_sub(started.elapsed()).max(Duration::from_secs(30));
    let mut r = app.http.get(url).timeout(left).send().await.map_err(|e| anyhow::anyhow!("the video could not be fetched: {}", e.without_url()))?;
    if !r.status().is_success() {
        bail!("the video could not be fetched: HTTP {}", r.status());
    }
    if r.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
        bail!("The video is too large.");
    }
    let mut data = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|e| anyhow::anyhow!("the video could not be fetched: {}", e.without_url()))? {
        if data.len() + chunk.len() > MAX_BYTES {
            bail!("The video is too large.");
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data.into())
}

/// An MP4 file: its first box is `ftyp`.
fn is_mp4(data: &[u8]) -> bool {
    data.len() > 12 && data.get(4..8) == Some(b"ftyp")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shape_and_length_are_asked_in_xais_terms() {
        let b = body("waves", 8, "portrait");
        assert_eq!((b["aspect_ratio"].as_str(), b["duration"].as_u64(), b["model"].as_str()), (Some("9:16"), Some(8), Some(MODEL)));
        assert_eq!(body("waves", 6, "anything")["aspect_ratio"], "16:9");
    }

    #[test]
    fn an_mp4_is_known_by_its_first_box() {
        assert!(is_mp4(b"\0\0\0\x18ftypisom\0\0\0\0"));
        assert!(!is_mp4(b"<html><body>no</body>"));
    }
}
