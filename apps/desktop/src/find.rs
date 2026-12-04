//! Find in the open chat (⌘F), with the find bar and the timeline's highlights of the session view's own Find
//! (opencode-rune's `opencode-feature-find`, MIT; see THIRD_PARTY_NOTICES.md). This file only tells it where the
//! chat, its transcript and the folds are.

use crate::Host;
use opencode_feature_find::{Find, FindHost};
use opencode_kit::model::Transcript;
use session_view::TimelineHost;
use session_view::disclosure::Disclosures;

impl opencode_kernel::AppEnv for Host {
    fn clock(&self) -> f64 {
        self.clock
    }
    fn now_ms(&self) -> i64 {
        self.now_ms
    }
    fn waker(&self) -> Option<rune::Waker> {
        self.waker.clone()
    }
    fn active_session_id(&self) -> Option<&str> {
        self.chat.as_deref()
    }
}

impl FindHost for Host {
    fn find(&self) -> &Find {
        &self.find
    }
    fn find_mut(&mut self) -> &mut Find {
        &mut self.find
    }
    fn transcript(&self, session: &str) -> Option<&Transcript> {
        TimelineHost::transcript(self, session)
    }
    fn transcript_version(&self, _session: &str) -> u64 {
        self.version
    }
    fn expanded(&self) -> &Disclosures {
        TimelineHost::expanded(self)
    }
    fn expanded_mut(&mut self) -> &mut Disclosures {
        TimelineHost::expanded_mut(self)
    }
    fn composer_focused_mut(&mut self) -> &mut bool {
        &mut self.edit.focused
    }
    fn settings_open(&self) -> bool {
        self.screen != crate::panels::Screen::Chat
    }
}
