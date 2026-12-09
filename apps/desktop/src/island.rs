//! The strip at the top of the screen: a black shape that hangs from the top edge of the main display, over the menu
//! bar, and shows what the bots wait on the person for, so a question is seen and answered without switching to the
//! app; while nothing waits, it shows which bots are at work. It stays out of sight while there is neither.
//!
//! Small, it shows who asks and how many things wait; a card that has just come shows its question for a moment.
//! Pressed, it opens to the card itself, answered there with an option, several options, or words of one's own; a
//! card that asks for more (a form, several questions, a code kept secret) opens its chat in the app instead. While
//! only work goes on, pressing it opens that bot's chat, or a list to pick one from when several work. On a Mac with a
//! camera notch the small shape grows around the notch and keeps its middle clear.
//!
//! It is an overlay of its own, with its own state: the window feeds it what waits ([`feed`]) whenever the server's
//! news has been taken in, which goes on while the window is closed, and it sends answers and openings back through
//! the app's handle. Its surface is transparent and lets clicks through wherever the shape is not.

use crate::Host;
use crate::shell::{self, CHECK, CHEVRON_LEFT, CHEVRON_RIGHT, X};
use crate::text::{plural, t};
use protocol::{Bot, CardSpec, CardValue};
use rune::{
    AppHandle, Color, Cx, El, Key, KeyEvent, KeyPolicy, OverlayHandle, OverlayInput, OverlayLevel, OverlayOptions, OverlaySpec, TextEdit,
    TextStyle, Tx, col, el, icon, row, spacer, text, text_input,
};
use std::cell::RefCell;
use std::collections::HashSet;

/// Room for the shape at its largest; the surface is see-through around it.
const ROOM: (f32, f32) = (600.0, 480.0);
/// How long a card that just came is shown in the small shape, in seconds.
const PEEK: f64 = 6.0;
/// How long the shape says an answer went.
const SENT: f64 = 1.4;
/// The menu bar's height when the display says none (hidden, or an app in full screen).
const BAR: f32 = 32.0;
/// Taller than this, the menu bar is the one of a display with a camera notch: about 24 points without one, about 37
/// with one. No interface says so; the height is the sign.
const NOTCH_BAR: f32 = 32.0;
/// The notch's width, with a little room on each side.
const NOTCH_WIDTH: f32 = 204.0;
/// Room on each side of the notch for a face and the count.
const WING: f32 = 54.0;
/// Room on each side of the notch while bots work: a face and a name, and the word that they work.
const WORK_WING: f32 = 128.0;
const OPEN_WIDTH: f32 = 520.0;

const INK: Color = Color { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };

/// A card that waits on the person, as the strip shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct Waiting {
    pub card: String,
    pub chat: String,
    pub bot: Bot,
    pub question: String,
    pub detail: Option<String>,
    pub answer: Answer,
}

/// How a card is answered in the strip.
#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    /// One question with options, `multiple` when more than one may be chosen; words of one's own answer it too.
    Choose { question: String, options: Vec<(String, String)>, multiple: bool },
    /// One question answered in words.
    Words { question: String },
    /// More than the strip can take: the chat opens in the app.
    InApp,
}

/// A bot at work in a chat.
#[derive(Clone, Debug, PartialEq)]
pub struct Work {
    pub chat: String,
    pub bot: Bot,
}

/// What the window gives the strip.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Feed {
    pub cards: Vec<Waiting>,
    pub work: Vec<Work>,
    /// The menu bar's height, which the small shape matches so it sits in it.
    pub bar: f32,
    /// The middle of the menu bar is the camera notch, which the small shape keeps clear.
    pub notch: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Compact,
    /// A card that just came, for a moment.
    Peek,
    Open,
    /// The open list of bots at work.
    Workers,
    /// An answer went.
    Sent,
}

pub struct Island {
    app: AppHandle<Host>,
    feed: Feed,
    mode: Mode,
    /// When a peek or the word that an answer went ends, on the strip's clock.
    until: f64,
    now: f64,
    /// The open card, by its id: a card that comes before it must not change the one on screen.
    open: Option<String>,
    peek: Option<String>,
    /// The cards there when last fed; none before the first feed, whose cards are not news.
    seen: Option<HashSet<String>>,
    picks: Vec<String>,
    draft: TextEdit,
}

