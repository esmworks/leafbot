-- The steps a bot took that change something, and what let each one through or held it: no asking (full access, or
-- one of the server's own tools), a rule, a person's yes; or a person's no and a block rule. Kept ninety days, so the
-- bot's owner can look back at what it did on its own.
CREATE TABLE bot_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    chat TEXT,
    -- The engine's id of the step, so the title it gets after it started can be written beside it.
    step TEXT,
    tool TEXT NOT NULL,
    what TEXT,
    how TEXT NOT NULL CHECK (how IN ('free', 'rule', 'answer', 'refused', 'blocked')),
    rule TEXT,
    by_person TEXT,
    by_name TEXT
);
CREATE INDEX bot_actions_bot ON bot_actions (bot, id);
CREATE INDEX bot_actions_at ON bot_actions (at);
