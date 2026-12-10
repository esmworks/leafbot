//! Text to speech through the person's own provider, so an app reads a reply aloud in that voice rather than the
//! device's. Most providers take the OpenAI-shaped `POST /audio/speech`; Google's Cloud Text-to-Speech, reached as an
//! own endpoint at its address, takes its own `text:synthesize`.
//!
//! The words go to the provider the person chose in the voice settings, with their key, so nothing is sent until they
//! chose one. It is the person's own call: not counted in a bot's usage, and neither the words nor the audio logged.

use crate::App;
use crate::api::{Body, Failure, bad, body};
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use i18n::{Key, Text};
use protocol::{ErrorCode, Person, Speak};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

/// How long a provider has to answer.
const TIMEOUT: Duration = Duration::from_secs(60);
/// The most characters sent at once: OpenAI takes 4096.
const MAX_CHARS: usize = 4000;
/// The most bytes sent at once: Google takes 5000.
const MAX_BYTES: usize = 4800;
/// The voice an OpenAI-shaped provider is asked for when the person named none; the API requires one.
const OPENAI_VOICE: &str = "alloy";

/// The start of `text` a provider takes at once, cut between words where it can be.
fn within_limits(text: &str) -> &str {
    let mut end = 0;
    for (count, (at, c)) in text.char_indices().enumerate() {
        if count >= MAX_CHARS || at + c.len_utf8() > MAX_BYTES {
            let cut = &text[..end];
            return cut.rfind(char::is_whitespace).filter(|w| *w > end / 2).map_or(cut, |w| &cut[..w]);
        }
        end = at + c.len_utf8();
    }
    text
}

/// Whether an own endpoint is Google's Cloud Text-to-Speech, which has a shape of its own.
fn is_google(base: &str) -> bool {
    base.contains("texttospeech.googleapis.com")
}

/// The language Google is asked to speak in: the one a voice's name starts with (`tr-TR-Chirp3-HD-Kore`), else the
/// person's, as Google writes it. A Gemini voice (`Kore`) is a bare name and speaks the language asked.
fn google_language(voice: &str, person: Option<&str>) -> String {
    let mut parts = voice.split('-');
    if let (Some(a), Some(b)) = (parts.next(), parts.next())
        && (2..=3).contains(&a.len())
        && a.chars().all(|c| c.is_ascii_lowercase())
        && b.len() == 2
        && b.chars().all(|c| c.is_ascii_uppercase())
    {
        return format!("{a}-{b}");
    }
    match person.unwrap_or("en") {
        "en" => "en-US".into(),
        "pt" => "pt-BR".into(),
        "zh" => "cmn-CN".into(),
        "ar" => "ar-XA".into(),
        "hi" => "hi-IN".into(),
        "uk" => "uk-UA".into(),
        "vi" => "vi-VN".into(),
        "ja" => "ja-JP".into(),
        "ko" => "ko-KR".into(),
        other => format!("{other}-{}", other.to_ascii_uppercase()),
    }
}

/// The body Google takes: a Chirp voice names its model in its name, a Gemini voice is given the model beside it.
fn google_body(text: &str, model: &str, voice: &str, language: &str) -> Value {
    let mut v = serde_json::Map::new();
    v.insert("languageCode".into(), json!(language));
    if !voice.is_empty() {
        v.insert("name".into(), json!(voice));
    }
    if model.starts_with("gemini") {
        v.insert("modelName".into(), json!(model));
    }
    json!({ "input": { "text": text }, "voice": v, "audioConfig": { "audioEncoding": "MP3" } })
}

