-- What bots remember. A note with a bot is about that bot's work and is seen in its chats; a note without one is
-- about its owner and is seen by all of the owner's bots.
CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT REFERENCES bots(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    -- Always given to the agent (within a byte budget); otherwise found with `memory_search`.
    essential INTEGER NOT NULL DEFAULT 0,
    -- Who wrote it last: `person` or `bot`.
    origin TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX notes_scope ON notes(owner, bot);

-- The folded text of each note (see `search.rs`), kept by the server in the same transaction as the note.
CREATE VIRTUAL TABLE notes_fts USING fts5(folded, note UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
