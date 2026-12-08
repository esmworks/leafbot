//! How a person's voice is turned into words, for that person alone: the speech-to-text model. Kept on the person,
//! not on the server or a bot, because the audio goes to a provider only when the person chose one, with their key.

use crate::App;
use crate::api::{Body, Failure, bad, body};
use axum::Json;
use axum::extract::State;
use i18n::Key;
use protocol::{EditVoiceSettings, Person, VoiceSettings};
use std::sync::Arc;

/// The person's settings.
pub async fn read(app: &App, person: &str) -> anyhow::Result<VoiceSettings> {
    let model: Option<String> = sqlx::query_scalar("SELECT transcription FROM people WHERE id = ?").bind(person).fetch_optional(&app.hub.read).await?;
    Ok(VoiceSettings { transcription: model.unwrap_or_default() })
}

/// The provider and the model id of a speech-to-text model, or why it is not one.
pub fn transcription_model(model: &str) -> Option<(&str, &str)> {
    let (provider, id) = engine::codezal::split_model(model)?;
    // Anthropic has no audio endpoint; every other provider here speaks the OpenAI shape.
    let probe = engine::codezal::Provider { id: provider.into(), api_key: String::new(), base_url: None };
    (engine::codezal::endpoint(&probe).0 != "anthropic").then_some((provider, id))
}

pub async fn get(State(app): State<Arc<App>>, axum::Extension(me): axum::Extension<Person>) -> Result<Json<VoiceSettings>, Failure> {
    Ok(Json(read(&app, &me.id).await?))
}

pub async fn edit(State(app): State<Arc<App>>, axum::Extension(me): axum::Extension<Person>, b: Body<EditVoiceSettings>) -> Result<Json<VoiceSettings>, Failure> {
    let edit = body(b)?;
    if let Some(m) = edit.transcription.as_deref().map(str::trim) {
        if !m.is_empty() && transcription_model(m).is_none() {
            return Err(bad(Key::VoiceTranscriptionModel));
        }
        sqlx::query("UPDATE people SET transcription = ? WHERE id = ?").bind(m).bind(&me.id).execute(&mut *app.hub.writer().await).await.map_err(anyhow::Error::from)?;
    }
    Ok(Json(read(&app, &me.id).await?))
}
