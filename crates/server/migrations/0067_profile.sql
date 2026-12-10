-- What a person tells their bots about themselves (JSON, `protocol::Profile`), and their picture as a data URL.
ALTER TABLE people ADD COLUMN profile TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN photo TEXT;
