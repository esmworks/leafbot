-- A second model that looks at a step waiting on the person's yes and may add a line to its card; `claude` for
-- Claude's small model, none for no reviewer.
ALTER TABLE bots ADD COLUMN reviewer TEXT;
-- The reviewer's line on an approval card, written only when it found something to look at.
ALTER TABLE cards ADD COLUMN review TEXT;