thread_local! {
    static HANDLE: RefCell<Option<OverlayHandle<Island>>> = const { RefCell::new(None) };
    static LAST: RefCell<Option<Feed>> = const { RefCell::new(None) };
    static SHOWN: RefCell<bool> = const { RefCell::new(false) };
}

/// Adds the strip to the app, hidden until something waits or a bot works.
pub fn install(app: &mut rune::App<Host>) {
    let spec = OverlaySpec::new("Leaf Bot", ROOM, view).options(OverlayOptions {
        level: OverlayLevel::AboveStatus,
        keys: KeyPolicy::OnDemand,
        input: OverlayInput::Regions,
        ..Default::default()
    });
    let state = Island {
        app: app.handle(),
        feed: Feed::default(),
        mode: Mode::Compact,
        until: 0.0,
        now: 0.0,
        open: None,
        peek: None,
        seen: None,
        picks: Vec::new(),
        draft: TextEdit::new(""),
    };
    let handle = app.overlay(spec.poll(poll).on_key(on_key), state);
    HANDLE.with_borrow_mut(|h| *h = Some(handle));
}

fn with_handle(f: impl FnOnce(&OverlayHandle<Island>)) {
    HANDLE.with_borrow(|h| {
        if let Some(h) = h {
            f(h);
        }
    });
}

/// Shows the strip while it has something to show, and hides it once it has not.
fn show(shown: bool) {
    if SHOWN.with_borrow(|s| *s) == shown {
        return;
    }
    SHOWN.with_borrow_mut(|s| *s = shown);
    with_handle(|h| {
        if shown {
            h.show();
        } else {
            h.release_keys();
            h.hide();
        }
    });
}

/// Gives the strip what waits now, when that changed since it was last given.
pub fn feed(s: &Host) {
    if HANDLE.with_borrow(Option::is_none) {
        return;
    }
    let feed = if s.prefs.island && s.connected { gather(s) } else { Feed::default() };
    if LAST.with_borrow(|last| last.as_ref() == Some(&feed)) {
        return;
    }
    LAST.with_borrow_mut(|last| *last = Some(feed.clone()));
    if feed.cards.is_empty() && feed.work.is_empty() {
        // Nothing to show; an answer that just went still says so before the strip goes.
        with_handle(|h| h.update(move |st: &mut Island, tx: &mut Tx| st.take(feed, tx)));
        return;
    }
    show(true);
    with_handle(|h| h.update(move |st: &mut Island, tx: &mut Tx| st.take(feed, tx)));
}

/// The cards that wait on the person, oldest first, and the bots at work while nothing of theirs waits.
fn gather(s: &Host) -> Feed {
    let store = &s.store;
    let bot_of = |id: &str| store.bots().iter().find(|b| b.id == id && b.archived != Some(true)).cloned();
    let mut cards: Vec<(i64, Waiting)> = Vec::new();
    let mut work: Vec<Work> = Vec::new();
    // A chat bots keep between themselves is not the person's to be called to.
    for chat in store.chats().iter().filter(|c| c.thread_of.is_none()) {
        let Some(bot) = bot_of(&chat.bot) else { continue };
        if let Some(card) = store.waiting_card(&chat.id) {
            if let Some(w) = waiting(card, bot) {
                cards.push((card.created_at, w));
            }
        } else if store.live(&chat.id).is_some() && !work.iter().any(|w| w.bot.id == bot.id) {
            work.push(Work { chat: chat.id.clone(), bot });
        }
    }
    cards.sort_by_key(|(at, _)| *at);
    let (bar, notch) = menu_bar();
    Feed { cards: cards.into_iter().map(|(_, w)| w).collect(), work, bar, notch }
}

