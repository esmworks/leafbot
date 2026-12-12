//! The layer that covers a display while the person picks what to ask a bot about: the element under the pointer is
//! framed as it moves (the window it is in when the app may not read other apps' elements), a press picks it, and a
//! drag picks the area it draws. ↑ widens the frame to what holds the element and ↓ narrows it back.
//!
//! The picture of the display is taken before the layer shows, so the layer is never in it; what is picked is cut
//! out of that picture. Escape, a right press, the shortcut pressed again and a time limit each close the layer, so
//! a layer that takes every press can never keep the person from their screen.

use crate::Host;
use crate::screen_native::{self as native, Frame, Window};
use crate::text::t;
use rune::{
    AppHandle, Color, Cursor, Cx, Drag, DisplayTarget, El, Key, KeyEvent, KeyPolicy, OverlayHandle, OverlayInput, OverlayLevel, OverlayOptions,
    OverlayPlacement, OverlaySpec, Phase, TextStyle, Tx, el, text,
};
use std::cell::RefCell;
use std::sync::Arc;

/// Smaller than this, an element is a word or a mark inside something the person means: the frame goes to what holds
/// it.
const MIN_W: f64 = 100.0;
const MIN_H: f64 = 26.0;
/// Larger than this share of its window, what holds an element is the page or a pane around it, not the thing the
/// person points at: the frame stays below it unless ↑ widens it.
const BIG: f64 = 0.55;
/// Roles that are a part of something rather than the thing: a line of text, a picture, an element with no role.
const PARTS: [&str; 3] = ["AXStaticText", "AXImage", "AXUnknown"];
/// After this long, in seconds, what is under the pointer is looked for again: an app asked to show its elements
/// (`native::open_up`) has built them by then.
const LOOK_AGAIN: f64 = 0.5;
/// The most steps taken up from the element under the pointer.
const CLIMB_MAX: usize = 12;
/// How often the element under the pointer is looked for while it moves, in seconds: each look asks another app.
const LOOK_EVERY: f64 = 0.04;
/// A drag shorter than this is a press.
const DRAG_MIN: f32 = 6.0;
/// The layer closes by itself after this long, in seconds.
const OPEN_MAX: f64 = 120.0;
/// The longest side of the picture sent; a larger cut is made smaller, which a model reads as well and sends faster.
const PICTURE_MAX: u32 = 2048;

/// What the person framed: where it is, in whose window, and how to find its element again.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub frame: Frame,
    pub pid: Option<i32>,
    pub app: Option<String>,
    /// The point the element was found at, and how many steps up from it the frame is; none for a drawn area or a
    /// whole window.
    pub element: Option<((f64, f64), usize)>,
}

/// What was picked, for the ask panel: where, in which app, and, once read, its picture and words.
#[derive(Clone, Debug)]
pub struct Picked {
    pub target: Target,
    pub display: Frame,
}

pub struct Pick {
    app: Option<AppHandle<Host>>,
    display: Frame,
    shot: Option<Arc<image::RgbaImage>>,
    windows: Vec<Window>,
    readable: bool,
    /// The pointer on the layer, and whether it moved since the element was last looked for.
    pointer: Option<(f32, f32)>,
    moved: bool,
    looked_at: f64,
    hover: Option<Target>,
    /// Steps up asked for with ↑ beyond what the element under the pointer needs.
    widen: usize,
    drag: Option<((f32, f32), (f32, f32))>,
    opened_at: Option<f64>,
    looked_again: bool,
    /// Counts the looks into the app's own window, so an answer that comes after the pointer moved on is dropped.
    own_looks: u64,
    open: bool,
}

thread_local! {
    static HANDLE: RefCell<Option<OverlayHandle<Pick>>> = const { RefCell::new(None) };
}

fn with_handle(f: impl FnOnce(&OverlayHandle<Pick>)) {
    HANDLE.with_borrow(|h| {
        if let Some(h) = h {
            f(h);
        }
    });
}

/// Adds the layer to the app, hidden until the person asks about the screen.
pub fn install(app: &mut rune::App<Host>) {
    let spec = OverlaySpec::new("OpenRustBot", (800.0, 600.0), view).options(OverlayOptions {
        placement: Some(OverlayPlacement::FullScreen),
        level: OverlayLevel::AboveOverlays,
        keys: KeyPolicy::OnDemand,
        input: OverlayInput::All,
        ..Default::default()
    });
    let state = Pick::new(Some(app.handle()));
    let handle = app.overlay(spec.poll(poll).on_key(on_key), state);
    HANDLE.with_borrow_mut(|h| *h = Some(handle));
}

