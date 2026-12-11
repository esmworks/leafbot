-- A trap key guards nothing and is sent nowhere (`canary.rs`): the person makes it up and bots see it like their
-- other keys, so a bot that uses it, or reaches its address, is being steered by something it read.
ALTER TABLE vault_keys ADD COLUMN trap INTEGER NOT NULL DEFAULT 0;
