//! A routine's page: its name, what it does, when it runs, and its latest runs. A new routine starts here too,
//! from the bot's panel. Only what the person changed is sent, so a schedule this app cannot write survives a save.

use protocol::{Routine, RoutineRun, RunStatus, Schedule};
use rune::tok::type_;
use rune::{El, TextEdit, TextStyle, Tx, col, el, row, spacer, text};
use rune_kit::{Select, SelectAppearance};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::{input, labelled, page, round, section_title};
use crate::panels::{self, Loaded, Screen};
use crate::ui::{self, Ask, YesFor};
use crate::{Host, shell};

/// The schedules the server runs, in the order the menu lists them.
const KINDS: [&str; 7] =
    ["Her gün", "Hafta içi", "Haftanın günleri", "Her ay", "Her saat", "Belirli aralıkla", "Cron ifadesi"];

/// Monday first, as a week is read here; the number is cron's (0 is Sunday), as the server keeps it.
const DAYS: [(&str, u8); 7] = [("Pzt", 1), ("Sal", 2), ("Çar", 3), ("Per", 4), ("Cum", 5), ("Cmt", 6), ("Paz", 0)];

/// The page as it is being written.
#[derive(Default)]
pub struct RoutinePage {
    pub bot: String,
    /// The routine as the server last gave it; none while it is new.
    pub saved: Option<Routine>,
    pub name: TextEdit,
    pub prompt: TextEdit,
    /// An index into `KINDS`; none for a schedule this app cannot write.
    pub kind: Option<usize>,
    pub time: TextEdit,
    pub minute: TextEdit,
    pub every: TextEdit,
    pub expr: TextEdit,
    pub month_day: TextEdit,
    pub days: Vec<u8>,
    pub kind_open: bool,
    pub runs: Option<Vec<RoutineRun>>,
    pub busy: bool,
    /// Where the back arrow goes.
    pub back: Screen,
}

impl RoutinePage {
    fn blank(bot: &str, back: Screen) -> RoutinePage {
        RoutinePage {
            bot: bot.to_owned(),
            kind: Some(0),
            time: TextEdit::new("09:00"),
            minute: TextEdit::new("0"),
            every: TextEdit::new("60"),
            expr: TextEdit::new("0 9 * * 1-5"),
            month_day: TextEdit::new("1"),
            days: vec![1],
            back,
            ..Default::default()
        }
    }

    fn of(r: &Routine, back: Screen) -> RoutinePage {
        let mut f = RoutinePage::blank(&r.bot, back);
        f.name = TextEdit::new(&r.name);
        f.prompt = TextEdit::new(&r.prompt);
        f.kind = match &r.schedule {
            Schedule::Daily { time } => {
                f.time = TextEdit::new(time);
                Some(0)
            }
            Schedule::Weekdays { time } => {
                f.time = TextEdit::new(time);
                Some(1)
            }
            Schedule::Weekly { days, time } => {
                f.time = TextEdit::new(time);
                f.days = days.clone();
                Some(2)
            }
            Schedule::Monthly { day, time } => {
                f.time = TextEdit::new(time);
                f.month_day = TextEdit::new(&day.to_string());
                Some(3)
            }
            Schedule::Hourly { minute } => {
                f.minute = TextEdit::new(&minute.to_string());
                Some(4)
            }
            Schedule::Interval { minutes } => {
                f.every = TextEdit::new(&minutes.to_string());
                Some(5)
            }
            Schedule::Cron { expr } => {
                f.expr = TextEdit::new(expr);
                Some(6)
            }
            Schedule::Unknown => None,
        };
        f.saved = Some(r.clone());
        f
    }