fn waiting(card: &protocol::Card, bot: Bot) -> Option<Waiting> {
    let (question, detail, answer) = match &card.spec {
        CardSpec::Question { questions } => {
            let first = questions.first()?;
            let answer = match questions.as_slice() {
                [q] if q.secret => Answer::InApp,
                [q] if q.options.is_empty() => Answer::Words { question: q.id.clone() },
                [q] => Answer::Choose {
                    question: q.id.clone(),
                    options: q.options.iter().map(|o| (o.id.clone(), o.label.clone())).collect(),
                    multiple: q.multiple,
                },
                _ => Answer::InApp,
            };
            (first.question.clone(), first.detail.clone().or_else(|| card.review.clone()), answer)
        }
        CardSpec::Form { title, .. } => (title.clone(), None, Answer::InApp),
        _ => return None,
    };
    Some(Waiting { card: card.id.clone(), chat: card.chat.clone(), bot, question, detail, answer })
}

/// The main display's menu bar: its height, and whether it holds a camera notch. Read once, on the window's thread.
fn menu_bar() -> (f32, bool) {
    thread_local! {
        static READ: std::cell::OnceCell<(f32, bool)> = const { std::cell::OnceCell::new() };
    }
    READ.with(|r| {
        *r.get_or_init(|| {
            let Some(d) = rune::displays().into_iter().find(|d| d.primary) else { return (BAR, false) };
            let ((_, work_y), _) = d.work_area();
            let top = ((work_y - d.position.1) as f64 / d.scale.max(1.0)) as f32;
            // A Dock at the top, or no menu bar at all, leaves no sign of the bar's height.
            let bar = if top > 0.0 && top < 60.0 { top } else { BAR };
            (bar, top > NOTCH_BAR && top < 60.0)
        })
    })
}

impl Island {
    fn take(&mut self, feed: Feed, tx: &mut Tx) {
        let ids: HashSet<String> = feed.cards.iter().map(|c| c.card.clone()).collect();
        let fresh: Vec<&Waiting> = match &self.seen {
            Some(seen) => feed.cards.iter().filter(|c| !seen.contains(&c.card)).collect(),
            None => Vec::new(),
        };
        if let Some(newest) = fresh.last()
            && self.mode != Mode::Open
        {
            self.peek = Some(newest.card.clone());
            self.mode = Mode::Peek;
            self.until = self.now + PEEK;
            tx.wake_at(self.until);
        }
        self.seen = Some(ids);
        // The open card answered elsewhere: the next one opens in its place, or the strip folds.
        if self.mode == Mode::Open && !self.open.as_ref().is_some_and(|o| feed.cards.iter().any(|c| &c.card == o)) {
            self.open_card(feed.cards.first().map(|c| c.card.clone()));
        }
        if self.mode == Mode::Peek && !self.peek.as_ref().is_some_and(|p| feed.cards.iter().any(|c| &c.card == p)) {
            self.mode = Mode::Compact;
        }
        if self.mode == Mode::Workers && feed.work.is_empty() {
            self.mode = Mode::Compact;
        }
        self.feed = feed;
        self.settle();
        tx.instant();
    }

    fn open_card(&mut self, card: Option<String>) {
        if card != self.open {
            self.picks.clear();
            self.draft = TextEdit::new("");
        }
        self.mode = if card.is_some() { Mode::Open } else { Mode::Compact };
        self.open = card;
        if self.mode != Mode::Open {
            with_handle(|h| h.release_keys());
        }
    }

    fn fold(&mut self) {
        self.open_card(None);
        self.settle();
    }

    /// Hides the strip once it has nothing left to show.
    fn settle(&self) {
        show(self.mode == Mode::Sent || !self.feed.cards.is_empty() || !self.feed.work.is_empty());
    }

    fn current(&self) -> Option<(usize, &Waiting)> {
        let open = self.open.as_ref()?;
        self.feed.cards.iter().enumerate().find(|(_, c)| &c.card == open)
    }

    fn step(&mut self, by: isize) {
        let Some((at, _)) = self.current() else { return };
        let len = self.feed.cards.len() as isize;
        let next = (at as isize + by).rem_euclid(len.max(1)) as usize;
        self.open_card(self.feed.cards.get(next).map(|c| c.card.clone()));
    }

