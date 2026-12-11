-- The secret address a person's calendar app reads their coming routine runs from.
CREATE TABLE routine_feeds (
    person TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);
