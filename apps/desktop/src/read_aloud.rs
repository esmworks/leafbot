//! Reading a reply aloud in the voice of the person's text-to-speech model: the server makes the audio with their key
//! and this computer plays it. Without such a model, or where nothing plays audio files, the device's own voice reads
//! it. The audio is written to the computer's temp folder only while it plays.

use crate::panels::Loaded;
use crate::text::t;
use crate::{Host, Incoming};
use std::path::PathBuf;

/// Whether replies are read by the person's model: one is chosen and this computer can play what it makes.
pub(crate) fn through_server(s: &Host) -> bool {
    cfg!(target_os = "macos") && s.voice.settings.as_ref().is_some_and(|v| !v.speech.is_empty()) && std::path::Path::new("/usr/bin/afplay").exists()
}

/// A file of its own for each reading, so one being removed never takes another's place.
fn audio_file() -> PathBuf {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    std::env::temp_dir().join(format!("openrustbot-speech-{}-{nanos}.mp3", std::process::id()))
}

impl Host {
    /// Reads `words` aloud for reply `id`, or stops when that reply is the one being read. `voice` is the bot's
    /// device voice, used when the person has no model of their own.
    pub(crate) fn read_aloud(&mut self, id: &str, words: &str, voice: Option<&str>) {
        if !through_server(self) {
            if let Err(e) = self.actions.toggle_speech(id, words, voice, self.prefs.speech) {
                self.say(e, None);
            }
            return;
        }
        let again = self.actions.speaking(id);
        self.actions.stop_speech();
        if again {
            return;
        }
        self.actions.fetching = Some(id.to_owned());
        self.actions.version += 1;
        let (api, id, said) = (self.api.clone(), id.to_owned(), crate::actions::spoken(words));
        self.spawn(async move {
            let made = async {
                let audio = api.speak(&said).await?;
                let file = audio_file();
                tokio::fs::write(&file, audio).await?;
                anyhow::Ok(file)
            };
            Some(Incoming::Panel(Loaded::Spoken(id, made.await.map_err(|e| format!("{e:#}")))))
        });
    }

    /// The audio for reply `id` is made, or why not. A reading stopped meanwhile is not started.
    pub(crate) fn spoken(&mut self, id: String, made: Result<PathBuf, String>) {
        if self.actions.fetching.as_deref() != Some(id.as_str()) {
            if let Ok(file) = made {
                let _ = std::fs::remove_file(file);
            }
            return;
        }
        self.actions.fetching = None;
        self.actions.version += 1;
        let played = made.and_then(|file| self.actions.play(&id, file, self.prefs.speech).map_err(|e| e.to_string()));
        if let Err(e) = played {
            self.say(t!("actions_speech_failed", error = e), None);
        }
    }
}
