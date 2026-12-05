-- Phones that get a person's notices. `id` is the name the push relay gave the phone's token (the server never
-- keeps the token); `seal` is the key the phone made for this server, sealed with the server's secret key. A phone
-- paired as a device session goes when that session ends.
CREATE TABLE push_devices (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    session TEXT,
    level TEXT NOT NULL DEFAULT 'all',
    seal BLOB NOT NULL,
    name TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX push_devices_person ON push_devices(person);

-- Bots whose answers send a person no notices, until a time or for good (`until` NULL).
CREATE TABLE push_mutes (
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    until INTEGER,
    PRIMARY KEY (person, bot)
);
