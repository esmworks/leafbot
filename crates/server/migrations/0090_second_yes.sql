-- The steps of a bot that no single yes lets through, written like its always-ask rules.
CREATE TABLE second_rules (
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    rule TEXT NOT NULL,
    PRIMARY KEY (bot, rule)
);

-- Each step that waited for a second yes, and how it ended: kept to show who let a step through.
CREATE TABLE second_yeses (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    bot_name TEXT NOT NULL,
    chat TEXT NOT NULL,
    rule TEXT NOT NULL,
    what TEXT NOT NULL,
    detail TEXT,
    first_by TEXT NOT NULL,
    first_name TEXT NOT NULL,
    asked_at INTEGER NOT NULL,
    -- waiting, allowed, refused or expired
    state TEXT NOT NULL,
    by_person TEXT,
    decided_at INTEGER
);
CREATE INDEX second_yeses_waiting ON second_yeses (state, asked_at);
