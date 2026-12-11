-- What a bot's owner asks of each conversation a guest has with the bot: yes/no questions, and pieces of information
-- to take out. `since` is when they were turned on; what was said before is not looked at.
CREATE TABLE bot_reviews (
    bot TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
    -- [{"id", "question", "notify"}]
    checks TEXT NOT NULL DEFAULT '[]',
    -- [{"id", "name", "hint"}]
    fields TEXT NOT NULL DEFAULT '[]',
    since INTEGER NOT NULL
);

-- One look at a quiet stretch of a guest's conversation: the answers and the values, as the questions stood then.
CREATE TABLE conversation_reviews (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    from_at INTEGER NOT NULL,
    through_at INTEGER NOT NULL,
    -- [{"id", "question", "notify", "answer"}], the answer "yes", "no" or "unclear"
    checks TEXT NOT NULL,
    -- [{"id", "name", "value"}]
    fields TEXT NOT NULL,
    flagged INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX conversation_reviews_bot ON conversation_reviews (bot, created_at);
CREATE INDEX conversation_reviews_chat ON conversation_reviews (chat, through_at);
