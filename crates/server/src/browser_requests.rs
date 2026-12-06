//! What a browser step waits for before the page is read. A fixed wait was too long for a step that loads nothing and
//! too short for a page that fetches its data after it is shown; waiting for the load event held a step for every
//! picture. A step instead waits while the requests it started that change what the page shows are open, and reads
//! the page once none has been for a moment.

use serde_json::Value;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long the page must have no open request of the step's before it is read.
pub const QUIET: Duration = Duration::from_millis(100);
/// The longest a step waits on its requests: some pages fetch for as long as they are open.
pub const BUSY: Duration = Duration::from_secs(1);
/// How long a click or typing is given at least: a page may answer it only after a short timer, as a search field
/// that fetches suggestions once typing pauses, with nothing sent before then.
pub const REACT: Duration = Duration::from_millis(400);

/// Requests whose answer changes what the page shows: the page's document, its scripts and the data they fetch, and
/// the document of a frame inside it. Pictures, fonts, styles and media go on loading without holding a step, and so
/// do live feeds (event streams, sockets), which never end. What a frame inside does after its document is shown is
/// left out: ad frames go on loading and asking for as long as the page is open.
fn page_work(kind: &str, top_frame: bool) -> bool {
    match kind {
        "Document" => true,
        "Script" | "XHR" | "Fetch" => top_frame,
        _ => false,
    }
}

/// The requests of one step, from the DevTools `Network` and `Page` events seen while it runs.
#[derive(Debug)]
pub struct StepRequests {
    /// The top frame, whose loading is the page moving to another address.
    top: String,
    /// Open requests by id; true for the top frame's own document.
    open: HashMap<String, bool>,
    /// When a request last started or ended.
    changed: Instant,
    /// The top frame started loading another document.
    moving: bool,
    /// That document is shown (its DOMContentLoaded, or its loading stopped).
    shown: bool,
}

/// What the step is waiting on, if anything.
#[derive(Debug, PartialEq, Eq)]
pub enum Wait {
    /// Nothing more: the page can be read.
    Done,
    /// Requests of the step are open, or it has been only a moment since the last one.
    Requests,
    /// The page is moving to another address and its new document is not shown yet.
    Moving,
}

impl StepRequests {
    pub fn new(top: String, now: Instant) -> StepRequests {
        StepRequests { top, open: HashMap::new(), changed: now, moving: false, shown: false }
    }

    pub fn note(&mut self, event: &Value, now: Instant) {
        let p = &event["params"];
        let top = |p: &Value| p["frameId"].as_str() == Some(self.top.as_str());
        match event["method"].as_str() {
            Some("Network.requestWillBeSent") if page_work(p["type"].as_str().unwrap_or(""), top(p)) => {
                let Some(id) = p["requestId"].as_str() else { return };
                let document = p["type"] == "Document" && top(p);
                self.open.insert(id.to_owned(), document);
                self.changed = now;
            }
            Some("Network.loadingFinished" | "Network.loadingFailed") => {
                if p["requestId"].as_str().is_some_and(|id| self.open.remove(id).is_some()) {
                    self.changed = now;
                }
            }
            Some("Page.frameStartedLoading") if top(p) => {
                self.moving = true;
                self.shown = false;
            }
            Some("Page.domContentEventFired" | "Page.loadEventFired") => self.shown = true,
            Some("Page.frameStoppedLoading") if top(p) => self.shown = true,
            _ => {}
        }
    }

    /// What there is still to wait for at `now`, the step's settling having begun at `start` and to last at least
    /// `floor` while the page stays where it was: a page the step sent elsewhere has no timer of the old one to wait
    /// for.
    pub fn wait(&self, start: Instant, floor: Duration, now: Instant) -> Wait {
        if self.moving && !self.shown {
            return Wait::Moving;
        }
        let floor = if self.moving { Duration::ZERO } else { floor };
        if !self.open.is_empty() || now < self.changed.max(start) + QUIET || now < start + floor {
            return Wait::Requests;
        }
        Wait::Done
    }

