-- Group chats: one chat several bots and several people take part in. The chat is an ordinary chat row owned by the
-- person who made it (the bot on the row is only the first bot, which keeps the row valid; it means nothing else), so
-- turns, messages, the change log and the live feed work as for any chat. What a group adds is who may see it and
-- which bots answer in it, each with an agent session of its own.
ALTER TABLE chats ADD COLUMN group_chat INTEGER NOT NULL DEFAULT 0;

-- The people other than the owner who see the chat and write in it.
CREATE TABLE group_chat_members (
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    person TEXT NOT NULL REFERENCES people(id),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (chat, person)
);
CREATE INDEX group_chat_members_by_person ON group_chat_members(person);

-- The bots that answer in the chat. Each has its own agent session, so it keeps its own thread of thought.
CREATE TABLE group_chat_bots (
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id),
    session_id TEXT NOT NULL,
    session_started INTEGER NOT NULL DEFAULT 0,
    -- The change-log number of the last message this bot's session was told of; what came after is told before its
    -- next turn.
    read_upto INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (chat, bot)
);
CREATE INDEX group_chat_bots_by_bot ON group_chat_bots(bot);
