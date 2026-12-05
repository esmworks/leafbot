//! The pages the list's bottom bar opens: the day (what waits for the person, what their bots did, how their
//! routines ran), and the ones this server does not have yet, which say so plainly.

use protocol::{CardSpec, RoutineRun, RunStatus, Today};
use rune::tok::type_;
use rune::{El, TextStyle, Tx, col, el, row, spacer, text};
use session_view::palette::Pal;

use crate::botpage::{page, round, section_title};
use crate::panels::{self, Loaded, Screen};
use crate::{Host, shell};

/// The pages of the bottom bar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Today,
    Tasks,
    Meetings,
    Boards,
    Apps,
    Discover,
}

impl Tool {
    pub const ALL: [Tool; 6] = [Tool::Today, Tool::Tasks, Tool::Meetings, Tool::Boards, Tool::Apps, Tool::Discover];

    pub fn name(self) -> &'static str {
        match self {
            Tool::Today => "Bugün",
            Tool::Tasks => "Görevler",
            Tool::Meetings => "Toplantılar",
            Tool::Boards => "Panolar",
            Tool::Apps => "Uygulamalar",
            Tool::Discover => "Keşfet",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Tool::Today => "today",
            Tool::Tasks => "tasks",
            Tool::Meetings => "meetings",
            Tool::Boards => "boards",
            Tool::Apps => "apps",
            Tool::Discover => "discover",
        }
    }
}

/// The local midnight before `now`, in Unix milliseconds: the day starts there for the person, whatever clock the
/// server keeps.
pub fn midnight(now: i64) -> i64 {
    let t = rune::LocalTime::at(now);
    now - ((t.hour * 3600 + t.minute * 60 + t.second) as i64) * 1000 - now.rem_euclid(1000)
}

impl Host {
    /// Opens one of the bottom bar's pages; the day is read again each time it opens.
    pub(crate) fn open_tool(&mut self, tool: Tool) {
        self.mark_seen();
        self.said = None;
        self.chats_menu = false;
        self.model_menu = None;
        self.account_menu = false;
        self.screen = Screen::Tool(tool);
        match tool {
            Tool::Today => self.ask_today(),
            Tool::Discover => self.ask_catalog(),
            Tool::Tasks => {
                self.board.read = false;
                self.ask_tasks();
            }
            Tool::Meetings => {
                self.meetings.read = false;
                self.ask_meetings();
            }
            Tool::Boards => {
                self.dashboards.read = false;
                self.ask_dashboards();
            }
            _ => {}
        }
        self.rebuild();
    }

    pub(crate) fn ask_today(&self) {
        let api = self.api.clone();
        let since = midnight(self.now_ms);
        self.job(async move { Ok(Loaded::Today(api.today(since).await?)) });
    }

    pub(crate) fn leave_tool(&mut self) {
        self.said = None;
        self.screen = Screen::Chat;
        self.rebuild();
    }
}

/// Whether the page has what it shows.
pub(crate) fn read(s: &Host) -> bool {
    match s.screen {
        Screen::Tool(Tool::Today) => s.today.is_some(),
        Screen::Tool(Tool::Discover) => s.discover.catalog.is_some(),
        Screen::Tool(Tool::Tasks) => s.board.read,
        Screen::Tool(Tool::Meetings) => crate::meetings::read(s),
        Screen::Tool(Tool::Boards) => s.dashboards.read,
        _ => true,
    }
}

pub fn view(s: &Host, p: &Pal, tool: Tool) -> El {
    let header = row()
        .key("tool-page-header")
        .w_full()
        .h(shell::TOP_ROW)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border_muted)
        .window_drag()
        .child(round(p, "tool-back", &shell::CHEVRON_LEFT, "Geri").on_press(|s: &mut Host| s.leave_tool()))
        .child(text(tool.name()).font(TextStyle::new(16.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0).grow(1.0));
    if tool == Tool::Tasks {
        return crate::board::view(s, p, header);
    }
    if tool == Tool::Meetings {
        return crate::meetings::view(s, p, header);
    }
    if tool == Tool::Boards {
        return crate::dashboards::view(s, p, header);
    }
    let sections = match tool {
        Tool::Today => day(s, p),
        Tool::Tasks | Tool::Meetings | Tool::Boards => vec![],
        Tool::Apps => missing(p, "Uygulamalar bu sunucuda henüz yok.", "Botların yaptığı küçük uygulamaları kaydedip buradan açmak için önce sunucunun onları saklayıp gösterebilmesi gerekiyor."),
        Tool::Discover => crate::discover::view(s, p),
    };
    page(s, p, header, sections)
}