    /// Whether the top frame's own document is still coming: it is given as long as a page load, not `BUSY`.
    pub fn document_open(&self) -> bool {
        self.open.values().any(|d| *d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ev(method: &str, params: Value) -> Value {
        json!({ "method": method, "params": params })
    }

    #[test]
    fn a_step_that_loads_nothing_is_done_after_a_moment() {
        let t0 = Instant::now();
        let r = StepRequests::new("top".into(), t0);
        assert_eq!(r.wait(t0, Duration::ZERO, t0), Wait::Requests);
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + QUIET), Wait::Done);
    }

    #[test]
    fn a_fetch_holds_the_step_until_it_ends_and_a_moment_after_but_a_picture_does_not() {
        let t0 = Instant::now();
        let mut r = StepRequests::new("top".into(), t0);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "1", "type": "Fetch", "frameId": "top" })), t0);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "2", "type": "Image", "frameId": "top" })), t0);
        let later = t0 + Duration::from_millis(700);
        assert_eq!(r.wait(t0, Duration::ZERO, later), Wait::Requests);
        r.note(&ev("Network.loadingFinished", json!({ "requestId": "1" })), later);
        assert_eq!(r.wait(t0, Duration::ZERO, later + Duration::from_millis(50)), Wait::Requests);
        assert_eq!(r.wait(t0, Duration::ZERO, later + QUIET), Wait::Done);
    }

    #[test]
    fn the_page_moving_elsewhere_holds_the_step_until_its_document_is_shown_and_a_frame_inside_does_not() {
        let t0 = Instant::now();
        let mut r = StepRequests::new("top".into(), t0);
        r.note(&ev("Page.frameStartedLoading", json!({ "frameId": "ad" })), t0);
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + QUIET), Wait::Done);
        r.note(&ev("Page.frameStartedLoading", json!({ "frameId": "top" })), t0);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "d", "type": "Document", "frameId": "top" })), t0);
        assert!(r.document_open());
        r.note(&ev("Network.loadingFinished", json!({ "requestId": "d" })), t0);
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + Duration::from_secs(1)), Wait::Moving);
        r.note(&ev("Page.domContentEventFired", json!({})), t0);
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + Duration::from_secs(1)), Wait::Done);
    }

    #[test]
    fn a_click_or_typing_is_given_its_floor_for_a_fetch_that_starts_late() {
        let t0 = Instant::now();
        let mut r = StepRequests::new("top".into(), t0);
        assert_eq!(r.wait(t0, REACT, t0 + QUIET), Wait::Requests);
        let late = t0 + Duration::from_millis(300);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "s", "type": "Fetch", "frameId": "top" })), late);
        assert_eq!(r.wait(t0, REACT, t0 + REACT), Wait::Requests);
        r.note(&ev("Network.loadingFinished", json!({ "requestId": "s" })), t0 + REACT);
        assert_eq!(r.wait(t0, REACT, t0 + REACT + QUIET), Wait::Done);

        // A click that sent the page elsewhere is done once the new page is shown.
        let mut r = StepRequests::new("top".into(), t0);
        r.note(&ev("Page.frameStartedLoading", json!({ "frameId": "top" })), t0);
        r.note(&ev("Page.domContentEventFired", json!({})), t0);
        assert_eq!(r.wait(t0, REACT, t0 + QUIET), Wait::Done);
    }

    #[test]
    fn a_frame_inside_holds_the_step_for_its_document_only() {
        let t0 = Instant::now();
        let mut r = StepRequests::new("top".into(), t0);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "a", "type": "Script", "frameId": "ad" })), t0);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "b", "type": "XHR", "frameId": "ad" })), t0);
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + QUIET), Wait::Done);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "f", "type": "Document", "frameId": "ad" })), t0);
        assert!(!r.document_open());
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + QUIET), Wait::Requests);
    }

    #[test]
    fn a_request_the_page_drops_ends_and_one_from_before_the_step_is_not_waited_for() {
        let t0 = Instant::now();
        let mut r = StepRequests::new("top".into(), t0);
        r.note(&ev("Network.requestWillBeSent", json!({ "requestId": "1", "type": "XHR", "frameId": "top" })), t0);
        r.note(&ev("Network.loadingFailed", json!({ "requestId": "1" })), t0);
        r.note(&ev("Network.loadingFinished", json!({ "requestId": "unknown" })), t0 + Duration::from_secs(5));
        assert_eq!(r.wait(t0, Duration::ZERO, t0 + QUIET), Wait::Done);
    }
}
