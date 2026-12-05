-- Whether the bot has a computer of its own (a Docker container) to run commands in, and the image it is made
-- from; only the bot's owner changes either. No image means the server's default.
ALTER TABLE bots ADD COLUMN computer INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bots ADD COLUMN computer_image TEXT;
