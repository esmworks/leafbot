-- Every change to a note, so a person can see what a bot, a review or the weekly tidy-up wrote, changed or forgot,
-- and take it back (`note_history.rs`). Kept 90 days. `by` is person, bot, review or tidy.
CREATE TABLE note_history (
    id TEXT PRIMARY KEY,
    note TEXT NOT NULL,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT,
    action TEXT NOT NULL,
    before TEXT,
    after TEXT,
    by TEXT NOT NULL,
    at INTEGER NOT NULL
);
CREATE INDEX note_history_owner ON note_history(owner, at);