/// Whether the layer is on screen.
pub fn is_open() -> bool {
    OPEN.with_borrow(|o| *o)
}

thread_local! {
    static OPEN: RefCell<bool> = const { RefCell::new(false) };
}

fn set_open(open: bool) {
    OPEN.with_borrow_mut(|o| *o = open);
}

/// Covers the display in `shot` (or `display`, without a picture) for the person to pick on.
pub fn begin(display: Frame, shot: Option<Arc<image::RgbaImage>>, windows: Vec<Window>) {
    let target = rune::displays()
        .into_iter()
        .find(|d| {
            let [x, y, w, h] = d.native_bounds();
            (x - display.x).abs() < 1.0 && (y - display.y).abs() < 1.0 && (w - display.w).abs() < 1.0 && (h - display.h).abs() < 1.0
        })
        .and_then(|d| d.id)
        .map_or(DisplayTarget::UnderPointer, DisplayTarget::Id);
    let readable = native::may_read(false);
    set_open(true);
    with_handle(|h| {
        h.set_display(target);
        h.set_placement(Some(OverlayPlacement::FullScreen));
        h.update(move |st: &mut Pick, tx: &mut Tx| {
            st.start(display, shot, windows, readable);
            tx.request_poll();
            tx.instant();
        });
        h.show();
        h.request_keys();
    });
}

/// Closes the layer with nothing picked.
pub fn cancel() {
    with_handle(|h| h.update(|st: &mut Pick, tx: &mut Tx| {
        st.close();
        tx.instant();
    }));
}

impl Pick {
    fn new(app: Option<AppHandle<Host>>) -> Self {
        Pick {
            app,
            display: Frame::default(),
            shot: None,
            windows: Vec::new(),
            readable: false,
            pointer: None,
            moved: false,
            looked_at: 0.0,
            hover: None,
            widen: 0,
            drag: None,
            opened_at: None,
            looked_again: false,
            own_looks: 0,
            open: false,
        }
    }

    fn start(&mut self, display: Frame, shot: Option<Arc<image::RgbaImage>>, windows: Vec<Window>, readable: bool) {
        *self = Pick { app: self.app.take(), display, shot, windows, readable, open: true, ..Pick::new(None) };
        // The pointer is where it was when the shortcut was pressed; it is framed before it first moves.
        if let Some((x, y)) = native::pointer() {
            self.pointer = Some(((x - display.x) as f32, (y - display.y) as f32));
            self.moved = true;
        }
    }

    fn close(&mut self) {
        self.open = false;
        self.drag = None;
        self.hover = None;
        self.shot = None;
        set_open(false);
        with_handle(|h| {
            h.release_keys();
            h.hide();
        });
    }

    /// The window under the global point, the frontmost first.
    fn window_at(&self, x: f64, y: f64) -> Option<&Window> {
        self.windows.iter().find(|w| w.frame.contains(x, y))
    }

    /// Frames what is under the pointer.
    fn look(&mut self) {
        let Some((lx, ly)) = self.pointer else { return };
        let (x, y) = (self.display.x + f64::from(lx), self.display.y + f64::from(ly));
        let Some(window) = self.window_at(x, y).cloned() else {
            // Over the desktop: the whole display.
            self.hover = Some(Target { frame: self.display, pid: None, app: None, element: None });
            return;
        };
        let whole = Target { frame: window.frame, pid: Some(window.pid), app: Some(window.app.clone()), element: None };
        if window.own {
            self.look_at_own(window, (x, y), whole);
            return;
        }
        if !self.readable {
            self.hover = Some(whole);
            return;
        }
        let Some((frame, steps)) = climb(window.pid, x, y, self.widen, window.frame) else {
            self.hover = Some(whole);
            return;
        };
        let frame = clip(frame, window.frame).unwrap_or(window.frame);
        self.hover = Some(Target { frame, pid: Some(window.pid), app: Some(window.app), element: Some(((x, y), steps)) });
    }