    fn answer(&mut self, values: Vec<CardValue>, tx: &mut Tx) {
        let Some((_, card)) = self.current() else { return };
        let id = card.card.clone();
        self.app.update(move |s: &mut Host, _| s.answer_card(id, values));
        self.open = None;
        self.picks.clear();
        self.draft = TextEdit::new("");
        self.mode = Mode::Sent;
        self.until = self.now + SENT;
        tx.wake_at(self.until);
        with_handle(|h| h.release_keys());
    }

    fn open_in_app(&mut self, chat: String) {
        self.app.open();
        self.app.update(move |s: &mut Host, tx: &mut Tx| {
            s.open_waiting(&chat);
            tx.instant();
        });
        self.fold();
    }
}

fn poll(st: &mut Island, now: f64, tx: &mut Tx) -> bool {
    st.now = now;
    if matches!(st.mode, Mode::Peek | Mode::Sent) {
        if now >= st.until {
            st.mode = Mode::Compact;
            st.settle();
            return true;
        }
        tx.wake_at(st.until);
    }
    false
}

fn on_key(st: &mut Island, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if ev.key == Key::Escape && matches!(st.mode, Mode::Open | Mode::Workers) {
        st.fold();
        tx.instant();
        return true;
    }
    false
}

// ---- Drawing ------------------------------------------------------------------------------------------------------

fn style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight)
}

fn white(a: f32) -> Color {
    Color::WHITE.alpha(a)
}

/// The shape, hanging from the top edge: its top corners sit above the screen, so only the lower ones show round.
fn shape(key: &str, width: f32, height: Option<f32>, radius: f32) -> El {
    let s = col().key(key.to_owned()).hit().w(width).mt(-radius).pt(radius).radius(radius).fill(INK).clip_rounded(radius);
    match height {
        Some(h) => s.h(h + radius),
        None => s,
    }
}

fn view(st: &Island, _: &mut Cx<Island>) -> El {
    let root = col().key("island").w_full().h_full().items_center();
    let f = &st.feed;
    let at_work = f.cards.is_empty() && !f.work.is_empty();
    let body = match st.mode {
        Mode::Sent => Some(sent(f)),
        _ if f.cards.is_empty() && f.work.is_empty() => None,
        Mode::Open => match st.current() {
            Some((at, card)) => Some(open(st, at, card)),
            None => Some(compact(st, at_work)),
        },
        Mode::Workers => Some(workers(f)),
        Mode::Peek => match st.peek.as_ref().and_then(|p| f.cards.iter().find(|c| &c.card == p)) {
            Some(card) => Some(peek(f, card)),
            None => Some(compact(st, at_work)),
        },
        Mode::Compact => Some(compact(st, at_work)),
    };
    root.children(body)
}

fn small_width(f: &Feed, at_work: bool) -> f32 {
    match (f.notch, at_work) {
        (true, true) => NOTCH_WIDTH + 2.0 * WORK_WING,
        (true, false) => NOTCH_WIDTH + 2.0 * WING,
        (false, true) => 300.0,
        (false, false) => 216.0,
    }
}

fn small_radius(f: &Feed) -> f32 {
    (f.bar / 2.0).min(16.0)
}

fn face(bot: &Bot, size: f32) -> El {
    el().w(size).h(size).center().child(shell::avatar(bot, size))
}

/// The faces of the first few bots, overlapping.
fn faces(bots: &[&Bot], size: f32) -> El {
    let mut out = row().key("faces").center_y();
    for (i, b) in bots.iter().take(3).enumerate() {
        out = out.child(face(b, size).ml(if i == 0 { 0.0 } else { -size / 3.0 }));
    }
    out
}

