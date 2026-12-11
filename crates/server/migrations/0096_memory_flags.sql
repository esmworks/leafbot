-- What a bot needed to know during a task but could not find in its notes, or saw contradicted (`memory_flags.rs`):
-- left for the person, whose answer becomes a note. The same gap raised again is counted, not repeated.
CREATE TABLE memory_flags (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    chat TEXT,
    turn TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('missing', 'wrong')),
    about TEXT NOT NULL,
    seen TEXT,
    note TEXT,
    source TEXT,
    times INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'dismissed')),
    created_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL
);
CREATE INDEX memory_flags_open ON memory_flags(owner, state);
