//! What starts a routine besides its time, on the settings: a new email, a row the person adds or changes, a message
//! in a Slack channel, an event of the calendar. Each is a switch with the fields it needs and a filter written one
//! condition a line. The settings window and the page both show them through [`section`].

use protocol::{BotTable, CalendarTrigger, CalendarWhen, EmailTrigger, RoutineHealth, RoutineSettings, SlackTrigger, TableTrigger};
use rune::{El, TextEdit, TextStyle, col, text};
use rune_kit::{Select, SelectAppearance};
use session_view::palette::Pal;

use crate::botpage::{input, labelled};
use crate::panels::Loaded;
use crate::routine_settings::{Draft as Settings, card, card_head, switch_card};
use crate::text::t;
use crate::{Host, ui};

/// The longest a trigger waits on the minutes, as the server takes it.
const MINUTES_MAX: u32 = 1440;

/// The four triggers as they are being written.
pub struct Draft {
    email: bool,
    email_filter: TextEdit,
    table: bool,
    /// The chosen table's id.
    table_id: String,
    table_open: bool,
    table_filter: TextEdit,
    /// The bot's tables, to choose from; none until they are read.
    pub tables: Option<Vec<BotTable>>,
    slack: bool,
    slack_channel: TextEdit,
    slack_filter: TextEdit,
    calendar: bool,
    when: CalendarWhen,
    when_open: bool,
    minutes: TextEdit,
    calendar_filter: TextEdit,
}

impl Default for Draft {
    fn default() -> Draft {
        Draft::of(&RoutineSettings::default())
    }
}

impl Draft {
    pub fn of(s: &RoutineSettings) -> Draft {
        let calendar = s.calendar.clone().unwrap_or_default();
        let table = s.table.clone().unwrap_or_default();
        Draft {
            email: s.email.is_some(),
            email_filter: TextEdit::new(s.email.as_ref().map_or("", |e| e.filter.as_str())),
            table: s.table.is_some(),
            table_id: table.table,
            table_open: false,
            table_filter: TextEdit::new(&table.filter),
            tables: None,
            slack: s.slack.is_some(),
            slack_channel: TextEdit::new(s.slack.as_ref().map_or("", |c| c.channel.as_str())),
            slack_filter: TextEdit::new(s.slack.as_ref().map_or("", |c| c.filter.as_str())),
            calendar: s.calendar.is_some(),
            when: calendar.when,
            when_open: false,
            minutes: TextEdit::new(&calendar.minutes.to_string()),
            calendar_filter: TextEdit::new(&calendar.filter),
        }
    }

    /// Writes the triggers into `out`, or says why they cannot be.
    pub fn apply(&self, out: &mut RoutineSettings) -> Result<(), String> {
        let filter = |e: &TextEdit| e.text.trim().to_owned();
        out.email = self.email.then(|| EmailTrigger { filter: filter(&self.email_filter) });
        out.table = None;
        if self.table {
            if self.table_id.is_empty() {
                return Err(t!("routine_triggers_table_pick_first").into());
            }
            out.table = Some(TableTrigger { table: self.table_id.clone(), filter: filter(&self.table_filter) });
        }
        out.slack = None;
        if self.slack {
            let channel = self.slack_channel.text.trim();
            let shaped = (9..=15).contains(&channel.len()) && channel.starts_with(['C', 'G']) && channel.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
            if !shaped {
                return Err(t!("routine_triggers_channel_format").into());
            }
            out.slack = Some(SlackTrigger { channel: channel.to_owned(), filter: filter(&self.slack_filter) });
        }
        out.calendar = None;
        if self.calendar {
            let minutes = self.minutes.text.trim().parse::<u32>().ok().filter(|m| *m <= MINUTES_MAX).ok_or_else(|| t!("routine_triggers_minutes_format").to_owned())?;
            out.calendar = Some(CalendarTrigger { when: self.when, minutes, filter: filter(&self.calendar_filter) });
        }
        Ok(())
    }

    /// Whether a menu of these fields is open.
    pub fn any_open(&self) -> bool {
        self.table_open || self.when_open
    }