fn compact(st: &Island, at_work: bool) -> El {
    let f = &st.feed;
    let width = small_width(f, at_work);
    let h = f.bar;
    let size = (h - 10.0).clamp(14.0, 22.0);
    let line = |words: String| text(words).font(style(12.0, 500.0)).color(white(0.9)).truncate().min_w(0.0);
    let (left, right): (El, El) = if at_work {
        let bots: Vec<&Bot> = f.work.iter().map(|w| &w.bot).collect();
        let name = if f.work.len() == 1 { f.work[0].bot.name.clone() } else { plural!("island_working_summary", f.work.len()) };
        (
            row().gap(6.0).center_y().min_w(0.0).child(faces(&bots, size)).child(line(name)),
            row().gap(6.0).center_y().child(working_dot()).child(line(t!("island_working").into())),
        )
    } else {
        let bots: Vec<&Bot> = f.cards.iter().map(|c| &c.bot).collect();
        let count = text(f.cards.len().to_string()).font(style(13.0, 700.0)).color(hex_amber());
        if f.notch {
            (faces(&bots, size), count)
        } else {
            (row().gap(6.0).center_y().min_w(0.0).child(faces(&bots, size)).child(line(plural!("island_summary", f.cards.len()))), count)
        }
    };
    let content = row().key("island-small").w_full().h(h).px(12.0).center_y().child(left).child(spacer()).child(right);
    shape("island-shape", width, Some(h), small_radius(f)).child(content).on_press_tx(move |st: &mut Island, tx: &mut Tx| {
        if !st.feed.cards.is_empty() {
            let first = st.feed.cards.first().map(|c| c.card.clone());
            st.open_card(first);
        } else if let [one] = st.feed.work.as_slice() {
            let chat = one.chat.clone();
            st.open_in_app(chat);
        } else {
            st.mode = Mode::Workers;
        }
        tx.instant();
    })
}

fn hex_amber() -> Color {
    shell::hex("#f59e0b")
}

fn working_dot() -> El {
    el().w(6.0).h(6.0).radius(3.0).fill(shell::hex("#10b981"))
}

fn peek(f: &Feed, card: &Waiting) -> El {
    let width = small_width(f, false).max(400.0);
    let h = f.bar + 38.0;
    let who = row()
        .gap(6.0)
        .center_y()
        .min_w(0.0)
        .child(face(&card.bot, 20.0))
        .child(text(card.bot.name.clone()).font(style(13.0, 600.0)).color(Color::WHITE).truncate().min_w(0.0))
        .child(text(t!("island_asks")).font(style(13.0, 400.0)).color(white(0.6)));
    let content = col()
        .key("island-peek")
        .w_full()
        .h(h)
        .px(16.0)
        .pt(f.bar - 4.0)
        .gap(2.0)
        .child(who)
        .child(text(first_line(&card.question)).font(style(13.0, 400.0)).color(white(0.85)).truncate());
    let id = card.card.clone();
    shape("island-shape", width, Some(h), 22.0).child(content).on_press_tx(move |st: &mut Island, tx: &mut Tx| {
        st.open_card(Some(id.clone()));
        tx.instant();
    })
}

fn first_line(words: &str) -> String {
    words.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default().to_owned()
}

fn sent(f: &Feed) -> El {
    let h = f.bar.max(BAR);
    let content = row()
        .key("island-sent")
        .w_full()
        .h(h)
        .px(14.0)
        .gap(6.0)
        .center()
        .child(icon(&CHECK, 14.0).color(shell::hex("#10b981")))
        .child(text(t!("island_sent")).font(style(12.0, 500.0)).color(white(0.9)));
    shape("island-shape", small_width(f, false), Some(h), small_radius(f)).child(content)
}

fn pill(key: String, words: String, on: bool) -> El {
    row()
        .key(key)
        .role("button")
        .px(12.0)
        .py(7.0)
        .gap(6.0)
        .radius(10.0)
        .center_y()
        .fill(if on { white(0.28) } else { white(0.1) })
        .hover(white(0.2))
        .children(on.then(|| icon(&CHECK, 13.0).color(Color::WHITE)))
        .child(text(words).font(style(13.0, 500.0)).color(Color::WHITE).wrap())
}

fn quiet_button(key: &str, words: String) -> El {
    el().key(key.to_owned())
        .role("button")
        .px(10.0)
        .py(6.0)
        .radius(8.0)
        .hover(white(0.1))
        .child(text(words).font(style(12.0, 500.0)).color(white(0.7)))
}

