-- The page a note was read from (`note_sources.rs`): looked at again each week with no AI, and when much of its text
-- changed, the bot that cited it is asked, through a memory flag, whether the note still holds. The page's text is
-- kept as last read, to tell a real change from a date or an ad.
CREATE TABLE note_sources (
    note TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    page TEXT,
    checked_at INTEGER,
    changed_at INTEGER
);
CREATE INDEX note_sources_due ON note_sources(checked_at);
