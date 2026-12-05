-- Approvals: a bot may run with full access (the default) or ask first. In "ask" mode an engine's permission request
-- becomes a card the bot's person answers, unless a rule the bot's owner keeps decides it.
ALTER TABLE bots ADD COLUMN approval TEXT NOT NULL DEFAULT 'full';

-- What a bot is allowed without asking ('allow') and what it always asks about ('ask'). `position` keeps the order the
-- owner wrote them in.
CREATE TABLE approval_rules (
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('allow', 'ask')),
    pattern TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (bot, kind, pattern)
);