fn round_button(key: &str, glyph: &'static rune::Icon, label: String) -> El {
    el().key(key.to_owned()).role("button").label(label).w(26.0).h(26.0).radius(13.0).center().hover(white(0.12)).child(icon(glyph, 15.0).color(white(0.8)))
}

fn open(st: &Island, at: usize, card: &Waiting) -> El {
    let total = st.feed.cards.len();
    let mut head = row()
        .key("island-head")
        .w_full()
        .gap(8.0)
        .center_y()
        .child(face(&card.bot, 24.0))
        .child(text(card.bot.name.clone()).font(style(14.0, 600.0)).color(Color::WHITE).truncate().min_w(0.0))
        .child(text(t!("island_asks")).font(style(14.0, 400.0)).color(white(0.6)))
        .child(spacer());
    if total > 1 {
        head = head
            .child(round_button("island-prev", &CHEVRON_LEFT, t!("island_previous").into()).on_press(|st: &mut Island| st.step(-1)))
            .child(text(format!("{}/{}", at + 1, total)).font(style(12.0, 500.0)).color(white(0.6)))
            .child(round_button("island-next", &CHEVRON_RIGHT, t!("island_next").into()).on_press(|st: &mut Island| st.step(1)));
    }
    head = head.child(round_button("island-close", &X, t!("island_later").into()).on_press(|st: &mut Island| st.fold()));
    let mut body = col()
        .key(format!("island-card-{}", card.card))
        .w_full()
        .px(18.0)
        .pt(10.0)
        .pb(16.0)
        .gap(12.0)
        .child(head)
        .child(text(card.question.clone()).font(style(15.0, 500.0)).color(Color::WHITE).wrap());
    if let Some(detail) = &card.detail {
        body = body.child(text(detail.clone()).font(style(13.0, 400.0)).color(white(0.6)).wrap());
    }
    match &card.answer {
        Answer::Choose { question, options, multiple } => {
            let mut choices = col().key("island-options").w_full().gap(6.0);
            for (id, label) in options {
                let on = st.picks.contains(id);
                let (q, o, many) = (question.clone(), id.clone(), *multiple);
                choices = choices.child(pill(format!("option-{id}"), label.clone(), on).on_press_tx(move |st: &mut Island, tx: &mut Tx| {
                    if many {
                        if let Some(i) = st.picks.iter().position(|p| p == &o) {
                            st.picks.remove(i);
                        } else {
                            st.picks.push(o.clone());
                        }
                        tx.instant();
                    } else {
                        st.answer(vec![CardValue { id: q.clone(), values: vec![o.clone()] }], tx);
                    }
                }));
            }
            body = body.child(choices).child(words_box(st, question, *multiple));
        }
        Answer::Words { question } => body = body.child(words_box(st, question, false)),
        Answer::InApp => {}
    }
    let chat = card.chat.clone();
    let foot = row()
        .key("island-foot")
        .w_full()
        .gap(8.0)
        .center_y()
        .child(quiet_button("island-later", t!("island_later").into()).on_press(|st: &mut Island| st.fold()))
        .child(spacer())
        .child(quiet_button("island-open", t!("island_open").into()).on_press(move |st: &mut Island| st.open_in_app(chat.clone())));
    shape("island-shape", OPEN_WIDTH, None, 28.0).child(body.child(foot))
}

