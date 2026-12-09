//! `image_create`: a picture made from a description by OpenAI or xAI, with the key the bot's owner saved, shown in the
//! chat as the bot's file in one step. Both take the same request at `/images/generations`; each is asked for sizes it
//! takes. Offered only while the owner has a key for one of them.

use crate::App;
use crate::mcp::{Caller, Tool};
use crate::paid_media;
use anyhow::{Context, bail};
use serde_json::{Value, json};
use std::time::Duration;

pub const NAME: &str = "image_create";

/// The providers, in the order tried, with the model used and how each is asked for a shape.
const PROVIDERS: &[&str] = &["openai", "xai"];
/// Pictures one turn may make.
const PER_TURN: u32 = 4;
const TIMEOUT: Duration = Duration::from_secs(180);
/// A picture larger than this is not what was asked for.
const MAX_BYTES: usize = 30 << 20;

pub async fn offered(app: &App, caller: &Caller) -> bool {
    paid_media::has_key(app, caller, PROVIDERS).await
}

pub fn tool() -> Tool {
    Tool {
        name: NAME,
        description: "Make a picture from a description and show it to the person in the chat; a copy is kept in your \
                      folder under made/. Write the description in detail: subject, style, colours, any text to appear. \
                      Each picture is paid for with the person's provider key, so make one when asked, at most four in \
                      a turn.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "prompt": { "type": "string", "description": "What the picture shows, in detail." },
                "shape": { "type": "string", "enum": ["square", "landscape", "portrait"], "description": "Square by default." }
            },
            "required": ["prompt"]
        }),
    }
}

/// The request body for `provider`.
fn body(provider: &str, prompt: &str, shape: &str) -> Value {
    match provider {
        "xai" => {
            let ratio = match shape {
                "landscape" => "3:2",
                "portrait" => "2:3",
                _ => "1:1",
            };
            json!({ "model": "grok-imagine-image-2.0", "prompt": prompt, "n": 1, "aspect_ratio": ratio, "response_format": "b64_json" })
        }
        _ => {
            let size = match shape {
                "landscape" => "1536x1024",
                "portrait" => "1024x1536",
                _ => "1024x1024",
            };
            json!({ "model": "gpt-image-2", "prompt": prompt, "n": 1, "size": size })
        }
    }
}

pub async fn call(app: &App, caller: &Caller, args: &Value) -> anyhow::Result<String> {
    let prompt = args.get("prompt").and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty()).context("prompt is needed")?;
    if prompt.chars().count() > 4000 {
        bail!("The description is longer than 4000 characters.");
    }
    let shape = args.get("shape").and_then(Value::as_str).unwrap_or("square");
    let chat = app.hub.chat(&caller.chat).await?.context("this chat is gone")?;
    let key = paid_media::owner_key(app, &chat, PROVIDERS).await?.context("No OpenAI or xAI key is saved, so no picture can be made; the person adds one under Settings.")?;
    paid_media::count(app, caller, NAME, PER_TURN).await?;
    let response = key
        .request(&app.http, reqwest::Method::POST, &format!("{}/images/generations", key.base))
        .timeout(TIMEOUT)
        .json(&body(key.provider, prompt, shape))
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("{} could not be reached: {}", key.provider, key.hide(&e.without_url().to_string())))?;
    let status = response.status();
    let v: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        bail!("{} refused the picture: {}", key.provider, key.hide(&paid_media::provider_error(&v, status)));
    }
    let first = v.pointer("/data/0").context("the provider sent no picture")?;
    let data = match (first.get("b64_json").and_then(Value::as_str), first.get("url").and_then(Value::as_str)) {
        (Some(b64), _) if !b64.is_empty() => {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.decode(b64).context("the provider's picture could not be read")?
        }
        (_, Some(url)) if url.starts_with("https://") => fetch(app, url).await?,
        _ => bail!("{} sent no picture.", key.provider),
    };
    if data.len() > MAX_BYTES {
        bail!("The picture {} sent is too large.", key.provider);
    }
    let (ext, mime) = picture_type(&data).context("What the provider sent is not a picture.")?;
    let (name, path) = paid_media::hand_over(app, caller, &format!("picture-{}.{ext}", paid_media::stamp()), mime, data).await?;
    Ok(format!("Made the picture with {} and showed it in the chat as {name}; a copy is at {path} in your folder.", key.provider))
}

/// A picture behind the provider's temporary address, fetched without the key.
async fn fetch(app: &App, url: &str) -> anyhow::Result<Vec<u8>> {
    let r = app.http.get(url).timeout(TIMEOUT).send().await.map_err(|e| anyhow::anyhow!("the picture could not be fetched: {}", e.without_url()))?;
    if !r.status().is_success() {
        bail!("the picture could not be fetched: HTTP {}", r.status());
    }
    if r.content_length().is_some_and(|n| n as usize > MAX_BYTES) {
        bail!("The picture is too large.");
    }
    Ok(r.bytes().await?.to_vec())
}

/// The extension and type of a picture, read from its first bytes.
fn picture_type(data: &[u8]) -> Option<(&'static str, &'static str)> {
    if data.starts_with(b"\x89PNG") {
        Some(("png", "image/png"))
    } else if data.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(("jpg", "image/jpeg"))
    } else if data.len() > 12 && data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Some(("webp", "image/webp"))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_provider_is_asked_for_the_shape_in_its_own_terms() {
        assert_eq!(body("openai", "a cat", "portrait")["size"], "1024x1536");
        assert_eq!(body("xai", "a cat", "landscape")["aspect_ratio"], "3:2");
        assert_eq!(body("xai", "a cat", "square")["response_format"], "b64_json");
    }

    #[test]
    fn a_picture_is_known_by_its_first_bytes() {
        assert_eq!(picture_type(b"\x89PNG\r\n").map(|t| t.0), Some("png"));
        assert_eq!(picture_type(&[0xff, 0xd8, 0xff, 0xe0]).map(|t| t.0), Some("jpg"));
        assert_eq!(picture_type(b"RIFF\0\0\0\0WEBPVP8 ").map(|t| t.0), Some("webp"));
        assert_eq!(picture_type(b"<html>"), None);
    }
}