    /// Looks for what is under the pointer in the app's own window. Asking the app itself through the accessibility API
    /// would find this layer, and would wait on the very thread that answers; the window's last drawn frame knows its
    /// elements instead. The answer comes on the window's next turn and frames the element then.
    fn look_at_own(&mut self, window: Window, (x, y): (f64, f64), whole: Target) {
        let Some(app) = self.app.clone() else {
            self.hover = Some(whole);
            return;
        };
        self.own_looks += 1;
        let (look, widen, frame) = (self.own_looks, self.widen, window.frame);
        let (wx, wy) = ((x - frame.x) as f32, (y - frame.y) as f32);
        app.update(move |_: &mut Host, tx: &mut Tx| {
            tx.elements_at(wx, wy, move |_: &mut Host, stack: Vec<rune::Picked>, _: &mut Tx| {
                let frames: Vec<Frame> = stack
                    .iter()
                    .map(|p| {
                        let [ex, ey, ew, eh] = p.rect();
                        Frame { x: frame.x + f64::from(ex), y: frame.y + f64::from(ey), w: f64::from(ew), h: f64::from(eh) }
                    })
                    .collect();
                let found = choose(&frames, frame, widen).unwrap_or(frame);
                with_handle(|h| {
                    h.update(move |st: &mut Pick, _: &mut Tx| {
                        if st.open && st.own_looks == look {
                            st.hover = Some(Target { frame: found, ..whole });
                        }
                    });
                });
            });
        });
    }

    /// The area being drawn, in global points.
    fn drawn(&self) -> Option<Frame> {
        let ((ax, ay), (bx, by)) = self.drag?;
        if (bx - ax).abs() < DRAG_MIN && (by - ay).abs() < DRAG_MIN {
            return None;
        }
        Some(Frame {
            x: self.display.x + f64::from(ax.min(bx)),
            y: self.display.y + f64::from(ay.min(by)),
            w: f64::from((bx - ax).abs()),
            h: f64::from((by - ay).abs()),
        })
    }

    /// Takes what is framed or drawn, closes the layer, and hands it to the ask panel; its picture and words are read
    /// off the window's thread.
    fn take(&mut self, target: Target) {
        let display = self.display;
        let shot = self.shot.clone();
        let app = self.app.clone();
        self.close();
        let Some(app) = app else { return };
        let picked = Picked { target: target.clone(), display };
        app.update(move |s: &mut Host, _| crate::screen_ask::picked(s, picked));
        std::thread::spawn(move || {
            let picture = shot.and_then(|px| cut(&px, display, target.frame));
            let words = match (target.pid, target.element) {
                (Some(pid), Some(((x, y), steps))) => read_words(pid, x, y, steps),
                _ => None,
            };
            app.update(move |s: &mut Host, _| crate::screen_ask::read(s, picture, words));
        });
    }
}

/// The element of app `pid` at the point, taken up to the thing the person points at, and then `widen` steps more:
/// its frame, and how many steps up it is. A line of text, a picture or anything too small to mean much goes to what
/// holds it, but not to a holder that fills most of the `window`; each step of `widen` goes to the next holder that
/// is larger, short of the window.
fn climb(pid: i32, x: f64, y: f64, widen: usize, window: Frame) -> Option<(Frame, usize)> {
    let area = |f: Frame| f.w * f.h;
    let big = area(window) * BIG;
    let mut el = native::element_at(pid, x, y)?;
    let mut frame = el.frame()?;
    let mut steps = 0;
    while steps < CLIMB_MAX && !el.is_window() {
        let small = frame.w < MIN_W || frame.h < MIN_H;
        let part = el.role().is_some_and(|r| PARTS.contains(&r.as_str()));
        if !small && !part {
            break;
        }
        let Some(up) = el.parent() else { break };
        let Some(f) = up.frame() else { break };
        if !small && area(f) > big {
            break;
        }
        (el, frame, steps) = (up, f, steps + 1);
    }
    for _ in 0..widen {
        let mut next = None;
        let (mut at, mut n) = (el.parent(), steps + 1);
        while let Some(up) = at {
            if up.is_window() || n > CLIMB_MAX {
                break;
            }
            let Some(f) = up.frame() else { break };
            if area(f) > area(frame) + 1.0 {
                next = Some((up, f, n));
                break;
            }
            (at, n) = (up.parent(), n + 1);
        }
        let Some(found) = next else { break };
        (el, frame, steps) = found;
    }
    Some((frame, steps))
}

