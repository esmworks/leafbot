-- What a bot is never let do ('block'): refused without a card, before any allow rule is read. SQLite cannot change a
-- column's check, so the table is made again with the rules it holds.
CREATE TABLE approval_rules_new (
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('allow', 'ask', 'block')),
    pattern TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (bot, kind, pattern)
);
INSERT INTO approval_rules_new (bot, kind, pattern, position) SELECT bot, kind, pattern, position FROM approval_rules;
DROP TABLE approval_rules;
ALTER TABLE approval_rules_new RENAME TO approval_rules;