/// The box for an answer in the person's own words, with Send; with several options picked, Send sends those too.
fn words_box(st: &Island, question: &str, multiple: bool) -> El {
    let q = question.to_owned();
    let submit = move |st: &mut Island, tx: &mut Tx| {
        let typed = st.draft.text.trim().to_owned();
        let mut values = if multiple { st.picks.clone() } else { Vec::new() };
        if !typed.is_empty() {
            values.push(typed);
        }
        if !values.is_empty() {
            st.answer(vec![CardValue { id: q.clone(), values }], tx);
        }
    };
    let ready = !st.draft.text.trim().is_empty() || (multiple && !st.picks.is_empty());
    let input = text_input(&st.draft, style(13.0, 400.0))
        .key("island-words")
        .label(t!("island_write_placeholder"))
        .single_line()
        .color(Color::WHITE)
        .placeholder(t!("island_write_placeholder"), white(0.4))
        .on_edit(|st: &mut Island| &mut st.draft)
        .on_submit(submit.clone());
    let field = el().grow(1.0).min_w(0.0).px(12.0).py(8.0).radius(10.0).fill(white(0.08)).border(1.0, white(0.14)).child(input.grow(1.0));
    let send = el()
        .key("island-send")
        .role("button")
        .label(t!("island_send"))
        .w(32.0)
        .h(32.0)
        .radius(16.0)
        .center()
        .fill(if ready { Color::WHITE } else { white(0.15) })
        .child(icon(&shell::ARROW_UP, 16.0).color(if ready { INK } else { white(0.5) }))
        .on_press_tx(submit);
    row().key("island-write").w_full().gap(8.0).center_y().child(field).child(send).on_press_tx(|_: &mut Island, _: &mut Tx| {
        with_handle(|h| h.request_keys());
    })
}

fn workers(f: &Feed) -> El {
    let mut list = col().key("island-workers").w_full().px(12.0).pt(10.0).pb(12.0).gap(2.0);
    for w in &f.work {
        let chat = w.chat.clone();
        list = list.child(
            row()
                .key(format!("worker-{}", w.bot.id))
                .role("button")
                .w_full()
                .px(8.0)
                .py(8.0)
                .gap(10.0)
                .radius(10.0)
                .center_y()
                .hover(white(0.1))
                .child(face(&w.bot, 22.0))
                .child(text(w.bot.name.clone()).font(style(14.0, 500.0)).color(Color::WHITE).truncate().min_w(0.0))
                .child(spacer())
                .child(working_dot())
                .child(text(t!("island_working")).font(style(12.0, 500.0)).color(white(0.6)))
                .on_press(move |st: &mut Island| st.open_in_app(chat.clone())),
        );
    }
    let foot = row().key("island-foot").w_full().px(12.0).pb(10.0).child(spacer()).child(quiet_button("island-later", t!("island_later").into()).on_press(|st: &mut Island| st.fold()));
    shape("island-shape", 360.0, None, 24.0).child(list).child(foot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::{Card, CardOption, CardQuestion, CardState};

    fn card(questions: Vec<CardQuestion>) -> Card {
        Card {
            id: "c".into(),
            chat: "ch".into(),
            turn: "t".into(),
            bot: "b".into(),
            spec: CardSpec::Question { questions },
            state: CardState::Pending,
            answer: None,
            created_at: 1,
            answered_at: None,
            review: None,
        }
    }

    fn question(id: &str, options: &[&str], secret: bool) -> CardQuestion {
        CardQuestion {
            id: id.into(),
            question: format!("{id}?"),
            options: options.iter().map(|o| CardOption { id: (*o).into(), label: o.to_uppercase(), description: None }).collect(),
            secret,
            ..Default::default()
        }
    }

    #[test]
    fn a_card_is_answered_in_the_strip_only_when_it_asks_one_plain_question() {
        let bot = Bot::default();
        let one = waiting(&card(vec![question("q", &["a", "b"], false)]), bot.clone()).unwrap();
        assert!(matches!(&one.answer, Answer::Choose { options, multiple: false, .. } if options.len() == 2 && options[0].1 == "A"));
        let words = waiting(&card(vec![question("q", &[], false)]), bot.clone()).unwrap();
        assert!(matches!(words.answer, Answer::Words { .. }));
        let secret = waiting(&card(vec![question("q", &[], true)]), bot.clone()).unwrap();
        assert_eq!(secret.answer, Answer::InApp);
        let many = waiting(&card(vec![question("q", &["a"], false), question("r", &[], false)]), bot).unwrap();
        assert_eq!((many.answer, many.question.as_str()), (Answer::InApp, "q?"));
    }

    #[test]
    fn the_first_line_of_a_question_is_what_a_peek_shows() {
        assert_eq!(first_line("\n  Hangi gün?  \nAyrıntı"), "Hangi gün?");
        assert_eq!(first_line(""), "");
    }
}
