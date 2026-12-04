-- Files sent with messages. The bytes are in `<data>/files/<sha256>`, named by their content, so the database and
-- its backups stay small and the same file sent twice is kept once.
CREATE TABLE files (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    sha256 TEXT NOT NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX files_owner ON files(owner);
