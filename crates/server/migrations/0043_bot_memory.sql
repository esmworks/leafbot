-- Whether the bot reads and keeps notes; off, it works from each chat alone and sees none of its person's notes.
ALTER TABLE bots ADD COLUMN memory INTEGER NOT NULL DEFAULT 1;
