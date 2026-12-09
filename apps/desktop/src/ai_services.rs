//! Settings › AI services: the models the person's work calls besides the bots' own. Search by meaning over notes
//! (embeddings), speech to text for dictation and voice notes, and text to speech for reading replies aloud. Each goes
//! through a provider whose key is saved under Providers, so the key is given once; each is the person's own, and is
//! off until they choose it, because what it reads goes to that provider.

use crate::panels::Loaded;
use crate::settings::{card, empty, inline_field, item};
use crate::text::t;
use crate::{Host, ui};
use protocol::EditVoiceSettings;
use rune::tok::type_;
use rune::{El, TextEdit, Tx, row, spacer, text};
use rune_kit::{Select, SelectAppearance};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// What a card sets.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Kind {
    Embeddings,
    Transcription,
    Speech,
}

impl Kind {
    fn key(self) -> &'static str {
        match self {
            Kind::Embeddings => "services-embeddings",
            Kind::Transcription => "services-transcription",
            Kind::Speech => "services-speech",
        }
    }

    fn provider_key(self) -> &'static str {
        match self {
            Kind::Embeddings => "services-embeddings-provider",
            Kind::Transcription => "services-transcription-provider",
            Kind::Speech => "services-speech-provider",
        }
    }

    /// The model a provider is usually asked for this, and its voice, when there is one to suggest.
    fn usual(self, provider: &str) -> Option<(&'static str, &'static str)> {
        match (self, provider) {
            (Kind::Embeddings, "openai") => Some(("text-embedding-3-small", "")),
            (Kind::Transcription, "openai") => Some(("gpt-4o-mini-transcribe", "")),
            (Kind::Speech, "openai") => Some(("gpt-4o-mini-tts", "alloy")),
            _ => None,
        }
    }
}

/// One card's fields as they are being written.
#[derive(Default)]
pub struct Service {
    pub provider: String,
    pub model: TextEdit,
    pub voice: TextEdit,
}

impl Service {
    /// The fields of a saved `provider/model`.
    fn from_saved(model: &str, voice: &str) -> Service {
        let (provider, id) = model.split_once('/').unwrap_or(("", ""));
        Service { provider: provider.to_owned(), model: TextEdit::new(id), voice: TextEdit::new(voice) }
    }

    /// The `provider/model` to save; empty, which is off, unless both are given.
    fn written(&self) -> String {
        let model = self.model.text.trim();
        if self.provider.is_empty() || model.is_empty() { String::new() } else { format!("{}/{model}", self.provider) }
    }
}

#[derive(Default)]
pub struct Services {
    pub embeddings: Service,
    pub transcription: Service,
    pub speech: Service,
    /// What a save on its way should come back as: a server without the setting answers without it, and is told so
    /// rather than called saved.
    pub(crate) sent: Option<(Kind, String, String)>,
}

impl Services {
    pub(crate) fn of(&mut self, kind: Kind) -> &mut Service {
        match kind {
            Kind::Embeddings => &mut self.embeddings,
            Kind::Transcription => &mut self.transcription,
            Kind::Speech => &mut self.speech,
        }
    }

    fn get(&self, kind: Kind) -> &Service {
        match kind {
            Kind::Embeddings => &self.embeddings,
            Kind::Transcription => &self.transcription,
            Kind::Speech => &self.speech,
        }
    }
}

/// The providers that can serve these: those with a key, but Anthropic, whose API has no embeddings or audio.
fn providers(s: &Host) -> Vec<(String, String)> {
    s.settings.providers.iter().flatten().filter(|x| x.set && x.id != "anthropic").map(|x| (x.id.clone(), x.name.clone())).collect()
}

pub(crate) fn view(s: &Host, p: &Pal) -> Vec<El> {
    let mut out = vec![text(t!("services_intro")).font(type_::LABEL).color(p.muted).wrap().key("services-intro")];
    if s.settings.memory.is_some() {
        out.push(service_card(s, p, Kind::Embeddings, t!("services_embeddings"), t!("services_embeddings_hint")));
    }
    if s.voice.settings.is_some() {
        out.push(service_card(s, p, Kind::Transcription, t!("services_transcription"), t!("services_transcription_hint")));
        out.push(service_card(s, p, Kind::Speech, t!("services_speech"), t!("services_speech_hint")));
    }
    out
}

