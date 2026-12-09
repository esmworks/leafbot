-- A person's contact details (name, email, phone, address) that bots fill into a form on a site the person agreed to,
-- with `browser_fill_contact`. A copy of the database alone does not show them.
CREATE TABLE contact_details (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- What the person calls them, like "Home" or "Work"; empty to go by the name in them.
    label TEXT NOT NULL,
    -- The parts as JSON, sealed with the server's secret key and bound to the row's id and owner.
    secret BLOB NOT NULL,
    -- The sites they may be filled on without asking again, as a JSON list, sealed and bound the same way.
    sites BLOB,
    -- When to use them, in the person's words.
    note TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE INDEX contact_details_owner ON contact_details(owner);