/// Of the elements drawn at a point of the app's own `window`, the topmost first, the one the person points at, and
/// then `widen` steps more, by the rules `climb` follows for other apps: the first that is not too small, and each
/// step the next that is larger, short of the whole window.
fn choose(stack: &[Frame], window: Frame, widen: usize) -> Option<Frame> {
    let area = |f: &Frame| f.w * f.h;
    let whole = area(&window) * 0.97;
    let mut frames: Vec<Frame> = stack.iter().filter_map(|f| clip(*f, window)).filter(|f| area(f) < whole).collect();
    frames.dedup_by(|a, b| (a.x - b.x).abs() < 1.0 && (a.y - b.y).abs() < 1.0 && (a.w - b.w).abs() < 1.0 && (a.h - b.h).abs() < 1.0);
    let mut at = frames.iter().position(|f| f.w >= MIN_W && f.h >= MIN_H)?;
    for _ in 0..widen {
        let now = area(frames.get(at)?);
        let Some(next) = frames.iter().skip(at + 1).position(|f| area(f) > now + 1.0) else { break };
        at += 1 + next;
    }
    frames.get(at).copied()
}

/// The words of the element `steps` up from the one at the point.
fn read_words(pid: i32, x: f64, y: f64, steps: usize) -> Option<String> {
    let mut el = native::element_at(pid, x, y)?;
    for _ in 0..steps {
        el = el.parent()?;
    }
    let words = el.text();
    (!words.trim().is_empty()).then_some(words)
}

/// The part of `a` inside `b`.
pub fn clip(a: Frame, b: Frame) -> Option<Frame> {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let r = (a.x + a.w).min(b.x + b.w);
    let bottom = (a.y + a.h).min(b.y + b.h);
    (r > x && bottom > y).then_some(Frame { x, y, w: r - x, h: bottom - y })
}

/// The pixels of a picture of `display` that show `frame`: `(x, y, width, height)`.
pub fn pixels_of(frame: Frame, display: Frame, picture: (u32, u32)) -> Option<(u32, u32, u32, u32)> {
    let inside = clip(frame, display)?;
    if display.w <= 0.0 || display.h <= 0.0 {
        return None;
    }
    let sx = f64::from(picture.0) / display.w;
    let sy = f64::from(picture.1) / display.h;
    let x = ((inside.x - display.x) * sx).floor().max(0.0) as u32;
    let y = ((inside.y - display.y) * sy).floor().max(0.0) as u32;
    let r = (((inside.x + inside.w - display.x) * sx).ceil() as u32).min(picture.0);
    let b = (((inside.y + inside.h - display.y) * sy).ceil() as u32).min(picture.1);
    (r > x && b > y).then_some((x, y, r - x, b - y))
}

/// The size a picture of `w` by `h` is sent at: as it is, or smaller so its longest side is [`PICTURE_MAX`].
pub fn sent_size(w: u32, h: u32) -> (u32, u32) {
    let long = w.max(h);
    if long <= PICTURE_MAX {
        return (w, h);
    }
    let k = f64::from(PICTURE_MAX) / f64::from(long);
    (((f64::from(w) * k).round() as u32).max(1), ((f64::from(h) * k).round() as u32).max(1))
}

/// `frame` cut out of the display's picture, as a JPEG to send.
fn cut(px: &image::RgbaImage, display: Frame, frame: Frame) -> Option<opencode_kit::model::Attachment> {
    let (x, y, w, h) = pixels_of(frame, display, px.dimensions())?;
    let part = image::imageops::crop_imm(px, x, y, w, h).to_image();
    let (sw, sh) = sent_size(w, h);
    let part = if (sw, sh) == (w, h) { part } else { image::imageops::resize(&part, sw, sh, image::imageops::FilterType::Triangle) };
    let rgb = image::DynamicImage::ImageRgba8(part).to_rgb8();
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 88).encode_image(&rgb).ok()?;
    Some(opencode_kit::model::Attachment { mime: "image/jpeg".into(), name: t!("screen_ask_picture_name").to_owned(), bytes: bytes.into(), media: None })
}

fn poll(st: &mut Pick, now: f64, tx: &mut Tx) -> bool {
    if !st.open {
        return false;
    }
    let opened = *st.opened_at.get_or_insert(now);
    if now - opened >= OPEN_MAX {
        st.close();
        return true;
    }
    tx.wake_at(opened + OPEN_MAX);
    if !st.looked_again {
        if now - opened >= LOOK_AGAIN {
            st.looked_again = true;
            st.moved = true;
        } else {
            tx.wake_at(opened + LOOK_AGAIN);
        }
    }
    if !st.moved || st.drag.is_some() {
        return false;
    }
    if now - st.looked_at < LOOK_EVERY {
        tx.wake_at(st.looked_at + LOOK_EVERY);
        return false;
    }
    st.looked_at = now;
    st.moved = false;
    let before = st.hover.clone();
    st.look();
    st.hover != before
}