fn service_card(s: &Host, p: &Pal, kind: Kind, title: &str, hint: &str) -> El {
    let all = providers(s);
    let f = s.settings.services.get(kind);
    if all.is_empty() && f.provider.is_empty() {
        return card(p, kind.key(), Some(title), Some(hint.to_owned()), vec![empty(p, "none", t!("services_no_provider"))]);
    }
    let names: Vec<String> = all.iter().map(|(_, n)| n.clone()).collect();
    // A provider saved earlier that lost its key stays named, so the list never reads as nothing chosen.
    let now = all.iter().find(|(id, _)| *id == f.provider).map_or_else(|| f.provider.clone(), |(_, n)| n.clone());
    let pick = provider_list(s, p, kind, &names, (!now.is_empty()).then_some(now.as_str()));
    let mut rows = vec![item(p, "provider", None, t!("services_provider"), None, vec![pick])];
    let (model_get, voice_get): (Field, Field) = match kind {
        Kind::Embeddings => (|s| &mut s.settings.services.embeddings.model, |s| &mut s.settings.services.embeddings.voice),
        Kind::Transcription => (|s| &mut s.settings.services.transcription.model, |s| &mut s.settings.services.transcription.voice),
        Kind::Speech => (|s| &mut s.settings.services.speech.model, |s| &mut s.settings.services.speech.voice),
    };
    let save: fn(&mut Host) = match kind {
        Kind::Embeddings => |s| s.save_service(Kind::Embeddings),
        Kind::Transcription => |s| s.save_service(Kind::Transcription),
        Kind::Speech => |s| s.save_service(Kind::Speech),
    };
    let placeholder = match kind {
        Kind::Embeddings => t!("services_embeddings_model"),
        Kind::Transcription => t!("services_transcription_model"),
        Kind::Speech => t!("services_speech_model"),
    };
    rows.push(item(p, "model", None, t!("services_model"), None, vec![inline_field(p, &format!("{}-model", kind.key()), placeholder, &f.model, model_get, save)]));
    if kind == Kind::Speech {
        rows.push(item(
            p,
            "voice",
            None,
            t!("services_voice"),
            Some(t!("services_voice_hint").into()),
            vec![inline_field(p, "services-speech-voice", t!("services_voice_placeholder"), &f.voice, voice_get, save)],
        ));
    }
    let mut actions = row().key("actions").w_full().px(16.0).py(12.0).gap(8.0).center_y().child(spacer());
    actions = actions.child(button(p, &format!("{}-clear", kind.key()), t!("services_clear"), Variant::Ghost, None, true).on_press(move |s: &mut Host| s.clear_service(kind)));
    if kind == Kind::Speech {
        let reading = s.actions.speaking(SAMPLE);
        let words = if reading { t!("actions_stop_reading") } else { t!("services_try") };
        actions = actions.child(button(p, "services-speech-try", words, Variant::Neutral, None, true).on_press_tx(|s: &mut Host, tx: &mut Tx| {
            // Only a saved model is tried: the computer's own voice reading instead would pass for the service.
            if crate::read_aloud::through_server(s) || s.actions.speaking(SAMPLE) {
                s.read_aloud(SAMPLE, t!("services_speech_sample"), None);
            } else {
                s.said = Some(t!("services_try_unsaved").into());
            }
            tx.instant();
        }));
    }
    actions = actions.child(button(p, &format!("{}-save", kind.key()), t!("settings_save"), Variant::Submit, None, true).on_press(save));
    rows.push(actions);
    card(p, kind.key(), Some(title), Some(hint.to_owned()), rows)
}

/// Where a field's text is kept.
type Field = fn(&mut Host) -> &mut TextEdit;

/// What the speech card's Try reads aloud is known by.
const SAMPLE: &str = "services-speech-sample";

