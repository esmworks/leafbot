-- Tables a bot keeps its own data in, and dashboards that show them. A table's columns are JSON
-- (`protocol::TableColumn`s); a row's values are a JSON object keyed by column name, checked against the column
-- types when written. A dashboard's tiles are JSON too: what each reads and how, never the numbers, which are worked out
-- when the dashboard is read.
CREATE TABLE bot_tables (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    columns TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
-- A bot shared with several people keeps each one's tables apart, names included.
CREATE UNIQUE INDEX bot_tables_by_name ON bot_tables(owner, bot, lower(name));

CREATE TABLE bot_table_rows (
    id TEXT PRIMARY KEY,
    tbl TEXT NOT NULL REFERENCES bot_tables(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX bot_table_rows_by_table ON bot_table_rows(tbl, created_at);

CREATE TABLE dashboards (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id),
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    tiles TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX dashboards_by_name ON dashboards(owner, bot, lower(name));