    /// The schedule as written, or why it cannot be one. None keeps a schedule this app cannot write.
    fn schedule(&self) -> Result<Option<Schedule>, String> {
        let Some(kind) = self.kind else { return Ok(None) };
        let time = || -> Result<String, String> {
            let t = self.time.text.trim();
            let ok = t.split_once(':').is_some_and(|(h, m)| {
                h.len() == 2
                    && m.len() == 2
                    && h.parse::<u8>().is_ok_and(|h| h < 24)
                    && m.parse::<u8>().is_ok_and(|m| m < 60)
            });
            if ok { Ok(t.to_owned()) } else { Err("Saati SS:DD biçiminde yazın, örneğin 09:00.".into()) }
        };
        let number = |e: &TextEdit, range: std::ops::RangeInclusive<u32>, why: &str| -> Result<u32, String> {
            e.text.trim().parse::<u32>().ok().filter(|n| range.contains(n)).ok_or_else(|| why.to_owned())
        };
        Ok(Some(match kind {
            0 => Schedule::Daily { time: time()? },
            1 => Schedule::Weekdays { time: time()? },
            2 => {
                if self.days.is_empty() {
                    return Err("En az bir gün seçin.".into());
                }
                let mut days = self.days.clone();
                days.sort_unstable();
                Schedule::Weekly { days, time: time()? }
            }
            3 => Schedule::Monthly {
                day: number(&self.month_day, 1..=31, "Ayın günü 1 ile 31 arasında olmalı.")? as u8,
                time: time()?,
            },
            4 => Schedule::Hourly { minute: number(&self.minute, 0..=59, "Dakika 0 ile 59 arasında olmalı.")? as u8 },
            5 => Schedule::Interval {
                minutes: number(&self.every, 5..=7 * 24 * 60, "Aralık 5 dakika ile 7 gün arasında olmalı.")?,
            },
            _ => {
                let expr = self.expr.text.split_whitespace().collect::<Vec<_>>().join(" ");
                if expr.split(' ').count() != 5 {
                    return Err("Cron ifadesi beş alandan oluşur: dakika saat gün ay haftagünü.".into());
                }
                Schedule::Cron { expr }
            }
        }))
    }

    /// What a save would change: only the fields that differ from the saved routine.
    fn change(&self) -> Result<protocol::EditRoutine, String> {
        let saved = self.saved.as_ref();
        let (name, prompt) = (self.name.text.trim(), self.prompt.text.trim());
        let schedule = self.schedule()?;
        Ok(protocol::EditRoutine {
            name: Some(name.to_owned()).filter(|n| saved.is_none_or(|r| r.name != *n)),
            prompt: Some(prompt.to_owned()).filter(|n| saved.is_none_or(|r| r.prompt != *n)),
            schedule: schedule.filter(|x| saved.is_none_or(|r| r.schedule != *x)),
            ..Default::default()
        })
    }

    fn dirty(&self) -> bool {
        match &self.saved {
            None => !self.name.text.trim().is_empty() || !self.prompt.text.trim().is_empty(),
            Some(_) => self.change().map_or(true, |c| c.name.is_some() || c.prompt.is_some() || c.schedule.is_some()),
        }
    }
}

impl Host {
    /// Opens a routine's page, or a new routine's for `bot`.
    pub(crate) fn open_routine(&mut self, routine: Option<&str>, bot: &str) {
        self.mark_seen();
        self.said = None;
        self.chats_menu = false;
        self.model_menu = None;
        let back = self.screen.clone();
        let back = if matches!(back, Screen::Routine) { Screen::Chat } else { back };
        let found = routine.and_then(|id| self.store.routines().iter().find(|r| r.id == id));
        self.routine_page = match found {
            Some(r) => RoutinePage::of(r, back),
            None => RoutinePage::blank(bot, back),
        };
        self.screen = Screen::Routine;
        if let Some(id) = routine.map(str::to_owned) {
            let api = self.api.clone();
            self.job(async move { Ok(Loaded::Runs(id.clone(), api.routine_runs(&id).await?.runs)) });
        }
    }

    pub(crate) fn runs_loaded(&mut self, routine: String, runs: Vec<RoutineRun>) {
        if self.routine_page.saved.as_ref().is_some_and(|r| r.id == routine) {
            self.routine_page.runs = Some(runs);
        }
    }

    /// Back where the page was opened from; unsaved words are asked about first.
    pub(crate) fn leave_routine(&mut self) {
        if self.routine_page.dirty() {
            self.asking = Some(Ask::Yes {
                title: "Değişiklikler kaydedilmedi".into(),
                words: "Kaydedilmemiş değişiklikler kaybolacak. Yine de çıkılsın mı?".into(),
                yes: "Çık",
                then: YesFor::LeaveRoutine,
            });
            return;
        }
        self.left_routine();
    }

    pub(crate) fn left_routine(&mut self) {
        self.said = None;
        self.screen = std::mem::take(&mut self.routine_page.back);
        if let Screen::Bot(id) = self.screen.clone() {
            self.open_bot(&id);
        }
    }