fn on_key(st: &mut Pick, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if !st.open {
        return false;
    }
    match ev.key {
        Key::Escape => st.close(),
        Key::Up => {
            st.widen += 1;
            st.moved = true;
            tx.request_poll();
        }
        Key::Down => {
            st.widen = st.widen.saturating_sub(1);
            st.moved = true;
            tx.request_poll();
        }
        Key::Enter => {
            if let Some(target) = st.hover.clone() {
                st.take(target);
            }
        }
        _ => return false,
    }
    tx.instant();
    true
}

// ---- Drawing ------------------------------------------------------------------------------------------------------

fn style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight)
}

fn white(a: f32) -> Color {
    Color::WHITE.alpha(a)
}

/// A frame drawn over the screen at the global rectangle `f`.
fn outline(st: &Pick, key: &str, f: Frame, label: Option<String>) -> El {
    let (x, y) = ((f.x - st.display.x) as f32, (f.y - st.display.y) as f32);
    let (w, h) = (f.w as f32, f.h as f32);
    let accent = crate::shell::hex("#3b82f6");
    let mut out = el().key(key.to_owned()).absolute(x, y).w(w).h(h).radius(6.0).border(2.0, accent).fill(accent.alpha(0.12));
    if let Some(label) = label.filter(|l| !l.is_empty()) {
        // The app's name sits on the frame's top edge, inside it when the frame starts at the top of the screen.
        let top = if y >= 24.0 { -24.0 } else { 4.0 };
        out = out.child(
            el().absolute(0.0, top)
                .px(8.0)
                .py(3.0)
                .radius(6.0)
                .fill(accent)
                .child(text(label).font(style(12.0, 600.0)).color(Color::WHITE).truncate()),
        );
    }
    out
}

/// A short line beside the pointer saying what a press does.
fn hint(st: &Pick) -> Option<El> {
    let (x, y) = st.pointer?;
    let words = if st.readable { t!("screen_pick_hint") } else { t!("screen_pick_hint_windows") };
    Some(
        el().key("screen-pick-hint")
            .absolute(x + 18.0, y + 22.0)
            .px(10.0)
            .py(6.0)
            .radius(8.0)
            .fill(Color::BLACK.alpha(0.82))
            .border(1.0, white(0.14))
            .child(text(words).font(style(12.0, 500.0)).color(white(0.95))),
    )
}

