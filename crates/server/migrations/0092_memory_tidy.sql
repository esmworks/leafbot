-- When a set of notes was last gone over whole (`memory_tidy.rs`): a bot's notes for a person, or the person's own
-- notes about themselves (`bot` empty). A set is gone over again a week later, once it changed since.
CREATE TABLE memory_tidies (
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT NOT NULL,
    tidied_at INTEGER NOT NULL,
    PRIMARY KEY (owner, bot)
);
