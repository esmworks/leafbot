-- The voice a bot's replies are read aloud in, by the name the reading device gives it; none for the device's own.
ALTER TABLE bots ADD COLUMN voice TEXT;
