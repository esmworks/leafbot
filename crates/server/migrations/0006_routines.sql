-- A prompt a bot runs on a schedule. The schedule is JSON (`protocol::Schedule`), read in `timezone`; the
-- server works in UTC milliseconds.
CREATE TABLE routines (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT NOT NULL REFERENCES bots(id),
    chat TEXT NOT NULL REFERENCES chats(id),
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    schedule TEXT NOT NULL,
    timezone TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    -- None when it is off.
    next_run_at INTEGER,
    last_run_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX routines_due ON routines(next_run_at) WHERE enabled = 1;

CREATE TABLE routine_runs (
    id TEXT PRIMARY KEY,
    routine TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    -- The time it was due; NULL for a run started by hand. One run per slot.
    slot INTEGER,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    status TEXT NOT NULL,
    reason TEXT,
    message TEXT,
    UNIQUE (routine, slot)
);
CREATE INDEX routine_runs_by_routine ON routine_runs(routine, started_at);

-- The chat a routine runs in.
ALTER TABLE chats ADD COLUMN routine TEXT;