/// The audio of `text` (MP3) said by the person's chosen model and voice; an error says why not.
pub async fn speak(app: &App, person: &str, text: &str) -> anyhow::Result<Vec<u8>> {
    let settings = crate::voice_settings::read(app, person).await?;
    let (provider_id, model) = crate::voice_settings::speech_model(&settings.speech).ok_or_else(|| anyhow::anyhow!("no text-to-speech model is chosen"))?;
    let (sealed, base_url) = app.hub.provider_key(person, provider_id).await?.ok_or_else(|| anyhow::anyhow!("no key for {provider_id}"))?;
    let api_key = app.secrets.open(&sealed, &crate::secrets::provider_bound(person, provider_id)).ok_or_else(|| anyhow::anyhow!("the key for {provider_id} cannot be read"))?;
    let given = engine::codezal::Provider { id: provider_id.into(), api_key: api_key.clone(), base_url };
    let (_, base, headers) = engine::codezal::endpoint(&given);
    let text = within_limits(text);
    let voice = settings.speech_voice.trim();
    let google = is_google(&base);
    let request = if google {
        let language = google_language(voice, app.known_locale_of(person).map(|l| l.tag()));
        // Google takes its key in a header of its own, not as a bearer token.
        app.http.post(format!("{base}/text:synthesize")).header("x-goog-api-key", api_key).json(&google_body(text, model, voice, &language))
    } else {
        let voice = if voice.is_empty() { OPENAI_VOICE } else { voice };
        let mut r = app.http.post(format!("{base}/audio/speech")).json(&json!({ "model": model, "input": text, "voice": voice, "response_format": "mp3" }));
        for (k, v) in &headers {
            r = r.header(k, v);
        }
        r
    };
    let response = request.timeout(TIMEOUT).send().await.map_err(|e| anyhow::anyhow!("cannot reach {provider_id}: {}", e.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        let v: Value = response.json().await.unwrap_or(Value::Null);
        let why = v.pointer("/error/message").and_then(Value::as_str).unwrap_or("no reason given");
        anyhow::bail!("{provider_id} answered {status}: {why}");
    }
    if google {
        let v: Value = response.json().await?;
        let audio = v.get("audioContent").and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("the answer has no audio"))?;
        return Ok(base64::engine::general_purpose::STANDARD.decode(audio)?);
    }
    let audio = response.bytes().await.map_err(|e| anyhow::anyhow!("reading the audio: {}", e.without_url()))?;
    if audio.is_empty() {
        anyhow::bail!("the answer has no audio");
    }
    Ok(audio.to_vec())
}

/// `POST /api/speech`: the audio of the words, as MP3.
pub async fn post(State(app): State<Arc<App>>, axum::Extension(me): axum::Extension<Person>, b: Body<Speak>) -> Result<Response, Failure> {
    let asked = body(b)?;
    if crate::voice_settings::read(&app, &me.id).await?.speech.is_empty() {
        return Err(bad(Key::SpeechOff));
    }
    let words = asked.text.trim();
    if words.is_empty() {
        return Err(bad(Key::SpeechEmpty));
    }
    match speak(&app, &me.id, words).await {
        Ok(audio) => Ok(([(header::CONTENT_TYPE, "audio/mpeg"), (header::CACHE_CONTROL, "no-store")], audio).into_response()),
        Err(e) => {
            tracing::warn!("cannot read words aloud: {e:#}");
            Err(Failure(StatusCode::BAD_GATEWAY, ErrorCode::Internal, Text::with(Key::SpeechFailed, [("why", format!("{e:#}"))])))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_words_are_cut_between_words_within_what_a_provider_takes() {
        assert_eq!(within_limits("kısa bir yanıt"), "kısa bir yanıt");
        let long = "kelime ".repeat(1000);
        let cut = within_limits(&long);
        assert!(cut.chars().count() <= MAX_CHARS && cut.len() <= MAX_BYTES);
        assert!(cut.ends_with("kelime"), "cut mid-word: {:?}", &cut[cut.len() - 10..]);
        // Two-byte letters reach the byte limit before the character limit.
        let turkish = "ğ".repeat(3000);
        assert!(within_limits(&turkish).len() <= MAX_BYTES);
    }

    #[test]
    fn google_speaks_the_language_its_voice_is_named_for_else_the_persons() {
        assert_eq!(google_language("tr-TR-Chirp3-HD-Kore", Some("en")), "tr-TR");
        assert_eq!(google_language("cmn-CN-Chirp3-HD-Kore", None), "cmn-CN");
        assert_eq!(google_language("Kore", Some("tr")), "tr-TR");
        assert_eq!(google_language("", Some("en")), "en-US");
        assert_eq!(google_language("", None), "en-US");
    }

    #[test]
    fn a_gemini_voice_is_given_its_model_and_a_chirp_voice_is_not() {
        let gemini = google_body("merhaba", "gemini-2.5-flash-tts", "Kore", "tr-TR");
        assert_eq!(gemini["voice"], json!({ "languageCode": "tr-TR", "name": "Kore", "modelName": "gemini-2.5-flash-tts" }));
        let chirp = google_body("merhaba", "chirp3-hd", "tr-TR-Chirp3-HD-Kore", "tr-TR");
        assert_eq!(chirp["voice"], json!({ "languageCode": "tr-TR", "name": "tr-TR-Chirp3-HD-Kore" }));
        assert_eq!(chirp["audioConfig"]["audioEncoding"], "MP3");
    }
}
