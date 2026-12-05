-- Pages a bot made (an HTML file in its folder) and showed in a chat, and the data each page keeps. A page is its
-- person's own copy: kept here whole, so it stays when the file or the bot that made it goes. One row for each page
-- file of a bot, so showing it again brings the same app up to date and keeps its data. `saved_at` is set once the
-- person keeps it among their apps. `token` is the secret part of the page's address: it opens this page and its
-- data, nothing else.
CREATE TABLE apps (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT REFERENCES bots(id) ON DELETE SET NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    page TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    saved_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX apps_by_page ON apps(owner, bot, path);
CREATE INDEX apps_saved ON apps(owner, saved_at);

-- What a page keeps, as its own `localStorage` would: text values by key.
CREATE TABLE app_state (
    app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (app, key)
);
