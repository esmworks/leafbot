-- The addresses, or @domains, a bot may mail without a card, as a JSON list.
ALTER TABLE bots ADD COLUMN mail_recipients TEXT NOT NULL DEFAULT '[]';
