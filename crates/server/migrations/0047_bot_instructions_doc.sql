-- A document at an address that a bot's instructions come from: its address, when it was last read and why that
-- failed, its text waiting for a yes, and a digest of the last text taken or turned down, so it is not asked about
-- again.
ALTER TABLE bots ADD COLUMN instructions_url TEXT;
ALTER TABLE bots ADD COLUMN instructions_checked_at INTEGER;
ALTER TABLE bots ADD COLUMN instructions_error TEXT;
ALTER TABLE bots ADD COLUMN instructions_pending TEXT;
ALTER TABLE bots ADD COLUMN instructions_doc_hash TEXT;