    fn save_routine(&mut self) {
        let f = &self.routine_page;
        if f.name.text.trim().is_empty() || f.prompt.text.trim().is_empty() {
            self.said = Some("Rutinin adını ve ne yapacağını yazın.".into());
            return;
        }
        let change = match f.change() {
            Ok(c) => c,
            Err(why) => {
                self.said = Some(why);
                return;
            }
        };
        let api = self.api.clone();
        self.routine_page.busy = true;
        match self.routine_page.saved.clone() {
            Some(r) => self.job(async move { Ok(Loaded::RoutineSaved(api.edit_routine(&r.id, &change).await?)) }),
            None => {
                let new = protocol::NewRoutine {
                    name: change.name.unwrap_or_default(),
                    prompt: change.prompt.unwrap_or_default(),
                    schedule: change.schedule.unwrap_or(Schedule::Daily { time: "09:00".into() }),
                    timezone: panels::local_zone(),
                    enabled: None,
                };
                let bot = self.routine_page.bot.clone();
                self.job(async move { Ok(Loaded::RoutineSaved(api.new_routine(&bot, &new).await?)) });
            }
        }
    }

    pub(crate) fn routine_saved(&mut self, r: Routine) {
        self.store.apply(protocol::ServerMsg::Routine { rev: 0, routine: Box::new(r.clone()) });
        let back = std::mem::take(&mut self.routine_page.back);
        let runs = self.routine_page.runs.take();
        self.routine_page = RoutinePage::of(&r, back);
        self.routine_page.runs = runs.or(Some(Vec::new()));
        self.said = Some("Kaydedildi.".into());
    }

    fn delete_routine(&mut self) {
        let Some(r) = &self.routine_page.saved else { return };
        self.asking = Some(Ask::Yes {
            title: "Rutini sil".into(),
            words: format!("\"{}\" rutini silinsin mi? Sohbeti kalır.", r.name),
            yes: "Sil",
            then: YesFor::DeleteRoutine(r.id.clone()),
        });
    }

    pub(crate) fn routine_gone(&mut self, id: String) {
        self.store.apply(protocol::ServerMsg::RoutineDeleted { rev: 0, id });
        self.routine_page.saved = None;
        self.routine_page.name = TextEdit::new("");
        self.routine_page.prompt = TextEdit::new("");
        self.left_routine();
        self.say("Rutin silindi", None);
    }
}

pub fn view(s: &Host, p: &Pal) -> El {
    let f = &s.routine_page;
    let gone = f.saved.as_ref().is_some_and(|r| !s.store.routines().iter().any(|x| x.id == r.id));
    let heading = match &f.saved {
        Some(_) => "Rutini düzenle",
        None => "Yeni rutin",
    };
    let header = row()
        .key("routine-page-header")
        .w_full()
        .h(shell::TOP_ROW)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border_muted)
        .window_drag()
        .child(round(p, "routine-back", &shell::CHEVRON_LEFT, "Geri").on_press(|s: &mut Host| s.leave_routine()))
        .child(text(heading).font(TextStyle::new(16.0, 600.0)).color(p.text).truncate().shrink().min_w(0.0).grow(1.0))
        .children(f.saved.is_some().then(|| {
            row()
                .key("routine-delete")
                .role("button")
                .label("Sil")
                .h(36.0)
                .px(12.0)
                .radius(18.0)
                .center_y()
                .hover(shell::soft(p))
                .child(text("Sil").font(TextStyle::new(14.0, 500.0)).color(shell::hex("#ef4444")))
                .on_press(|s: &mut Host| s.delete_routine())
        }))
        .child(
            button(p, "routine-save", "Kaydet", Variant::Submit, None, !f.busy && !gone)
                .on_press(|s: &mut Host| s.save_routine()),
        );
    if gone {
        return page(s, p, header, vec![panels::faint(p, "Bu rutin artık yok.")]);
    }
    let bot = s.store.bots().iter().find(|b| b.id == f.bot).map(|b| b.name.clone()).unwrap_or_default();
    let mut sections = vec![
        panels::faint(p, format!("{bot} botunun rutini; saatleri {} saatine göre.", zone(f))),
        labelled(p, "routine-name", "Ad", None).child(input(
            p,
            "routine-name",
            "Ad",
            "Sabah özeti",
            &f.name,
            false,
            |s| &mut s.routine_page.name,
        )),
        labelled(p, "routine-prompt", "Ne yapsın?", None).child(input(
            p,
            "routine-prompt",
            "Ne yapsın?",
            "Günün takvimini ve önemli e-postaları özetle",
            &f.prompt,
            true,
            |s| &mut s.routine_page.prompt,
        )),
        when(s, p),
    ];
    if f.saved.is_some() {
        sections.push(section_title(p, "t-runs", "Son çalışmalar"));
        sections.push(runs(s, p));
    }
    page(s, p, header, sections)
}

