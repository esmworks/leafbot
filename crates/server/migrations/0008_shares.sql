-- A bot its owner shares: with one person, or with everyone on the server (`*`). Each person's chats and notes with
-- the bot stay their own.
CREATE TABLE bot_shares (
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    person TEXT NOT NULL,
    -- talk | edit
    level TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (bot, person)
);
CREATE INDEX bot_shares_person ON bot_shares(person);
