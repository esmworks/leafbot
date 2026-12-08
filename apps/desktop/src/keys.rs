//! The security keys of this machine, for the sites in the bots' computers. While a bot's computer runs, this window
//! keeps a link open to the server for it; when a site there asks for a security key, the request comes here and a box
//! asks the person whether to allow it, naming the site and the bot. Allowed, it runs on the key plugged into this
//! machine (`key_ceremony`): the box says when to touch the key and takes its PIN when the key wants one. Nothing is
//! done with the key without the person's yes, whoever on the computer (the person or the bot) asked.

use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::Sender;
use std::time::Duration;

use authenticator::Pin;
use protocol::ComputerPhase;
use protocol::computer::{KeyAnswer, KeyAsk, KeyCeremony, KeyError, KeyRequest};
use rune::tok::type_;
use rune::{TextEdit, col, el, row, spacer, text, text_input};
use rune_kit::Dialog;
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::key_ceremony::{self, Outcome, Progress, Running};
use crate::text::t;
use crate::{Host, Incoming, ui};

/// How long a link that closed waits before it is opened again, at first and at most.
const RETRY_FIRST: Duration = Duration::from_secs(2);
const RETRY_MOST: Duration = Duration::from_secs(60);

/// What the links and the keys tell the window.
pub enum Event {
    /// A site on the bot's computer asks for a key.
    Asked(String, KeyRequest),
    /// The site stopped waiting.
    Cancelled(String, i64),
    /// The key needs the person.
    Progress(String, i64, Progress),
    Done(String, i64, Outcome),
    /// The bot's link closed: the requests it brought were refused in the computer.
    Lost(String),
}

struct Link {
    answers: tokio::sync::mpsc::UnboundedSender<KeyAnswer>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.task.abort();
    }
}

enum Stage {
    /// The box asks whether to allow it.
    Ask,
    /// Allowed: the key is to be plugged in or touched.
    Touch,
    Pin { give: Sender<Pin>, wrong: bool, tries: Option<u8> },
}

struct Waiting {
    bot: String,
    request: KeyRequest,
    stage: Stage,
    running: Option<Running>,
    pin: TextEdit,
}

/// The links of the bots' computers and the requests waiting for the person, the first of them shown.
#[derive(Default)]
pub struct Keys {
    links: HashMap<String, Link>,
    queue: VecDeque<Waiting>,
}

/// The site as the box names it: the origin's host, and its port when it has one.
fn site(origin: &str) -> &str {
    origin.split_once("://").map_or(origin, |(_, rest)| rest)
}

impl Host {
    /// Keeps a link open for every bot of the person's whose computer runs with its desktop, and closes the others.
    pub(crate) fn keys_sync(&mut self) {
        let wanted: Vec<String> = self
            .store
            .bots()
            .iter()
            .filter(|b| b.computer == Some(true))
            .filter(|b| self.store.computer(&b.id).is_some_and(|c| c.status == ComputerPhase::Running && c.desktop))
            .map(|b| b.id.clone())
            .collect();
        self.keys.links.retain(|bot, _| wanted.contains(bot));
        let gone: Vec<(String, i64)> = self.keys.queue.iter().filter(|w| !wanted.contains(&w.bot)).map(|w| (w.bot.clone(), w.request.id)).collect();
        for (bot, id) in gone {
            self.key_drop(&bot, id);
        }
        for bot in wanted {
            if !self.keys.links.contains_key(&bot)
                && let Some(link) = self.key_link(&bot)
            {
                self.keys.links.insert(bot, link);
            }
        }
    }