fn zone(f: &RoutinePage) -> String {
    f.saved.as_ref().map_or_else(panels::local_zone, |r| r.timezone.clone())
}

/// "Ne zaman": the kind of schedule, then the fields that kind needs.
fn when(s: &Host, p: &Pal) -> El {
    let f = &s.routine_page;
    let current = f.kind.map(|k| KINDS[k]);
    let select = Select::new("routine-kind", &KINDS)
        .label("Ne zaman")
        .current(current)
        .placeholder("Bu uygulamanın yazamadığı bir zamanlama")
        .appearance(SelectAppearance::Field)
        .width(280.0)
        .menu_width(280.0)
        .open(f.kind_open)
        .on_toggle(|s: &mut Host| s.routine_page.kind_open = !s.routine_page.kind_open)
        .on_close(|s: &mut Host| s.routine_page.kind_open = false)
        .on_choose(|s: &mut Host, chosen: &str, _: &mut Tx| {
            s.routine_page.kind = KINDS.iter().position(|k| *k == chosen);
            s.routine_page.kind_open = false;
        });
    let mut trigger = None;
    ui::mount(p, |k, layer| trigger = Some(select.build(k, layer)));
    let mut out = labelled(p, "routine-when", "Ne zaman", None).children(trigger);
    let time = || {
        labelled(p, "routine-time", "Saat", None).w(140.0).child(input(
            p,
            "routine-time",
            "Saat",
            "SS:DD",
            &f.time,
            false,
            |s| &mut s.routine_page.time,
        ))
    };
    let fields =
        match f.kind {
            None => vec![panels::faint(
                p,
                "Bu rutin bu uygulamanın yazamadığı bir zamanlamayla çalışıyor; kaydetmek onu değiştirmez.",
            )],
            Some(0 | 1) => vec![time()],
            Some(2) => vec![days(p, f), time()],
            Some(3) => vec![
                row()
                    .key("month-and-time")
                    .gap(16.0)
                    .items_start()
                    .child(labelled(p, "routine-month-day", "Ayın günü", None).w(140.0).child(input(
                        p,
                        "routine-month-day",
                        "Ayın günü",
                        "1",
                        &f.month_day,
                        false,
                        |s| &mut s.routine_page.month_day,
                    )))
                    .child(time()),
            ],
            Some(4) => vec![
                labelled(p, "routine-minute", "Dakika", Some("Her saatin bu dakikasında çalışır."))
                    .w(200.0)
                    .child(input(p, "routine-minute", "Dakika", "0", &f.minute, false, |s| &mut s.routine_page.minute)),
            ],
            Some(5) => vec![
                labelled(p, "routine-every", "Kaç dakikada bir", Some("Son çalışmadan bu kadar sonra; en az 5."))
                    .w(240.0)
                    .child(input(p, "routine-every", "Kaç dakikada bir", "60", &f.every, false, |s| {
                        &mut s.routine_page.every
                    })),
            ],
            Some(_) => vec![
                labelled(
                    p,
                    "routine-expr",
                    "İfade",
                    Some("dakika saat gün ay haftagünü; ör. 0 9 * * 1-5 hafta içi her sabah 9'da."),
                )
                .child(input(p, "routine-expr", "İfade", "0 9 * * 1-5", &f.expr, false, |s| &mut s.routine_page.expr)),
            ],
        };
    out = out.children(fields);
    out.gap(12.0)
}

