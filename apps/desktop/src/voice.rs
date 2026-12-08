//! The person's voice in the composer: dictation (a recording turned into words by the server, written into the
//! draft) and voice notes (the recording itself, attached to the message, which the server also reads as words when
//! the person chose a speech-to-text model). Recording is Rune's `Recorder`, which only a Mac window has a microphone
//! for; elsewhere the buttons are not drawn.
//!
//! The recording goes to a file under the computer's temp folder and is removed as soon as it is read, so nothing of
//! the person's voice stays on the disk.

use crate::panels::Loaded;
use crate::settings::{card, inline_field, item};
use crate::text::t;
use crate::{Host, Incoming};
use opencode_kit::model::Attachment;
use rune::{El, MicPermission, Recorder, RecorderState, TextEdit, Tx, icon, row, text};
use rune_theme_opencode::icons as ic;
use session_view::dock::{Variant, button};
use session_view::focus::FocusExt;
use session_view::palette::Pal;
use std::path::PathBuf;

/// A recording shorter than this is an accidental press, and is dropped.
const SHORTEST: f64 = 0.6;

/// A Lucide icon, drawn with Lucide's stroke like the ones in `shell`.
macro_rules! lucide_icon {
    ($name:ident, $id:literal, $body:literal) => {
        static $name: rune::Icon = rune::Icon {
            name: $id,
            view: 24.0,
            body: concat!(
                r#"<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">"#,
                $body,
                "</g>"
            ),
        };
    };
}

lucide_icon!(MIC, "lb-mic", r#"<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>"#);
lucide_icon!(
    AUDIO_LINES,
    "lb-audio-lines",
    r#"<path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/>"#
);

/// What a recording is for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Purpose {
    /// Words for the draft.
    Dictation,
    /// The sound itself, attached to the message.
    Note,
}

#[derive(Default)]
pub(crate) struct Voice {
    /// The recording in progress and what it is for.
    on: Option<(Recorder, Purpose, PathBuf)>,
    /// A recording is being turned into words.
    transcribing: bool,
    /// The person's settings, once loaded; dictation needs a chosen model.
    pub(crate) settings: Option<protocol::VoiceSettings>,
    /// The model as it is being written in Settings.
    pub(crate) model: TextEdit,
}

/// Whether this computer can record: Rune has a microphone backend for a Mac window only.
pub(crate) fn supported() -> bool {
    cfg!(target_os = "macos") && !rune::is_headless()
}

impl Voice {
    pub(crate) fn dictating(&self) -> bool {
        self.on.as_ref().is_some_and(|(_, p, _)| *p == Purpose::Dictation)
    }

    fn can_dictate(&self) -> bool {
        self.settings.as_ref().is_some_and(|s| !s.transcription.is_empty())
    }
}

