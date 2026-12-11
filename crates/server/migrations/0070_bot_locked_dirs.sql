-- Folders a bot reads but changes nothing in, as a JSON list of full paths.
ALTER TABLE bots ADD COLUMN locked_dirs TEXT NOT NULL DEFAULT '[]';
