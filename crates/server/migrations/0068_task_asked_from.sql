-- The chat whose bot opened a task for another bot: told what came of it when the work ends.
ALTER TABLE tasks ADD COLUMN asked_from TEXT;
