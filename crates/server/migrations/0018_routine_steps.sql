-- A routine's steps after its own prompt, as JSON; and each run's own copy of them, so a change mid-run does not
-- move it.
ALTER TABLE routines ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
ALTER TABLE routine_runs ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
-- The step the run is at: 0 its prompt.
ALTER TABLE routine_runs ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
-- ok, quiet or failed once it ended.
ALTER TABLE routine_runs ADD COLUMN outcome TEXT;

CREATE TABLE routine_step_runs (
    run TEXT NOT NULL REFERENCES routine_runs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    step TEXT,
    status TEXT NOT NULL,
    output TEXT,
    reason TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    PRIMARY KEY (run, position)
);
