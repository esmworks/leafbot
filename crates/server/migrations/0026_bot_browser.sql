-- Whether the bot has a browser of its own to open pages with; only its owner turns it on.
ALTER TABLE bots ADD COLUMN browser INTEGER NOT NULL DEFAULT 0;
