-- What started a routine from outside the clock (a mail, a table row, a Slack message, a calendar event), kept so
-- the same thing never starts a run twice: a trigger inserts the key before it starts the run, and does nothing when
-- the key is there. Also three kinds of bookkeeping under their own prefixes: `since:email` (the time from which new
-- mail counts; `at` is that time) and `problem:email`, `problem:calendar` (a trigger that cannot work now).
CREATE TABLE routine_events (
    routine TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (routine, key)
);
CREATE INDEX routine_events_at ON routine_events(at);
