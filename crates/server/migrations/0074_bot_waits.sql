-- Work a bot stopped before it was done because it waits for something outside the turn (a build, a deploy, a
-- reply that a routine will see). A routine run of the bot is told of its open waits; the bot closes one when it is
-- settled. A closed wait is deleted, so every row is an open one.
CREATE TABLE bot_waits (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL,
    person TEXT NOT NULL,
    chat TEXT NOT NULL,
    request TEXT NOT NULL,
    note TEXT NOT NULL,
    routine TEXT,
    created_at INTEGER NOT NULL,
    woken_at INTEGER
);
CREATE INDEX bot_waits_bot ON bot_waits (bot);
