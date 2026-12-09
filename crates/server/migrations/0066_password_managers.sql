-- Password managers a person connected (`password_managers`): bots sign in with the logins kept there. What a
-- manager is connected with is sealed in `secret`, bound to the row, its kind and its server.
CREATE TABLE password_managers (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    scope TEXT NOT NULL,
    server TEXT,
    secret BLOB NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    problem TEXT,
    read_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (owner, kind, scope)
);
