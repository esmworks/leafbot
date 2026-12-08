-- Per person. The speech-to-text model, `provider/model`, is empty (off) until the person chooses one, because the
-- audio of their recordings and voice notes goes to that provider, with their own key.
ALTER TABLE people ADD COLUMN transcription TEXT NOT NULL DEFAULT '';