fn view(st: &Pick, _: &mut Cx<Pick>) -> El {
    let mut root = el()
        .key("screen-pick")
        .w_full()
        .h_full()
        .hit()
        // Nearly clear: the screen stays as it is, and a fill keeps every point of the layer taking the pointer.
        .fill(Color::BLACK.alpha(0.01))
        .cursor(Cursor::Crosshair)
        .on_pointer_move_local(|st: &mut Pick, p, tx: &mut Tx| {
            st.pointer = Some((p.x, p.y));
            st.moved = true;
            tx.request_poll();
        })
        .on_drag(|st: &mut Pick, d: &mut Drag, tx: &mut Tx| {
            match d.phase {
                Phase::Down => st.drag = Some(((d.x, d.y), (d.x, d.y))),
                Phase::Move => {
                    if let Some((start, _)) = st.drag {
                        st.drag = Some((start, (d.x, d.y)));
                    }
                }
                Phase::Up => {
                    if d.escaped() {
                        st.close();
                    } else if !d.cancelled() {
                        let drawn = st.drawn();
                        st.drag = None;
                        let target = match drawn {
                            Some(frame) => {
                                let app = st.window_at(frame.x + frame.w / 2.0, frame.y + frame.h / 2.0).map(|w| (w.pid, w.app.clone()));
                                Some(Target { frame, pid: app.as_ref().map(|a| a.0), app: app.map(|a| a.1), element: None })
                            }
                            None => st.hover.clone(),
                        };
                        if let Some(target) = target {
                            st.take(target);
                        }
                    } else {
                        st.drag = None;
                    }
                }
            }
            tx.instant();
        })
        .on_secondary_press(|st: &mut Pick, _, tx: &mut Tx| {
            st.close();
            tx.instant();
        });
    if !st.open {
        return root;
    }
    match st.drawn() {
        Some(frame) => root = root.child(outline(st, "screen-pick-drawn", frame, None)),
        None => {
            if let Some(h) = &st.hover {
                root = root.child(outline(st, "screen-pick-frame", h.frame, h.app.clone()));
            }
        }
    }
    root.children(hint(st))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(x: f64, y: f64, w: f64, h: f64) -> Frame {
        Frame { x, y, w, h }
    }

    #[test]
    fn what_is_picked_is_cut_from_the_display_picture_at_its_pixels() {
        // A display right of the main one, its picture at twice its points.
        let display = f(1440.0, 0.0, 1000.0, 500.0);
        assert_eq!(pixels_of(f(1540.0, 50.0, 200.0, 100.0), display, (2000, 1000)), Some((200, 100, 400, 200)));
        // Partly off the display: only the part on it.
        assert_eq!(pixels_of(f(2340.0, 450.0, 400.0, 400.0), display, (2000, 1000)), Some((1800, 900, 200, 100)));
        // Off the display altogether: nothing.
        assert_eq!(pixels_of(f(0.0, 0.0, 100.0, 100.0), display, (2000, 1000)), None);
    }

    #[test]
    fn a_large_picture_is_sent_smaller_and_a_small_one_as_it_is() {
        assert_eq!(sent_size(1200, 800), (1200, 800));
        assert_eq!(sent_size(5120, 2880), (2048, 1152));
        assert_eq!(sent_size(1000, 4096), (500, 2048));
    }

    #[test]
    fn a_short_drag_is_a_press_and_a_longer_one_draws_an_area() {
        let mut st = Pick::new(None);
        st.display = f(100.0, 0.0, 800.0, 600.0);
        st.drag = Some(((10.0, 10.0), (13.0, 12.0)));
        assert_eq!(st.drawn(), None);
        st.drag = Some(((50.0, 80.0), (10.0, 20.0)));
        assert_eq!(st.drawn(), Some(f(110.0, 20.0, 40.0, 60.0)));
    }

    #[test]
    fn an_element_is_framed_only_where_it_is_inside_its_window() {
        assert_eq!(clip(f(0.0, 0.0, 100.0, 100.0), f(50.0, 50.0, 100.0, 100.0)), Some(f(50.0, 50.0, 50.0, 50.0)));
        assert_eq!(clip(f(0.0, 0.0, 10.0, 10.0), f(50.0, 50.0, 100.0, 100.0)), None);
    }

    #[test]
    fn the_frontmost_window_under_the_pointer_is_the_one_framed() {
        let mut st = Pick::new(None);
        st.display = f(0.0, 0.0, 1000.0, 800.0);
        st.windows = vec![
            Window { pid: 2, frame: f(100.0, 100.0, 200.0, 200.0), app: "Front".into(), own: false },
            Window { pid: 3, frame: f(0.0, 0.0, 1000.0, 800.0), app: "Back".into(), own: false },
        ];
        st.pointer = Some((150.0, 150.0));
        st.look();
        assert_eq!(st.hover.as_ref().and_then(|h| h.app.as_deref()), Some("Front"));
        st.pointer = Some((500.0, 500.0));
        st.look();
        assert_eq!(st.hover.as_ref().map(|h| h.frame), Some(f(0.0, 0.0, 1000.0, 800.0)));
    }

    #[test]
    fn in_the_apps_own_window_the_frame_goes_past_lines_of_text_and_stops_short_of_the_window() {
        let f = |x: f64, y: f64, w: f64, h: f64| Frame { x, y, w, h };
        let window = f(0.0, 0.0, 1000.0, 800.0);
        let stack = [
            f(40.0, 100.0, 60.0, 16.0),   // a word
            f(30.0, 90.0, 400.0, 18.0),   // its line: too short
            f(20.0, 80.0, 420.0, 120.0),  // the message
            f(20.0, 80.0, 420.0, 120.0),  // a wrapper the same size
            f(0.0, 60.0, 700.0, 600.0),   // the talk
            f(0.0, 0.0, 1000.0, 800.0),   // the window
        ];
        assert_eq!(choose(&stack, window, 0), Some(f(20.0, 80.0, 420.0, 120.0)));
        assert_eq!(choose(&stack, window, 1), Some(f(0.0, 60.0, 700.0, 600.0)));
        assert_eq!(choose(&stack, window, 5), Some(f(0.0, 60.0, 700.0, 600.0)));
        assert_eq!(choose(&[f(0.0, 0.0, 1000.0, 800.0)], window, 0), None);
    }
}