fn missing(p: &Pal, title: &str, words: &str) -> Vec<El> {
    vec![
        col()
            .key("tool-missing")
            .w_full()
            .px(20.0)
            .py(18.0)
            .gap(6.0)
            .radius(16.0)
            .border(1.0, p.border_muted)
            .child(text(title.to_owned()).font(TextStyle::new(15.0, 600.0)).color(p.text).wrap())
            .child(text(words.to_owned()).color(p.muted).wrap()),
    ]
}

fn day(s: &Host, p: &Pal) -> Vec<El> {
    let Some(d) = &s.today else {
        return vec![panels::faint(p, "Okunuyor…")];
    };
    let mut out = vec![summary(s, p, d)];
    out.push(section_title(p, "today-waiting-title", "Seni bekleyenler"));
    out.push(waiting(s, p, d));
    out.push(section_title(p, "today-bots-title", "Botların yaptıkları"));
    out.push(bots(s, p, d));
    out.push(section_title(p, "today-runs-title", "Rutinler"));
    out.push(runs(s, p, d));
    if let Some(week) = week(p, d) {
        out.push(section_title(p, "today-week-title", "Son 7 gün"));
        out.push(week);
    }
    out
}

/// The last seven days, only what was not none; nothing at all when everything was.
fn week(p: &Pal, d: &Today) -> Option<El> {
    let w = &d.week;
    let mut lines: Vec<(String, String, Option<crate::panels::Tab>)> = vec![];
    if w.turns > 0 {
        lines.push(("week-turns".into(), format!("Botların {} kez çalıştı", w.turns), None));
    }
    if w.runs_done > 0 {
        lines.push(("week-runs-done".into(), format!("{} rutin çalışması tamamlandı", w.runs_done), Some(crate::panels::Tab::Routines)));
    }
    if w.runs_failed > 0 {
        lines.push(("week-runs-failed".into(), format!("{} rutin çalışması başarısız oldu", w.runs_failed), Some(crate::panels::Tab::Routines)));
    }
    if w.cost_usd > 0.0 {
        lines.push(("week-cost".into(), format!("{} harcandı", crate::usage::dollars(w.cost_usd)), Some(crate::panels::Tab::Usage)));
    }
    if lines.is_empty() {
        return None;
    }
    let mut b = boxed("today-week", p);
    for (key, words, tab) in lines {
        let mut line = panels::line(key).child(text(words).color(p.text)).child(spacer());
        if let Some(tab) = tab {
            line = line.role("button").label("Ayarlarda aç").radius(12.0).hover(p.layer2).on_press(move |s: &mut Host| {
                s.open_settings();
                s.open_tab(tab);
            });
        }
        b = b.child(line);
    }
    Some(b)
}

fn summary(s: &Host, p: &Pal, d: &Today) -> El {
    let turns: u32 = d.bots.iter().map(|b| b.turns).sum();
    let mut parts = vec![];
    if !d.waiting.is_empty() {
        parts.push(format!("{} soru seni bekliyor", d.waiting.len()));
    }
    if turns > 0 {
        parts.push(format!("botların {turns} kez çalıştı"));
    }
    if !d.runs.is_empty() {
        parts.push(format!("{} rutin çalıştı", d.runs.len()));
    }
    if d.cost_usd > 0.0 {
        parts.push(format!("{} harcandı", crate::usage::dollars(d.cost_usd)));
    }
    let words = if parts.is_empty() { "Bugün henüz bir şey olmadı.".to_owned() } else { format!("Bugün {}.", parts.join(", ")) };
    let t = rune::LocalTime::at(s.now_ms);
    const MONTHS: [&str; 12] = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
    col()
        .key("today-summary")
        .w_full()
        .gap(4.0)
        .child(text(format!("{} {}", t.day, MONTHS[(t.month as usize).clamp(1, 12) - 1])).font(type_::LABEL).color(p.muted))
        .child(text(words).font(TextStyle::new(15.0, 500.0)).color(p.text).wrap())
}

fn boxed(key: &str, p: &Pal) -> El {
    col().key(key.to_owned()).w_full().px(16.0).py(8.0).radius(16.0).fill(shell::soft(p))
}

fn empty(p: &Pal, key: &str, words: &str) -> El {
    panels::line(key.to_owned()).child(panels::faint(p, words))
}

fn bot_name(s: &Host, bot: &str) -> String {
    s.store.bots().iter().find(|b| b.id == bot).map(|b| b.name.clone()).unwrap_or_else(|| "Silinmiş bot".into())
}

/// What a card asks, in one line.
fn asks(spec: &CardSpec) -> String {
    match spec {
        CardSpec::Question { questions } => questions.first().map(|q| q.question.clone()).unwrap_or_default(),
        CardSpec::Form { title, .. } => title.clone(),
        _ => String::new(),
    }
}

