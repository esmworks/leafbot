-- The chat a run writes in, chosen as it starts: the bot's main chat or the routine's own. A run that waits goes on
-- there whatever the routine says by then. Runs from before have none and wrote in the routine's chat.
ALTER TABLE routine_runs ADD COLUMN chat TEXT;
