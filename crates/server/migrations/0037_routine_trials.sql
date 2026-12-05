-- The turns each run of a routine took, so what the run cost can be read from the turns' usage.
CREATE TABLE routine_run_turns (
    run TEXT NOT NULL REFERENCES routine_runs(id) ON DELETE CASCADE,
    turn TEXT NOT NULL,
    PRIMARY KEY (run, turn)
);
-- Trials of a routine: a rehearsal of its instructions or advice on them. They run in a chat of their own, so the
-- routine's chat, runs and schedule stay as they were.
CREATE TABLE routine_trials (
    id TEXT PRIMARY KEY,
    routine TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    chat TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    -- JSON: the steps the bot took or only wrote down.
    steps TEXT NOT NULL DEFAULT '[]',
    answer TEXT,
    advice TEXT,
    error TEXT
);
CREATE INDEX routine_trials_by_routine ON routine_trials (routine, started_at);
CREATE INDEX routine_trials_running ON routine_trials (chat) WHERE status = 'running';
-- The chat a routine's trials run in.
ALTER TABLE routines ADD COLUMN trial_chat TEXT;
