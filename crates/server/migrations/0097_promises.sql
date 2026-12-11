-- What the person promised someone else (`promises.rs`), kept by their bots from the chat or what they read; with a
-- day, the bot is woken that morning to remind them (`reminder`, a follow-up). Closed on Today or by the bot.
CREATE TABLE promises (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    chat TEXT,
    what TEXT NOT NULL,
    to_whom TEXT NOT NULL,
    due TEXT,
    reminder TEXT,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'dropped')),
    created_at INTEGER NOT NULL,
    closed_at INTEGER
);
CREATE INDEX promises_open ON promises(owner, state);
