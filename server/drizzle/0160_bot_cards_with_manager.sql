-- Whether a bot that reports to a manager has its cards wait with the manager (as until now) or in
-- its own conversation, under its own name.
ALTER TABLE "bots" ADD COLUMN "cards_with_manager" boolean DEFAULT true NOT NULL;