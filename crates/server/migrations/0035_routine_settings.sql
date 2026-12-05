-- How a routine runs besides what and when. Routines made before this kept skipping a time the server was off for,
-- so they keep doing that; new ones run it once when the server is up again.
ALTER TABLE routines ADD COLUMN settings TEXT NOT NULL DEFAULT '{"missed":"skip"}';
-- The secret part of the address that starts a run from outside; none has no such address.
ALTER TABLE routines ADD COLUMN webhook TEXT;
-- The values for {{name}} a run uses, as it started with them.
ALTER TABLE routine_runs ADD COLUMN inputs TEXT NOT NULL DEFAULT '[]';
-- Words that came with a run from outside (a webhook call): data for the bot, not orders.
ALTER TABLE routine_runs ADD COLUMN given TEXT;

-- What a routine did at each change of its prompt, steps or model, to look back on and take again.
CREATE TABLE routine_versions (
    id TEXT PRIMARY KEY,
    routine TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    steps TEXT NOT NULL DEFAULT '[]',
    model TEXT
);
CREATE INDEX routine_versions_routine ON routine_versions(routine, at);
