-- OpenAPI documents a person added for their bots to call (`api_operations`, `api_call`). Requests go to `base_url`
-- with the vault key named in `key_name`, through the same path as `api_request`.
CREATE TABLE api_documents (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    title TEXT NOT NULL,
    spec_url TEXT,
    base_url TEXT NOT NULL,
    key_name TEXT,
    -- The operations read from the document, as JSON: method, path, parameters and a short body schema each.
    operations TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    UNIQUE (owner, name)
);