    /// The bot's link, opened again after a pause whenever it closes, until the computer stops.
    fn key_link(&self, bot: &str) -> Option<Link> {
        let (Some(rt), Some(waker)) = (&self.runtime, self.waker.clone()) else { return None };
        let (answers, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (api, inbox, bot) = (self.api.clone(), self.inbox.clone(), bot.to_owned());
        let tell = move |event: Event| {
            inbox.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push_back(Incoming::Key(event));
            waker();
        };
        let task = rt.spawn(async move {
            let mut pause = RETRY_FIRST;
            loop {
                let heard = tell.clone();
                let from = bot.clone();
                let opened = std::time::Instant::now();
                let done = api
                    .serve_keys(&bot, &mut rx, move |ask| match ask {
                        KeyAsk::Request(request) => heard(Event::Asked(from.clone(), request)),
                        KeyAsk::Cancel { id } => heard(Event::Cancelled(from.clone(), id)),
                        KeyAsk::Unknown => {}
                    })
                    .await;
                if let Err(e) = done {
                    eprintln!("the security-key link of a computer closed: {e:#}");
                }
                tell(Event::Lost(bot.clone()));
                // A link that stayed up a while starts its pauses over; one refused at once (an older server) waits longer.
                pause = if opened.elapsed() > RETRY_MOST { RETRY_FIRST } else { (pause * 2).min(RETRY_MOST) };
                tokio::time::sleep(pause).await;
            }
        });
        Some(Link { answers, task })
    }

    pub(crate) fn key_event(&mut self, event: Event) {
        match event {
            Event::Asked(bot, request) => {
                if !self.keys.queue.iter().any(|w| w.bot == bot && w.request.id == request.id) {
                    self.keys.queue.push_back(Waiting { bot, request, stage: Stage::Ask, running: None, pin: TextEdit::new("").secure() });
                }
            }
            Event::Cancelled(bot, id) => self.key_drop(&bot, id),
            Event::Progress(bot, id, progress) => {
                if let Some(w) = self.keys.queue.iter_mut().find(|w| w.bot == bot && w.request.id == id && w.running.is_some()) {
                    w.stage = match progress {
                        Progress::Touch => Stage::Touch,
                        Progress::Pin { give, wrong, tries } => {
                            w.pin = TextEdit::new("").secure();
                            Stage::Pin { give, wrong, tries }
                        }
                    };
                }
            }
            Event::Done(bot, id, outcome) => {
                let Some(at) = self.keys.queue.iter().position(|w| w.bot == bot && w.request.id == id) else { return };
                let Some(w) = self.keys.queue.remove(at) else { return };
                if let Err(e) = &outcome {
                    self.notes.push(t!("keys_failed", site = site(&w.request.origin), why = e.message));
                }
                self.key_answer(&w.bot, id, outcome);
            }
            Event::Lost(bot) => {
                let gone: Vec<i64> = self.keys.queue.iter().filter(|w| w.bot == bot).map(|w| w.request.id).collect();
                for id in gone {
                    self.key_drop(&bot, id);
                }
            }
        }
    }

    fn key_answer(&self, bot: &str, id: i64, outcome: Outcome) {
        let (response, error) = match outcome {
            Ok(response) => (Some(response), None),
            Err(e) => (None, Some(e)),
        };
        if let Some(link) = self.keys.links.get(bot) {
            let _ = link.answers.send(KeyAnswer { id, response, error });
        }
    }

    /// Forgets a request, stopping the key if it runs; its site was told already or is told by the computer. A request
    /// is known by its bot and its id together: each computer's browser numbers its own.
    fn key_drop(&mut self, bot: &str, id: i64) {
        if let Some(at) = self.keys.queue.iter().position(|w| w.bot == bot && w.request.id == id)
            && let Some(mut w) = self.keys.queue.remove(at)
            && let Some(running) = w.running.as_mut()
        {
            running.cancel();
        }
    }

    /// The person allowed the first request: it starts on the key.
    fn key_use(&mut self) {
        let (Some(waker), inbox) = (self.waker.clone(), self.inbox.clone()) else { return };
        let Some((bot, request)) = self.keys.queue.front().filter(|w| w.running.is_none()).map(|w| (w.bot.clone(), w.request.clone())) else {
            return;
        };
        let id = request.id;
        let (heard, said) = ((inbox.clone(), waker.clone(), bot.clone()), (inbox, waker, bot.clone()));
        let started = key_ceremony::start(
            &request,
            move |progress| {
                heard.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push_back(Incoming::Key(Event::Progress(heard.2.clone(), id, progress)));
                (heard.1)();
            },
            move |outcome| {
                said.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push_back(Incoming::Key(Event::Done(said.2, id, outcome)));
                (said.1)();
            },
        );
        match started {
            Ok(running) => {
                if let Some(w) = self.keys.queue.front_mut().filter(|w| w.bot == bot && w.request.id == id) {
                    w.running = Some(running);
                    w.stage = Stage::Touch;
                }
            }
            Err(e) => self.key_event(Event::Done(bot, id, Err(e))),
        }
    }

    /// The person said no, or stopped it: the site is told it was not allowed.
    fn key_deny(&mut self) {
        let Some(mut w) = self.keys.queue.pop_front() else { return };
        if let Some(running) = w.running.as_mut() {
            running.cancel();
        }
        let no = KeyError { name: "NotAllowedError".into(), message: "The owner did not allow the security key.".into() };
        self.key_answer(&w.bot, w.request.id, Err(no));
    }

    fn key_pin(&mut self) {
        let Some(w) = self.keys.queue.front_mut() else { return };
        if let Stage::Pin { give, .. } = &w.stage
            && !w.pin.text.is_empty()
        {
            let _ = give.send(Pin::new(&w.pin.text));
            w.pin = TextEdit::new("").secure();
            w.stage = Stage::Touch;
        }
    }
}

/// The box of the first waiting request.
pub(crate) fn dialog(s: &Host, p: &Pal) {
    let Some(w) = s.keys.queue.front() else { return };
    let bot = s.store.bots().iter().find(|b| b.id == w.bot).map_or(w.bot.clone(), |b| b.name.clone());
    let site = site(&w.request.origin).to_owned();
    let (words, footer) = match &w.stage {
        Stage::Ask => {
            let words = match w.request.kind {
                KeyCeremony::Get => t!("keys_ask_get", site = site, bot = bot),
                KeyCeremony::Create => t!("keys_ask_create", site = site, bot = bot),
            };
            let footer = row()
                .key("keys-actions")
                .w_full()
                .gap(8.0)
                .child(spacer())
                .child(button(p, "keys-deny", t!("keys_deny"), Variant::Ghost, None, true).on_press(|s: &mut Host| s.key_deny()))
                .child(button(p, "keys-use", t!("keys_use"), Variant::Submit, None, true).on_press(|s: &mut Host| s.key_use()));
            (format!("{words} {}", t!("keys_ask_hint")), footer)
        }
        Stage::Touch => {
            let footer = row()
                .key("keys-actions")
                .w_full()
                .child(spacer())
                .child(button(p, "keys-cancel", t!("keys_cancel"), Variant::Ghost, None, true).on_press(|s: &mut Host| s.key_deny()));
            (t!("keys_touch").to_owned(), footer)
        }
        Stage::Pin { wrong, tries, .. } => {
            let words = match (wrong, tries) {
                (true, Some(n)) => t!("keys_pin_tries", tries = n),
                (true, None) => t!("keys_pin_wrong").to_owned(),
                (false, _) => t!("keys_pin").to_owned(),
            };
            let ready = !w.pin.text.is_empty();
            let input = text_input(&w.pin, type_::BODY)
                .key("keys-pin-input")
                .label(t!("keys_pin_label"))
                .single_line()
                .color(p.text)
                .placeholder(t!("keys_pin_label"), p.faint)
                .max_len(63)
                .on_edit(|s: &mut Host| match s.keys.queue.front_mut() {
                    Some(w) => &mut w.pin,
                    None => &mut s.stray_edit,
                })
                .on_submit(|s: &mut Host, _| s.key_pin())
                .grow(1.0);
            let field = el()
                .key("keys-pin-box")
                .w_full()
                .px(12.0)
                .py(9.0)
                .radius(12.0)
                .fill(p.layer1)
                .border(1.0, p.border)
                .child(input);
            let footer = col().key("keys-pin").w_full().gap(16.0).child(field).child(
                row()
                    .key("keys-actions")
                    .w_full()
                    .gap(8.0)
                    .child(spacer())
                    .child(button(p, "keys-cancel", t!("keys_cancel"), Variant::Ghost, None, true).on_press(|s: &mut Host| s.key_deny()))
                    .child(button(p, "keys-pin-ok", t!("keys_ok"), Variant::Submit, None, ready).on_press(|s: &mut Host| s.key_pin())),
            );
            (words, footer)
        }
    };
    let waiting = s.keys.queue.len() - 1;
    let mut body = col().key("keys-body").w_full().px(20.0).pb(20.0).gap(12.0);
    if waiting > 0 {
        body = body.child(text(t!("keys_more", count = waiting)).font(type_::LABEL).color(p.muted));
    }
    let dialog = Dialog::new("keys", t!("keys_title"))
        .open(true)
        .fit()
        .width(440.0)
        .close_button(false)
        .description(words)
        .on_close(|s: &mut Host| s.key_deny())
        .child(body.child(footer));
    ui::mount(p, |k, layer| dialog.build(k, layer));
}

#[cfg(test)]
mod tests {
    use super::site;

    #[test]
    fn the_box_names_the_site_by_its_host() {
        assert_eq!(site("https://login.example.com"), "login.example.com");
        assert_eq!(site("http://localhost:8080"), "localhost:8080");
    }
}
