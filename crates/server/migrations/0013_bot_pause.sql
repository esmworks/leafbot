-- When the bot's owner paused it; none while it works. A paused bot starts no turn and runs no routine; what is
-- written to it waits until it is resumed.
ALTER TABLE bots ADD COLUMN paused_at INTEGER;
