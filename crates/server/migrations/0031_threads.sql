-- Threads: long work a bot hands to a chat of its own while the chat it came from goes on answering. A thread is a
-- chat of the same bot and person with its own agent session, kept out of the person's chat list; its last answer is
-- reported back into the chat it came from when its turn ends.
CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    -- The chat the bot was in when it opened the thread; the report goes back there.
    parent TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    -- The thread's own chat.
    chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    task TEXT NOT NULL,
    -- running | done | failed | stopped
    status TEXT NOT NULL,
    -- The final answer, or the reason it ended without one.
    report TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX threads_by_parent ON threads(parent, created_at);
CREATE INDEX threads_by_bot ON threads(bot, status);

-- Set for a thread's chat: the chat the thread was opened from.
ALTER TABLE chats ADD COLUMN thread_of TEXT;
