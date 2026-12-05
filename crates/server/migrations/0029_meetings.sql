-- Meetings the person gave a transcript of. The bot they chose writes the minutes (summary, decisions, action items)
-- in a chat of the meeting's own, kept apart from the person's chats; the minutes are JSON (`protocol::MeetingMinutes`).
CREATE TABLE meetings (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    title TEXT NOT NULL,
    held_at INTEGER NOT NULL,
    bot TEXT REFERENCES bots(id) ON DELETE SET NULL,
    chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
    transcript TEXT NOT NULL,
    -- writing | ready | failed
    status TEXT NOT NULL,
    minutes TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX meetings_by_owner ON meetings(owner, held_at);

-- What the bot searches: a meeting's title, minutes and transcript, folded like the messages (see search.rs).
CREATE VIRTUAL TABLE meetings_fts USING fts5(folded, meeting UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');

-- Set for the chat a meeting's minutes are written in: the meeting.
ALTER TABLE chats ADD COLUMN meeting TEXT;
