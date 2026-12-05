-- Skills a bot proposed for its person to accept. Nothing reaches the bot's folder until the person accepts; the row
-- is deleted when they accept or dismiss, so what is stored is only what is still open. It is its own table and not a
-- card because a card closes with its turn and a proposal must wait for the person, also across a restart.
CREATE TABLE skill_suggestions (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX skill_suggestions_person ON skill_suggestions (person, bot);
