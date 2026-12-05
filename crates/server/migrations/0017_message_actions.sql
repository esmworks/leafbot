-- The message pinned over a chat, as JSON `{id, text}`; none when nothing is pinned.
ALTER TABLE chats ADD COLUMN pinned TEXT;
-- Set when the chat's agent session was started again (after a rewind, or for a forked chat): the next turn tells the
-- new session what was said so far, since the session itself remembers nothing of it.
ALTER TABLE chats ADD COLUMN handoff INTEGER NOT NULL DEFAULT 0;