/// `m:ss`, how a recording's length is shown.
pub(crate) fn clock(seconds: f64) -> String {
    let s = seconds.max(0.0) as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

/// `YYYYMMDD-HHMMSS` of a time in Unix seconds, in UTC (no time zone database is linked here).
pub(crate) fn stamp(unix: i64) -> String {
    let (days, secs) = (unix.div_euclid(86_400), unix.rem_euclid(86_400));
    // Civil date from days since 1970-01-01.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}{month:02}{day:02}-{:02}{:02}{:02}", secs / 3600, secs % 3600 / 60, secs % 60)
}

/// The two buttons after the attach button, or none where nothing can record.
pub(crate) fn buttons(s: &Host, p: &Pal) -> Vec<El> {
    if !supported() {
        return vec![];
    }
    let mut out = vec![];
    if s.voice.can_dictate() {
        out.push(button_for(s, p, Purpose::Dictation));
    }
    out.push(button_for(s, p, Purpose::Note));
    out
}

fn button_for(s: &Host, p: &Pal, purpose: Purpose) -> El {
    let (key, label, glyph) = match purpose {
        Purpose::Dictation => ("dictate", t!("voice_dictate"), &MIC),
        Purpose::Note => ("voice-note", t!("voice_note"), &AUDIO_LINES),
    };
    let live = s.voice.on.as_ref().filter(|(_, on, _)| *on == purpose).map(|(r, _, _)| r.elapsed());
    let waiting = s.voice.transcribing && purpose == Purpose::Dictation;
    let base = row().key(key).role("button").label(label.to_owned()).help(label.to_owned()).h(32.0).mr(2.0).radius(16.0).center_y().focus_inset(p);
    match live {
        Some(seconds) => base
            .px(10.0)
            .gap(6.0)
            .fill(p.layer3)
            .child(icon(&ic::STOP, 16.0).color(p.icon))
            .child(text(clock(seconds)).color(p.icon))
            .on_press_tx(move |s: &mut Host, tx: &mut Tx| s.voice_press(purpose, tx)),
        None => base
            .w(32.0)
            .center()
            .hover(p.hover)
            .press(p.pressed)
            .child(icon(glyph, 16.0).color(if waiting { p.icon_faint } else { p.icon_muted }))
            .on_press_tx(move |s: &mut Host, tx: &mut Tx| s.voice_press(purpose, tx)),
    }
}

impl Host {
    /// A press on a record button: starts a recording, or ends the one it started.
    pub(crate) fn voice_press(&mut self, purpose: Purpose, tx: &mut Tx) {
        match &self.voice.on {
            Some((_, on, _)) if *on == purpose => self.voice_finish(),
            // The other kind is recording, or the words of the last one are not back yet.
            Some(_) => {}
            None if self.voice.transcribing && purpose == Purpose::Dictation => {}
            None => self.voice_start(purpose),
        }
        tx.instant();
    }

    fn voice_start(&mut self, purpose: Purpose) {
        if matches!(Recorder::permission(), MicPermission::Denied | MicPermission::Restricted) {
            return self.voice_say(t!("voice_mic_denied").into());
        }
        let dir = std::env::temp_dir().join(format!("leaf-bot-voice-{}", std::process::id()));
        if let Err(e) = std::fs::create_dir_all(&dir) {
            return self.voice_say(t!("voice_failed", why = e));
        }
        let path = dir.join(format!("recording-{}.m4a", crate::now_ms()));
        let recorder = Recorder::to_file(path.clone());
        if let Some(waker) = self.waker.clone() {
            // A permission answer or an unplugged microphone is heard by `poll`.
            recorder.set_waker(waker);
        }
        recorder.start();
        self.voice.on = Some((recorder, purpose, path));
    }

    /// Ends the recording and uses what it caught.
    pub(crate) fn voice_finish(&mut self) {
        let Some((recorder, purpose, path)) = self.voice.on.take() else { return };
        let recording = recorder.stop();
        // The file the recorder wrote, which is the one to remove whatever happens next.
        let file = recording.as_ref().map(|r| r.path.clone()).unwrap_or(path);
        let long_enough = recording.as_ref().is_ok_and(|r| r.duration >= SHORTEST);
        if !long_enough {
            let _ = std::fs::remove_file(&file);
            if let Err(why) = recording {
                self.voice_say(t!("voice_failed", why = why));
            }
            return;
        }
        match purpose {
            Purpose::Note => self.voice_note(&file),
            Purpose::Dictation => self.voice_dictate(file),
        }
        self.rebuild();
    }

    /// Attaches the recording as a file that goes with the message, as one picked from the disk does.
    fn voice_note(&mut self, file: &std::path::Path) {
        let bytes = std::fs::read(file);
        let _ = std::fs::remove_file(file);
        match bytes {
            Ok(bytes) if bytes.len() as u64 <= crate::MAX_FILE => {
                let name = format!("voice-{}.m4a", stamp(self.now_ms / 1000));
                session_view::composer::attachments::push_unique(&mut self.files, Attachment { mime: "audio/mp4".into(), name, bytes: bytes.into(), media: None });
            }
            Ok(_) => self.voice_say(t!("voice_too_big", mb = crate::MAX_FILE >> 20)),
            Err(e) => self.voice_say(t!("voice_failed", why = e)),
        }
    }

    /// Sends the recording to the server for its words, which are added to the draft when they arrive.
    fn voice_dictate(&mut self, file: PathBuf) {
        let api = self.api.clone();
        self.voice.transcribing = true;
        let lang = crate::text::current().id().split(['-', '_']).next().map(str::to_owned);
        self.spawn(async move {
            let heard = async {
                let bytes = tokio::fs::read(&file).await?;
                api.transcribe(bytes, "audio/mp4", lang.as_deref()).await
            }
            .await;
            let _ = tokio::fs::remove_file(&file).await;
            Some(Incoming::Panel(match heard {
                Ok(words) => Loaded::Dictated(Ok(words)),
                Err(e) => Loaded::Dictated(Err(format!("{e:#}"))),
            }))
        });
    }

    /// The words of a dictation, after what is already in the draft.
    pub(crate) fn voice_heard(&mut self, heard: Result<String, String>) {
        self.voice.transcribing = false;
        match heard {
            Ok(words) if words.is_empty() => self.voice_say(t!("voice_nothing_heard").into()),
            Ok(words) => {
                let draft = self.edit.text.trim_end().to_owned();
                let joined = if draft.is_empty() { words } else { format!("{draft} {words}") };
                self.edit = TextEdit::new(joined);
                self.edit.focused = true;
                self.rebuild();
            }
            Err(why) => self.voice_say(t!("voice_failed", why = why)),
        }
    }

    fn voice_say(&mut self, note: String) {
        self.notes.push(note);
        self.rebuild();
    }

    /// Keeps the recording's clock moving and notices a recording that could not start or was cut off. True when
    /// the view should be drawn again.
    pub(crate) fn voice_poll(&mut self, now: f64, tx: &mut Tx) -> bool {
        let Some((recorder, _, _)) = &self.voice.on else { return false };
        match recorder.state() {
            RecorderState::Failed(why) => {
                let denied = matches!(Recorder::permission(), MicPermission::Denied | MicPermission::Restricted);
                if let Some((_, _, path)) = self.voice.on.take() {
                    let _ = std::fs::remove_file(path);
                }
                self.voice_say(if denied { t!("voice_mic_denied").into() } else { t!("voice_failed", why = why) });
                true
            }
            // The input went away: what was caught is kept and used as if the person had stopped.
            RecorderState::Interrupted(_) => {
                self.voice_finish();
                true
            }
            _ => {
                tx.wake_at(now + 0.25);
                true
            }
        }
    }

    pub(crate) fn load_voice_settings(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Voice(api.voice_settings().await?)) });
    }

    pub(crate) fn save_voice_model(&mut self) {
        let model = self.voice.model.text.trim().to_owned();
        self.voice.model = TextEdit::new(&model);
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Voice(api.edit_voice_settings(&protocol::EditVoiceSettings { transcription: Some(model) }).await?)) });
    }

    pub(crate) fn voice_loaded(&mut self, settings: protocol::VoiceSettings) {
        self.voice.model = TextEdit::new(&settings.transcription);
        self.voice.settings = Some(settings);
    }
}

