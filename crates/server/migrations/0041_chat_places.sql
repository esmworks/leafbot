-- How a chat sits in its owner's list of chats with a bot: an emoji before its name, kept above the others, put out
-- of the list until a time, or put away in the archive. Group chats are shared and keep none of these.
ALTER TABLE chats ADD COLUMN icon TEXT;
ALTER TABLE chats ADD COLUMN on_top INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN snoozed_until INTEGER;
ALTER TABLE chats ADD COLUMN archived_at INTEGER;
-- The note "start over" left in the chat: the bot's session began again there, and a later recap of the chat reads
-- only what came after it.
ALTER TABLE chats ADD COLUMN fresh_from TEXT;