fn provider_list(s: &Host, p: &Pal, kind: Kind, names: &[String], now: Option<&str>) -> El {
    let key = kind.provider_key();
    let select = Select::new(key, names)
        .label(t!("services_provider"))
        .current(now)
        .placeholder(t!("services_pick_provider"))
        .appearance(SelectAppearance::Field)
        .width(240.0)
        .menu_width(260.0)
        .open(s.settings.select_open == Some(key))
        .on_toggle(move |s: &mut Host| s.settings.select_open = if s.settings.select_open == Some(key) { None } else { Some(key) })
        .on_close(|s: &mut Host| s.settings.select_open = None)
        .on_choose(move |s: &mut Host, chosen: &str, _: &mut Tx| {
            s.settings.select_open = None;
            if let Some((id, _)) = providers(s).into_iter().find(|(_, n)| n == chosen) {
                s.pick_service_provider(kind, id);
            }
        });
    let mut trigger = rune::el();
    ui::mount(p, |k, layer| trigger = select.build(k, layer));
    trigger
}

impl Host {
    /// The fields once the person's settings are read: search by meaning from the memory settings, the rest from the
    /// voice settings.
    pub(crate) fn services_from_memory(&mut self, m: &protocol::MemorySettings) {
        self.settings.services.embeddings = Service::from_saved(&m.embeddings, "");
        self.services_kept(Kind::Embeddings, &m.embeddings, "");
    }

    pub(crate) fn services_from_voice(&mut self, v: &protocol::VoiceSettings) {
        self.settings.services.transcription = Service::from_saved(&v.transcription, "");
        self.settings.services.speech = Service::from_saved(&v.speech, &v.speech_voice);
        self.services_kept(Kind::Transcription, &v.transcription, "");
        self.services_kept(Kind::Speech, &v.speech, &v.speech_voice);
    }

    /// Says whether a save came back as sent.
    fn services_kept(&mut self, kind: Kind, model: &str, voice: &str) {
        let Some((sent_kind, sent_model, sent_voice)) = self.settings.services.sent.take() else { return };
        if sent_kind != kind {
            self.settings.services.sent = Some((sent_kind, sent_model, sent_voice));
            return;
        }
        let kept = sent_model == model && (kind != Kind::Speech || sent_voice == voice);
        self.said = Some(if kept { t!("services_saved") } else { t!("services_not_kept") }.into());
    }

    /// A provider picked: the model it is usually asked for is filled in when none is written yet.
    fn pick_service_provider(&mut self, kind: Kind, provider: String) {
        let usual = kind.usual(&provider);
        let f = self.settings.services.of(kind);
        f.provider = provider;
        if let Some((model, voice)) = usual {
            if f.model.text.trim().is_empty() {
                f.model = TextEdit::new(model);
            }
            if f.voice.text.trim().is_empty() && !voice.is_empty() {
                f.voice = TextEdit::new(voice);
            }
        }
    }

    fn save_service(&mut self, kind: Kind) {
        let f = self.settings.services.get(kind);
        let model = f.written();
        let voice = f.voice.text.trim().to_owned();
        if model.is_empty() && !f.model.text.trim().is_empty() {
            self.said = Some(t!("services_pick_provider_first").into());
            return;
        }
        let api = self.api.clone();
        self.settings.services.sent = Some((kind, model.clone(), voice.clone()));
        match kind {
            Kind::Embeddings => self.save_memory(Some(model), None),
            Kind::Transcription => {
                let change = EditVoiceSettings { transcription: Some(model), ..Default::default() };
                self.job(async move { Ok(Loaded::Voice(api.edit_voice_settings(&change).await?)) });
            }
            Kind::Speech => {
                let change = EditVoiceSettings { speech: Some(model), speech_voice: Some(voice), ..Default::default() };
                self.job(async move { Ok(Loaded::Voice(api.edit_voice_settings(&change).await?)) });
            }
        }
    }

    fn clear_service(&mut self, kind: Kind) {
        *self.settings.services.of(kind) = Service::default();
        self.save_service(kind);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_model_is_split_into_its_provider_and_model_and_written_back_whole() {
        let f = Service::from_saved("custom/bge-m3", "");
        assert_eq!((f.provider.as_str(), f.model.text.as_str()), ("custom", "bge-m3"));
        assert_eq!(f.written(), "custom/bge-m3");
        // A model id may hold slashes of its own.
        assert_eq!(Service::from_saved("openrouter/openai/gpt-4o-mini-tts", "").written(), "openrouter/openai/gpt-4o-mini-tts");
        assert_eq!(Service::from_saved("", "").written(), "");
        let half = Service { provider: "openai".into(), model: TextEdit::new("  "), voice: TextEdit::new("") };
        assert_eq!(half.written(), "", "a provider without a model is off");
    }
}