    /// Closes the menus; whether one was open.
    pub fn close_menus(&mut self) -> bool {
        std::mem::take(&mut self.table_open) | std::mem::take(&mut self.when_open)
    }
}

impl Host {
    /// Reads the tables of the routine's bot, which the table trigger chooses from.
    pub(crate) fn load_routine_tables(&self) {
        let (api, bot) = (self.api.clone(), self.routine_page.bot.clone());
        self.job(async move { Ok(Loaded::RoutineTables(bot.clone(), api.bot_tables(&bot).await.map(|l| l.tables).unwrap_or_default())) });
    }

    pub(crate) fn routine_tables_loaded(&mut self, bot: String, list: Vec<BotTable>) {
        if self.routine_page.bot == bot {
            self.routine_page.set.triggers.tables = Some(list);
        }
    }
}

fn filter_field(p: &Pal, key: &str, label: &str, hint: &str, example: &str, value: &TextEdit, get: fn(&mut Host) -> &mut TextEdit) -> El {
    labelled(p, key, label, Some(hint)).child(input(p, key, label, example, value, true, get))
}

/// The four triggers' cards. Menus go into `popups`.
pub fn section(s: &Host, p: &Pal, popups: &mut Vec<El>) -> El {
    let d = &s.routine_page.set.triggers;
    let mut out = col().key("routine-triggers").w_full().gap(12.0);
    out = out.child(switch_card(p, "trg-email", t!("routine_triggers_email"), t!("routine_triggers_email_hint"), d.email, |d: &mut Settings| d.triggers.email = !d.triggers.email));
    if d.email {
        out = out.child(filter_field(
            p,
            "trg-email-filter",
            t!("routine_triggers_email_filter"),
            t!("routine_triggers_email_filter_hint"),
            t!("routine_triggers_email_filter_example"),
            &d.email_filter,
            |s| &mut s.routine_page.set.triggers.email_filter,
        ));
    }

    out = out.child(switch_card(p, "trg-table", t!("routine_triggers_table"), t!("routine_triggers_table_hint"), d.table, |d: &mut Settings| d.triggers.table = !d.triggers.table));
    if d.table {
        out = out.child(table_choice(d, p, popups));
        out = out.child(filter_field(
            p,
            "trg-table-filter",
            t!("routine_triggers_table_filter"),
            t!("routine_triggers_table_filter_hint"),
            t!("routine_triggers_table_filter_example"),
            &d.table_filter,
            |s| &mut s.routine_page.set.triggers.table_filter,
        ));
    }

    out = out.child(switch_card(p, "trg-slack", t!("routine_triggers_slack"), t!("routine_triggers_slack_hint"), d.slack, |d: &mut Settings| d.triggers.slack = !d.triggers.slack));
    if d.slack {
        out = out.child(
            labelled(p, "trg-slack-channel", t!("routine_triggers_slack_channel"), Some(t!("routine_triggers_slack_channel_hint")))
                .w(320.0)
                .child(input(p, "trg-slack-channel", t!("routine_triggers_slack_channel"), t!("routine_triggers_slack_channel_example"), &d.slack_channel, false, |s| {
                    &mut s.routine_page.set.triggers.slack_channel
                })),
        );
        out = out.child(filter_field(
            p,
            "trg-slack-filter",
            t!("routine_triggers_slack_filter"),
            t!("routine_triggers_slack_filter_hint"),
            t!("routine_triggers_slack_filter_example"),
            &d.slack_filter,
            |s| &mut s.routine_page.set.triggers.slack_filter,
        ));
    }

    out = out.child(switch_card(
        p,
        "trg-calendar",
        t!("routine_triggers_calendar"),
        t!("routine_triggers_calendar_hint"),
        d.calendar,
        |d: &mut Settings| d.triggers.calendar = !d.triggers.calendar,
    ));
    if d.calendar {
        out = out.child(calendar_timing(d, p, popups));
        out = out.child(filter_field(
            p,
            "trg-calendar-filter",
            t!("routine_triggers_calendar_filter"),
            t!("routine_triggers_calendar_filter_hint"),
            t!("routine_triggers_calendar_filter_example"),
            &d.calendar_filter,
            |s| &mut s.routine_page.set.triggers.calendar_filter,
        ));
    }
    out
}

