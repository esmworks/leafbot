-- A folder on the server's computer the bot works in for its owner, instead of its own; none for its own. Only the
-- bot's owner sets it, and only when they run the server or administer it.
ALTER TABLE bots ADD COLUMN project_dir TEXT;
