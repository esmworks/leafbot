-- Things a bot keeps for itself to come back to: at `due_at` it is woken once in the chat it set the follow-up in,
-- with its note. They are not routines. A follow-up that came up or was dropped stays a while, then goes.
CREATE TABLE followups (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    note TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    -- open | fired | dropped
    status TEXT NOT NULL DEFAULT 'open',
    closed_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX followups_due ON followups(due_at) WHERE status = 'open';
CREATE INDEX followups_by_bot ON followups(bot, status);
