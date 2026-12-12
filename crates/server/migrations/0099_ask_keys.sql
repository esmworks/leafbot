-- Keys a person makes to ask their bots from a script (`POST /api/ask/{bot}`, `ask_api.rs`). A key stands for its
-- person on that route only. Only the hash of its secret is kept.
CREATE TABLE ask_keys (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE INDEX ask_keys_person ON ask_keys(person);
