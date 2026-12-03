-- Every record belongs to a person from the start, so private chats and memories need no later rewrite.
CREATE TABLE people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE bots (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    name TEXT NOT NULL,
    engine TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT NOT NULL REFERENCES bots(id),
    title TEXT NOT NULL,
    -- The agent's own session; a new process resumes it once a turn has run.
    session_id TEXT NOT NULL,
    session_started INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id),
    -- running | done | stopped | interrupted | failed
    status TEXT NOT NULL,
    -- The parts written so far, saved while the turn runs, so a turn cut by a restart keeps them.
    parts TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
);
CREATE INDEX turns_running ON turns(status) WHERE status = 'running';

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    author_kind TEXT NOT NULL,
    author_id TEXT NOT NULL,
    -- Text and tool calls in order, as JSON.
    parts TEXT NOT NULL,
    -- The text parts joined, for search.
    text TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    turn TEXT,
    client_nonce TEXT,
    created_at INTEGER NOT NULL,
    rev INTEGER NOT NULL
);
CREATE INDEX messages_chat ON messages(chat, created_at);
-- A message sent twice with the same nonce is stored once, also across restarts.
CREATE UNIQUE INDEX messages_nonce ON messages(chat, client_nonce) WHERE client_nonce IS NOT NULL;

-- The change log behind `subscribe { since }`. `rev` is global and only grows.
CREATE TABLE events (
    rev INTEGER PRIMARY KEY AUTOINCREMENT,
    chat TEXT,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- Search over message text. The text is folded first (see `search::fold`), because the tokenizer lowercases
-- I to i, which is wrong for Turkish.
CREATE VIRTUAL TABLE messages_fts USING fts5(folded, message UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
