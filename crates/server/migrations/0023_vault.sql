-- A person's API keys. A bot never reads one: it names the key to `api_request`, and the server puts it into a
-- request to the key's own origin only.
CREATE TABLE vault_keys (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- What the bots call it, like `github`. Unique among the owner's keys.
    name TEXT NOT NULL,
    -- The only origin the key is sent to: `https://api.example.com`.
    origin TEXT NOT NULL,
    -- How it is sent: `bearer` (Authorization: Bearer), `header` (in the header named `param`) or `query` (in the
    -- query parameter named `param`).
    kind TEXT NOT NULL,
    param TEXT,
    -- The key, sealed with the server's secret key and bound to the row's id, owner and origin.
    secret BLOB NOT NULL,
    -- A note for the bots, like what the key may do.
    note TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE UNIQUE INDEX vault_keys_name ON vault_keys(owner, name);
