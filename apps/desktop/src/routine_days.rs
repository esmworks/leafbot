//! The days ahead of the person's routines in Settings › Routines: each day and the times its routines will run, so a
//! week is read before it comes without a calendar app.

use crate::Host;
use crate::text::{plural, t};
use rune::El;
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

/// How many of a day's times its line names before it counts the rest.
const NAMED: usize = 6;

/// A day by its number since 1970 in the computer's time, and its heading.
fn heading(ms: i64, now: i64) -> (i64, String) {
    let (t, n) = (rune::LocalTime::at(ms), rune::LocalTime::at(now));
    let day = |at: i64, offset: i32| (at / 1000 + i64::from(offset)).div_euclid(86_400);
    let (when, today) = (day(ms, t.offset), day(now, n.offset));
    let words = match when - today {
        0 => t!("routine_days_today").to_owned(),
        1 => t!("routine_days_tomorrow").to_owned(),
        _ => {
            let weekdays = [t!("shell_weekday_0"), t!("shell_weekday_1"), t!("shell_weekday_2"), t!("shell_weekday_3"), t!("shell_weekday_4"), t!("shell_weekday_5"), t!("shell_weekday_6")];
            let months = [t!("shell_month_0"), t!("shell_month_1"), t!("shell_month_2"), t!("shell_month_3"), t!("shell_month_4"), t!("shell_month_5"), t!("shell_month_6"), t!("shell_month_7"), t!("shell_month_8"), t!("shell_month_9"), t!("shell_month_10"), t!("shell_month_11")];
            let weekday = weekdays.get(when.rem_euclid(7) as usize).copied().unwrap_or_default();
            let month = months.get((t.month as usize).clamp(1, 12) - 1).copied().unwrap_or_default();
            t!("routine_days_date", weekday = weekday, day = t.day, month = month).to_owned()
        }
    };
    (when, words)
}

pub(crate) fn view(s: &Host, p: &Pal) -> Option<El> {
    let ahead = s.settings.upcoming.as_ref()?;
    let now = crate::now_ms();
    let mut days: Vec<(i64, String, Vec<String>)> = Vec::new();
    for run in &ahead.runs {
        let (day, words) = heading(run.at, now);
        let t = rune::LocalTime::at(run.at);
        let time = format!("{:02}:{:02} {}", t.hour, t.minute, run.name);
        match days.last_mut() {
            Some((d, _, times)) if *d == day => times.push(time),
            _ => days.push((day, words, vec![time])),
        }
    }
    let rows: Vec<El> = if days.is_empty() {
        vec![crate::settings::empty(p, "routine-days-none", t!("routine_days_none"))]
    } else {
        days.into_iter()
            .map(|(day, words, times)| {
                let mut said = times.iter().take(NAMED).cloned().collect::<Vec<_>>().join(" · ");
                if times.len() > NAMED {
                    said.push_str(&format!(" · {}", plural!("routine_days_more", times.len() - NAMED)));
                }
                crate::settings::item(p, &format!("routine-day-{day}"), None, words, Some(said), vec![])
            })
            .collect()
    };
    let hint = (!ahead.more.is_empty()).then(|| t!("routine_days_often").to_owned());
    let span = |weeks: u32, words: &str| {
        let days = weeks * 7;
        let on = span(s) == days;
        button(p, &format!("routine-days-{weeks}w"), words, if on { Variant::Neutral } else { Variant::Ghost }, None, !on).on_press(move |s: &mut Host| s.show_routine_days(days))
    };
    let mut rows = rows;
    rows.insert(
        0,
        crate::settings::item(p, "routine-days-span", None, t!("routine_days_span"), None, vec![span(2, t!("routine_days_two_weeks")), span(4, t!("routine_days_four_weeks"))]),
    );
    Some(crate::settings::card(p, "routine-days", Some(t!("routine_days_title")), hint, rows))
}

/// How many days ahead the list looks: two weeks until the person picks another span.
pub(crate) fn span(s: &Host) -> u32 {
    match s.settings.upcoming_days {
        0 => 14,
        days => days,
    }
}

impl Host {
    /// Reads the routines' days again, this far ahead.
    fn show_routine_days(&mut self, days: u32) {
        self.settings.upcoming_days = days;
        let api = self.api.clone();
        self.job(async move { Ok(crate::panels::Loaded::Upcoming(api.upcoming_runs(days).await?)) });
    }
}