/// The table to watch, from the bot's tables; one that is no longer among them is shown by its id.
fn table_choice(d: &Draft, p: &Pal, popups: &mut Vec<El>) -> El {
    let tables = d.tables.as_deref().unwrap_or_default();
    if d.tables.is_some() && tables.is_empty() && d.table_id.is_empty() {
        return card("trg-table-none", p).child(card_head(p, t!("routine_triggers_table_label"), t!("routine_triggers_table_none")));
    }
    let mut names: Vec<String> = tables.iter().map(|t| t.name.clone()).collect();
    let current = tables.iter().find(|t| t.id == d.table_id).map_or_else(|| d.table_id.clone(), |t| t.name.clone());
    if !d.table_id.is_empty() && !names.contains(&current) {
        names.push(current.clone());
    }
    let select = Select::new("trg-table-select", &names)
        .label(t!("routine_triggers_table_label"))
        .current(Some(&current).filter(|c| !c.is_empty()).map(String::as_str))
        .appearance(SelectAppearance::Field)
        .width(320.0)
        .menu_width(320.0)
        .open(d.table_open)
        .on_toggle(|s: &mut Host| s.routine_page.set.triggers.table_open = !s.routine_page.set.triggers.table_open)
        .on_close(|s: &mut Host| s.routine_page.set.triggers.table_open = false)
        .on_choose(|s: &mut Host, chosen: &str, _: &mut rune::Tx| {
            let d = &mut s.routine_page.set.triggers;
            if let Some(t) = d.tables.as_deref().unwrap_or_default().iter().find(|t| t.name == chosen) {
                d.table_id = t.id.clone();
            }
            d.table_open = false;
        });
    labelled(p, "trg-table-field", t!("routine_triggers_table_label"), None).child(select.build(ui::kit(p), popups))
}

fn calendar_timing(d: &Draft, p: &Pal, popups: &mut Vec<El>) -> El {
    let labels = [t!("routine_triggers_calendar_before"), t!("routine_triggers_calendar_after")];
    let current = if d.when == CalendarWhen::After { labels[1] } else { labels[0] };
    let select = Select::new("trg-when", &labels)
        .label(t!("routine_triggers_calendar_when"))
        .current(Some(current))
        .appearance(SelectAppearance::Field)
        .width(320.0)
        .menu_width(320.0)
        .open(d.when_open)
        .on_toggle(|s: &mut Host| s.routine_page.set.triggers.when_open = !s.routine_page.set.triggers.when_open)
        .on_close(|s: &mut Host| s.routine_page.set.triggers.when_open = false)
        .on_choose(|s: &mut Host, chosen: &str, _: &mut rune::Tx| {
            let d = &mut s.routine_page.set.triggers;
            d.when = if chosen == t!("routine_triggers_calendar_after") { CalendarWhen::After } else { CalendarWhen::Before };
            d.when_open = false;
        });
    col()
        .key("trg-calendar-timing")
        .w_full()
        .gap(12.0)
        .child(labelled(p, "trg-when-field", t!("routine_triggers_calendar_when"), None).child(select.build(ui::kit(p), popups)))
        .child(
            labelled(p, "trg-minutes", t!("routine_triggers_calendar_minutes"), Some(t!("routine_triggers_calendar_minutes_hint")))
                .w(220.0)
                .child(input(p, "trg-minutes", t!("routine_triggers_calendar_minutes"), "15", &d.minutes, false, |s| &mut s.routine_page.set.triggers.minutes)),
        )
}

/// What keeps a trigger from working now, as lines under the routine's health.
pub fn problems(p: &Pal, h: &RoutineHealth) -> Vec<El> {
    h.trigger_problems
        .iter()
        .filter_map(|code| match code.as_str() {
            "email-needs-gmail" => Some(t!("routine_triggers_problem_email")),
            "calendar-needs-google" => Some(t!("routine_triggers_problem_calendar")),
            _ => None,
        })
        .map(|words| text(words.to_owned()).key(format!("trigger-problem-{words}")).font(TextStyle::new(13.0, 400.0)).color(p.danger).wrap())
        .collect()
}
