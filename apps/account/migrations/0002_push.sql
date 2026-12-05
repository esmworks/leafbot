-- Phones a server registered for notices. The relay keeps the APNs token so the server never needs to; `id` is the
-- token's hash, which the server keeps and which works for that server alone. `environment` is learned on the first
-- notice (`production` or `sandbox`).
CREATE TABLE push_devices (
    server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    token TEXT NOT NULL,
    lang TEXT,
    environment TEXT,
    created_at INTEGER NOT NULL,
    last_sent_at INTEGER,
    PRIMARY KEY (server, id)
);