fn days(p: &Pal, f: &RoutinePage) -> El {
    let mut chips = row().key("routine-days").gap(6.0).wrap();
    for (label, n) in DAYS {
        let on = f.days.contains(&n);
        chips = chips.child(
            el().key(format!("day-{n}"))
                .role("checkbox")
                .label(label)
                .h(32.0)
                .px(12.0)
                .radius(16.0)
                .center()
                .fill(if on { p.text } else { shell::soft(p) })
                .child(text(label).font(TextStyle::new(13.0, 500.0)).color(if on { p.bg_base } else { p.text }))
                .on_press(move |s: &mut Host| {
                    let d = &mut s.routine_page.days;
                    if let Some(i) = d.iter().position(|x| *x == n) {
                        d.remove(i);
                    } else {
                        d.push(n);
                    }
                }),
        );
    }
    labelled(p, "routine-weekdays", "Günler", None).child(chips)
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

/// The latest runs, the newest first; a press opens the routine's chat.
fn runs(s: &Host, p: &Pal) -> El {
    let f = &s.routine_page;
    let mut card = col().key("routine-runs").w_full().px(16.0).py(8.0).radius(16.0).fill(shell::soft(p));
    match &f.runs {
        None => return card.child(panels::line("runs-loading".into()).child(panels::faint(p, "Okunuyor…"))),
        Some(list) if list.is_empty() => {
            return card.child(panels::line("runs-none".into()).child(panels::faint(p, "Henüz çalışmadı.")));
        }
        Some(_) => {}
    }
    let chat = f.saved.as_ref().map(|r| r.chat.clone()).unwrap_or_default();
    for r in f.runs.iter().flatten().take(20) {
        let failed = matches!(r.status, RunStatus::Failed);
        let mut words = col().key("run-words").grow(1.0).min_w(0.0).gap(2.0).child(
            text(format!("{} · {}", shell::short_time(r.started_at, s.now_ms), status_words(r)))
                .font(TextStyle::new(14.0, 500.0))
                .color(if failed { shell::hex("#ef4444") } else { p.text }),
        );
        if let Some(reason) = r.reason.as_deref().filter(|w| !w.trim().is_empty()) {
            words = words.child(text(reason.to_owned()).font(type_::LABEL).color(p.muted).wrap());
        }
        let chat = chat.clone();
        card = card.child(
            panels::line(format!("run-{}", r.id))
                .role("button")
                .label("Sohbette aç")
                .radius(12.0)
                .hover(p.layer2)
                .child(words)
                .child(spacer())
                .on_press(move |s: &mut Host| s.select(&chat)),
        );
    }
    card
}

/// `--open routine:<name>` and `routine-new:<bot>`.
pub(crate) fn open_for_snapshot(s: &mut Host, kind: &str, name: &str) -> bool {
    match kind {
        "routine" => {
            let found = s.store.routines().iter().find(|r| r.name == name).map(|r| (r.id.clone(), r.bot.clone()));
            if let Some((id, bot)) = found {
                s.open_routine(Some(&id), &bot);
            }
            true
        }
        "routine-new" => {
            if let Some(bot) = s.store.bots().iter().find(|b| b.name == name).map(|b| b.id.clone()) {
                s.open_routine(None, &bot);
            }
            true
        }
        _ => false,
    }
}

/// Whether the page has what it shows: a saved routine's runs.
pub(crate) fn read(s: &Host) -> bool {
    s.routine_page.saved.is_none() || s.routine_page.runs.is_some()
}

#[cfg(test)]
mod tests {
    use super::RoutinePage;
    use crate::panels::Screen;
    use protocol::{Routine, Schedule};
    use rune::TextEdit;

    fn routine(schedule: Schedule) -> Routine {
        Routine {
            id: "r1".into(),
            bot: "b1".into(),
            chat: "c1".into(),
            name: "Sabah".into(),
            prompt: "Özetle".into(),
            schedule,
            timezone: "Europe/Istanbul".into(),
            enabled: true,
            next_run_at: None,
            last_run_at: None,
        }
    }

    #[test]
    fn opening_and_saving_untouched_sends_nothing_even_for_a_schedule_it_cannot_write() {
        for schedule in [
            Schedule::Weekly { days: vec![0, 3], time: "07:30".into() },
            Schedule::Cron { expr: "0 9 * * 1-5".into() },
            Schedule::Unknown,
        ] {
            let page = RoutinePage::of(&routine(schedule), Screen::Chat);
            let change = page.change().unwrap();
            assert!(change.name.is_none() && change.prompt.is_none() && change.schedule.is_none());
            assert!(!page.dirty());
        }
    }

    #[test]
    fn days_are_sent_in_crons_numbers_with_sunday_as_zero() {
        let mut page = RoutinePage::of(&routine(Schedule::Daily { time: "09:00".into() }), Screen::Chat);
        page.kind = Some(2);
        page.days = vec![0, 1];
        assert_eq!(page.change().unwrap().schedule, Some(Schedule::Weekly { days: vec![0, 1], time: "09:00".into() }));
        page.time = TextEdit::new("9:00");
        assert!(page.change().is_err());
    }
}
