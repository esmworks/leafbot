-- More AI accounts than the server's own sign-in, which stays the default and has no row. The token or API key is
-- sealed like a provider key, bound to the account's id; it is never sent back.
CREATE TABLE ai_accounts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    sealed BLOB NOT NULL,
    credential TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- The account a Claude bot runs on (none: the server's own sign-in), and the accounts it moves to, in order, when
-- its own hits a limit (a JSON array of ids; 'default' names the server's own sign-in).
ALTER TABLE bots ADD COLUMN account TEXT;
ALTER TABLE bots ADD COLUMN backup_accounts TEXT NOT NULL DEFAULT '[]';
