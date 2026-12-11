-- A person sorts a bot's library into folders of their own (up to five levels), so what a long-used bot made and
-- was sent stays findable by subject rather than only by date. The folders and where each entry sits are the
-- person's alone; an entry is named by its key in the library (a file's id, a folder file's path, a page's link).
CREATE TABLE library_folders (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    -- Deleting a folder deletes the folders in it, and its entries go back to the top of the library.
    parent TEXT REFERENCES library_folders(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX library_folders_owner ON library_folders(person, bot);
CREATE TABLE library_placements (
    person TEXT NOT NULL,
    bot TEXT NOT NULL,
    item TEXT NOT NULL,
    folder TEXT NOT NULL REFERENCES library_folders(id) ON DELETE CASCADE,
    PRIMARY KEY (person, bot, item)
);
CREATE INDEX library_placements_folder ON library_placements(folder);
