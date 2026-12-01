-- The voice a bot's replies are read aloud in, by the speech service's id for it. Empty reads them in the
-- person's chosen voice, or the server's.
ALTER TABLE "bots" ADD COLUMN "voice" text DEFAULT '' NOT NULL;
