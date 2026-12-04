-- The board: tasks a person and their bots both work from. A task given to a bot starts it on the work in a chat
-- of the task's own; what the bot reports comes back as a comment. Each person has their own board, numbered
-- from 1.
CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    -- todo | in_progress | in_review | blocked | done | wont_do
    status TEXT NOT NULL DEFAULT 'todo',
    -- low | normal | high | urgent
    priority TEXT NOT NULL DEFAULT 'normal',
    bot TEXT REFERENCES bots(id),
    -- The chat its bot works on it in; made the first time it is started.
    chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
    -- Its place in its column, smallest first; a fraction, so a task put between two takes a place between theirs.
    position REAL NOT NULL DEFAULT 0,
    labels TEXT NOT NULL DEFAULT '[]',
    -- The bot that opened it; NULL when the person did.
    created_by_bot TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (owner, number)
);
CREATE INDEX tasks_by_chat ON tasks(chat);

CREATE TABLE task_comments (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    -- The bot that wrote it; NULL for the person.
    bot TEXT,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX task_comments_by_task ON task_comments(task, created_at);

-- Set for the chat a task is worked on in: the task. Such a chat is not among the person's own chats.
ALTER TABLE chats ADD COLUMN task TEXT;
