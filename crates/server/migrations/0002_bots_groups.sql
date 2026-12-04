-- Groups of the sidebar; a bot is in at most one.
CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

ALTER TABLE bots ADD COLUMN group_id TEXT REFERENCES groups(id) ON DELETE SET NULL;
ALTER TABLE bots ADD COLUMN avatar TEXT;
ALTER TABLE bots ADD COLUMN instructions TEXT;
ALTER TABLE bots ADD COLUMN model TEXT;
-- An archived bot keeps its chats and messages but takes no new messages.
ALTER TABLE bots ADD COLUMN archived_at INTEGER;

-- Who may receive a change that belongs to no chat (a bot or a group): its owner. Chat changes are matched
-- through the chat.
ALTER TABLE events ADD COLUMN person TEXT;
