-- The looks at a bot's folder before and after each person's turn, kept in a git repository of the server's own,
-- so rewinding the chat puts back the files its turns changed.
CREATE TABLE turn_files (
    turn TEXT PRIMARY KEY,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    folder TEXT NOT NULL,
    start_commit TEXT NOT NULL,
    end_commit TEXT,
    started_at INTEGER NOT NULL
);
CREATE INDEX turn_files_chat ON turn_files (chat, started_at);
CREATE INDEX turn_files_folder ON turn_files (folder, started_at);
