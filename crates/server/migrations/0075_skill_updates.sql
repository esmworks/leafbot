-- A proposal can change a skill the bot has, not only add a new one; the person then sees that it replaces it.
ALTER TABLE skill_suggestions ADD COLUMN updates INTEGER NOT NULL DEFAULT 0;
