-- Rules a person writes once for all their bots, read before each bot's own (`person_rules.rs`): the same three
-- lists as a bot's, applying to the bots the person owns.
CREATE TABLE person_rules (
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('allow', 'ask', 'block')),
    pattern TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (owner, kind, pattern)
);