/// The settings card for the speech-to-text model, under the Memory page's cards.
pub(crate) fn cards(s: &Host, p: &Pal) -> Vec<El> {
    if s.voice.settings.is_none() {
        return vec![];
    }
    let row = item(
        p,
        "voice-model-row",
        None,
        t!("settings_voice_model"),
        Some(t!("settings_voice_model_hint").into()),
        vec![
            inline_field(p, "voice-model", t!("settings_voice_model_placeholder"), &s.voice.model, |s| &mut s.voice.model, |s| s.save_voice_model()),
            button(p, "voice-model-save", t!("settings_save"), Variant::Neutral, None, true).on_press(|s: &mut Host| s.save_voice_model()),
        ],
    );
    vec![card(p, "voice-card", Some(t!("settings_voice_title")), None, vec![row])]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recording_is_named_by_the_time_it_was_made() {
        assert_eq!(stamp(0), "19700101-000000");
        // 2026-12-08 13:45:09 UTC.
        assert_eq!(stamp(1_796_737_509), "20261208-134509");
        // A leap day.
        assert_eq!(stamp(1_709_164_800), "20240229-000000");
    }

    #[test]
    fn the_clock_shows_minutes_and_seconds() {
        assert_eq!((clock(0.4).as_str(), clock(7.9).as_str(), clock(75.0).as_str()), ("0:00", "0:07", "1:15"));
    }
}
