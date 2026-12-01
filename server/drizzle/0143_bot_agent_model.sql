-- A build of the coding-agent work before it reached main added this column as migration 0142;
-- a database it ran on already has it.
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "agent_model" text DEFAULT '' NOT NULL;
