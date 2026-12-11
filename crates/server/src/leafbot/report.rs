//! What an import did, as lines a person reads in their language: the command line prints them, and the apps show
//! them after an import they started.

use super::Report;
use i18n::{Key, Locale, Text};

/// Why notes or conversations were left out, in the person's words where the catalog has them.
fn reason(why: &str) -> Text {
    match why {
        "with another person's bot" => Key::ImportChatKindOtherBot.into(),
        "routine" => Key::ImportChatKindRoutine.into(),
        "ticket" => Key::ImportChatKindTicket.into(),
        "team" => Key::ImportChatKindTeam.into(),
        "room" => Key::ImportNoteRoom.into(),
        "unverified" => Key::ImportNoteUnverified.into(),
        "expired" => Key::ImportNoteExpired.into(),
        "unreadable" => Key::ImportNoteUnreadable.into(),
        "too long" => Key::ImportNoteTooLong.into(),
        "full" => Key::ImportNoteFull.into(),
        other => Text::Raw(other.to_owned()),
    }
}

impl Report {
    /// The report, line by line, in `locale`.
    pub fn lines(&self, locale: Locale) -> Vec<String> {
        let n = |v: usize| v.to_string();
        let say = |key: Key, values: Vec<(&'static str, String)>| Text::with(key, values).render(locale);
        let mut out = vec![];
        if let Some(version) = self.newer_schema {
            out.push(say(Key::ImportNewerSchema, vec![("version", version.to_string())]));
        }
        out.push(say(Key::ImportCounts, vec![
            ("groups", n(self.groups)),
            ("bots", n(self.bots)),
            ("chats", n(self.chats)),
            ("messages", n(self.messages)),
            ("files", n(self.files)),
        ]));
        if self.group_chats > 0 || self.shares > 0 {
            out.push(say(Key::ImportGroupChatsShares, vec![("group_chats", n(self.group_chats)), ("shares", n(self.shares))]));
        }
        for (kind, count) in &self.skipped_chats {
            out.push(say(Key::ImportChatsLeftOut, vec![("kind", reason(kind).render(locale)), ("count", n(*count))]));
        }
        out.push(say(Key::ImportNotesSkillsRoutines, vec![("notes", n(self.notes)), ("skills", n(self.skills)), ("routines", n(self.routines))]));
        if self.routines_filled > 0 {
            out.push(say(Key::ImportRoutinesFilled, vec![("count", n(self.routines_filled))]));
        }
        if self.routines_kept > 0 {
            out.push(say(Key::ImportRoutinesKept, vec![("count", n(self.routines_kept))]));
        }
        for (why, count) in &self.skipped_notes {
            out.push(say(Key::ImportNotesLeftOut, vec![("why", reason(why).render(locale)), ("count", n(*count))]));
        }
        if self.notes_unpinned > 0 {
            out.push(say(Key::ImportNotesUnpinned, vec![("count", n(self.notes_unpinned))]));
        }
        for (name, lost) in &self.routines_changed {
            let what = lost.iter().map(|k| Text::from(*k).render(locale)).collect::<Vec<_>>().join(", ");
            out.push(say(Key::ImportRoutineWithout, vec![("name", name.clone()), ("what", what)]));
        }
        out.push(say(Key::ImportTasksApps, vec![("tasks", n(self.tasks)), ("comments", n(self.task_comments)), ("apps", n(self.apps))]));
        if self.task_files > 0 {
            out.push(say(Key::ImportTaskFiles, vec![("count", n(self.task_files))]));
        }
        for name in &self.apps_to_remake {
            out.push(say(Key::ImportAppRemake, vec![("name", name.clone())]));
        }
        out.push(say(Key::ImportTables, vec![
            ("tables", n(self.tables)),
            ("rows", n(self.table_rows)),
            ("dashboards", n(self.dashboards)),
            ("tiles", n(self.tiles)),
        ]));
        if self.table_rows_left_out > 0 || self.table_cells_left_out > 0 {
            out.push(say(Key::ImportTableLeftOut, vec![("rows", n(self.table_rows_left_out)), ("cells", n(self.table_cells_left_out))]));
        }
        for (key, tiles) in [(Key::ImportTileLeftOut, &self.tiles_left_out), (Key::ImportTileChanged, &self.tiles_changed)] {
            for t in tiles {
                out.push(say(key, vec![("title", t.title.clone()), ("dashboard", t.dashboard.clone()), ("why", Text::from(t.why).render(locale))]));
            }
        }
        for (what, count) in &self.left_behind {
            out.push(say(Key::ImportLeftBehind, vec![("what", Text::from(*what).render(locale)), ("count", n(*count))]));
        }
        if self.people > 0 {
            out.push(say(Key::ImportPeopleAdded, vec![("count", n(self.people))]));
        }
        if !self.ids.is_empty() {
            out.push(say(Key::ImportPeopleIds, vec![]));
            for (name, id, off) in &self.ids {
                let key = if *off { Key::ImportPersonIdOff } else { Key::ImportPersonId };
                out.push(format!("  {}", say(key, vec![("name", name.clone()), ("id", id.clone())])));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_report_reads_in_the_persons_language() {
        let report = Report {
            routines: 2,
            routines_changed: vec![("Sabah".into(), vec![Key::ImportLostSchedule, Key::ImportLostStepsCommand])],
            skipped_notes: vec![("expired".into(), 3), ("strange".into(), 1)],
            newer_schema: Some(162),
            left_behind: vec![(Key::ImportBehindMeetings, 4)],
            ..Default::default()
        };
        let en = report.lines(Locale::En);
        assert!(en[0].contains("162"), "{en:?}");
        assert!(en.contains(&"Routine “Sabah” comes without: its schedule, its steps (a command step this server does not take).".to_owned()), "{en:?}");
        assert!(en.contains(&"Notes left out (strange): 1".to_owned()), "a reason the catalog lacks is shown as it is");
        assert!(en.contains(&"Not brought over: meeting minutes (4).".to_owned()), "{en:?}");
        let tr = report.lines(Locale::Tr);
        assert!(tr.contains(&"Dışarıda kalan notlar (süresi dolmuş): 3".to_owned()), "{tr:?}");
        assert!(tr.contains(&"Getirilmedi: toplantı tutanakları (4).".to_owned()), "{tr:?}");
        let de = report.lines(Locale::De);
        assert!(de.contains(&"Nicht übernommen: Meeting-Protokolle (4).".to_owned()), "{de:?}");
        assert!(de.contains(&"Ausgelassene Notizen (strange): 1".to_owned()), "a reason the catalog lacks is shown as it is");
    }
}
