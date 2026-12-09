-- The browser profiles a person keeps for their bots: each holds one set of sign-ins (one client's, one account's),
-- which the bots on it share. A bot on none is on its owner's shared profile.
CREATE TABLE browser_profiles (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX browser_profiles_owner ON browser_profiles(owner);
-- The profile a bot's browser keeps its sign-ins in: `own` for one of its own, a profile's id, or none for its owner's
-- shared profile.
ALTER TABLE bots ADD COLUMN browser_profile TEXT;
