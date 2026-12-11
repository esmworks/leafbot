-- The bot that last had a name it gave up, so that bot alone may take it back.
ALTER TABLE bot_mail_names ADD COLUMN last_bot TEXT;
-- What a mail took with its files, so a bot's mail is held to so many bytes: anyone can write to its address.
ALTER TABLE bot_mails ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
-- Each turn's usage looks up the run it belonged to by the turn.
CREATE INDEX routine_run_turns_turn ON routine_run_turns (turn);
