-- Accounts are made by their first sign-in. Emails are kept lower case.
CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    created_at INTEGER NOT NULL
);

-- The sign-in code last sent to an address, hashed; one per address. `window_*` counts sends for the rate limit.
CREATE TABLE signin_codes (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_sent_at INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    sent_in_window INTEGER NOT NULL
);

-- A device signed in to an account. The token is `<id>.<secret>`; only the secret's hash is kept.
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    account TEXT NOT NULL REFERENCES accounts(id),
    secret_hash TEXT NOT NULL,
    device TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked_at INTEGER
);

-- A server. Until linked it has a one-time link token; once linked, a host secret. Both are kept hashed.
-- `epoch` goes up whenever who may use it changes.
CREATE TABLE servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT,
    link_hash TEXT,
    link_expires_at INTEGER,
    host_hash TEXT,
    epoch INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);

CREATE TABLE members (
    id TEXT PRIMARY KEY,
    server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    account TEXT NOT NULL REFERENCES accounts(id),
    role TEXT NOT NULL,
    -- The server's own id for the person, when known.
    person TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (server, account)
);

-- An invite for one address; accepted by an account signed in with that address.
CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    person TEXT,
    invited_by TEXT NOT NULL REFERENCES accounts(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    accepted_at INTEGER
);
CREATE INDEX invites_by_email ON invites(email) WHERE accepted_at IS NULL;

-- The ticket signing key's secret bytes, base64; one row.
CREATE TABLE signing_keys (
    kid TEXT PRIMARY KEY,
    secret TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
