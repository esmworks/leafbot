-- People reach the server with the owner's access key, with a device paired by a QR code, or through the linked
-- openrustbot.com account with a ticket. The owner is marked, so imported people older than the owner never take
-- the owner's place.
ALTER TABLE people ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
-- The account and the membership on the account service, for people who come through it.
ALTER TABLE people ADD COLUMN account TEXT;
ALTER TABLE people ADD COLUMN member TEXT;
ALTER TABLE people ADD COLUMN email TEXT;
-- Set when the account service no longer lists the person; their data stays, their devices are signed out.
ALTER TABLE people ADD COLUMN removed_at INTEGER;
UPDATE people SET role = 'owner' WHERE id = (SELECT id FROM people ORDER BY created_at LIMIT 1);
CREATE UNIQUE INDEX people_account ON people(account) WHERE account IS NOT NULL;

-- A device's own session. Only the SHA-256 of the secret is kept.
CREATE TABLE device_sessions (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id),
    secret_hash TEXT NOT NULL,
    device TEXT NOT NULL,
    -- The account session the ticket named; none for a device paired with a code.
    sid TEXT,
    created_at INTEGER NOT NULL,
    -- A session made from a ticket needs a new ticket after this; a paired one ends only when ended.
    expires_at INTEGER,
    last_seen_at INTEGER NOT NULL,
    ended_at INTEGER
);
CREATE INDEX device_sessions_open ON device_sessions(person) WHERE ended_at IS NULL;
CREATE INDEX device_sessions_sid ON device_sessions(sid) WHERE sid IS NOT NULL;

-- Codes shown as a QR code. Only the SHA-256 is kept; a code is used once.
CREATE TABLE pair_codes (
    hash TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id),
    expires_at INTEGER NOT NULL,
    used_at INTEGER
);

-- The link to the account service; one row while linked. The secret is sealed with the server's secret key.
CREATE TABLE account_link (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    service TEXT NOT NULL,
    issuer TEXT NOT NULL,
    server TEXT NOT NULL,
    secret BLOB NOT NULL,
    jwks TEXT NOT NULL,
    epoch INTEGER NOT NULL DEFAULT 0,
    linked_at INTEGER NOT NULL
);