/// A row that opens a chat.
fn opens(key: String, chat: String, p: &Pal) -> El {
    panels::line(key)
        .role("button")
        .label("Sohbette aç")
        .radius(12.0)
        .hover(p.layer2)
        .on_press_tx(move |s: &mut Host, _: &mut Tx| s.select(&chat))
}

fn words(p: &Pal, first: String, second: Option<String>, alarm: bool) -> El {
    col()
        .key("row-words")
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .child(text(first).font(TextStyle::new(14.0, 500.0)).color(if alarm { shell::hex("#ef4444") } else { p.text }).truncate())
        .children(second.map(|w| text(w).font(type_::LABEL).color(p.muted).truncate()))
}

fn waiting(s: &Host, p: &Pal, d: &Today) -> El {
    let mut b = boxed("today-waiting", p);
    let routines = s.store.routines();
    let failing: Vec<_> = d.failing.iter().filter_map(|id| routines.iter().find(|r| &r.id == id)).collect();
    if d.waiting.is_empty() && failing.is_empty() {
        return b.child(empty(p, "waiting-none", "Seni bekleyen bir şey yok."));
    }
    for card in &d.waiting {
        let face = s.store.bots().iter().find(|x| x.id == card.bot).map(|bot| shell::avatar(bot, 28.0));
        let asked = asks(&card.spec);
        b = b.child(
            opens(format!("waiting-{}", card.id), card.chat.clone(), p)
                .children(face)
                .child(words(p, format!("{} soruyor", bot_name(s, &card.bot)), Some(asked).filter(|a| !a.is_empty()), false))
                .child(text("Yanıtla").font(type_::LABEL).color(p.muted)),
        );
    }
    for r in failing {
        let (id, bot) = (r.id.clone(), r.bot.clone());
        b = b.child(
            panels::line(format!("failing-{}", r.id))
                .role("button")
                .label("Rutini aç")
                .radius(12.0)
                .hover(p.layer2)
                .child(words(p, format!("{} son çalışmasında başarısız oldu", r.name), Some(bot_name(s, &r.bot)), true))
                .child(spacer())
                .on_press(move |s: &mut Host| s.open_routine(Some(&id), &bot)),
        );
    }
    b
}

fn bots(s: &Host, p: &Pal, d: &Today) -> El {
    let mut b = boxed("today-bots", p);
    if d.bots.is_empty() {
        return b.child(empty(p, "bots-none", "Bugün henüz hiçbir bot çalışmadı."));
    }
    for day in &d.bots {
        let face = s.store.bots().iter().find(|x| x.id == day.bot).map(|bot| shell::avatar(bot, 28.0));
        let detail = (day.failed > 0).then(|| format!("{} tanesi hatayla bitti", day.failed));
        let bot = day.bot.clone();
        b = b.child(
            panels::line(format!("bot-day-{}", day.bot))
                .role("button")
                .label("Botun sohbetini aç")
                .radius(12.0)
                .hover(p.layer2)
                .children(face)
                .child(words(p, bot_name(s, &day.bot), detail, false))
                .child(text(if day.cost_usd > 0.0 { format!("{} iş · {}", day.turns, crate::usage::dollars(day.cost_usd)) } else { format!("{} iş", day.turns) }).font(type_::LABEL).color(p.muted))
                .on_press(move |s: &mut Host| s.open_bot_chat(&bot)),
        );
    }
    b
}

fn status_words(r: &RoutineRun) -> &'static str {
    match r.status {
        RunStatus::Running => "çalışıyor",
        RunStatus::Done => "tamamlandı",
        RunStatus::Failed => "başarısız",
        RunStatus::Stopped => "durduruldu",
        RunStatus::Skipped => "atlandı",
        RunStatus::Unknown => "bilinmiyor",
    }
}

fn runs(s: &Host, p: &Pal, d: &Today) -> El {
    let mut b = boxed("today-runs", p);
    if d.runs.is_empty() {
        return b.child(empty(p, "runs-none", "Bugün hiçbir rutin çalışmadı."));
    }
    let routines = s.store.routines();
    for run in &d.runs {
        let Some(r) = routines.iter().find(|r| r.id == run.routine) else { continue };
        let t = rune::LocalTime::at(run.started_at);
        let failed = run.status == RunStatus::Failed;
        let detail = format!("{:02}:{:02} · {} · {}", t.hour, t.minute, bot_name(s, &r.bot), status_words(run));
        b = b.child(
            opens(format!("today-run-{}", run.id), r.chat.clone(), p)
                .child(words(p, r.name.clone(), Some(detail), failed))
                .child(el()),
        );
    }
    b
}
