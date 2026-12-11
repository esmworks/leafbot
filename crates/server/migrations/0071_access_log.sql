-- Who changed who may do what on the server, and when: field names and a target's name, never a value.
CREATE TABLE access_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor TEXT,
    actor_name TEXT,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    name TEXT,
    fields TEXT NOT NULL DEFAULT '[]'
);
