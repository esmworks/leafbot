-- A person's connections to remote MCP servers (Gmail among them). The server is the MCP client: an agent reaches a
-- connection's tools through the server, so the token or the sign-in never reaches the agent or its files.
CREATE TABLE connections (
    id TEXT PRIMARY KEY,
    -- The person who added it; only their chats see its tools, also on a bot shared with others.
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- The agents' name for it: its tools are `mcp__<slug>__<tool>`. Unique among the owner's connections.
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    -- The catalog entry it was made from (`gmail`); none for an address the person gave.
    catalog TEXT,
    -- The server's Streamable HTTP endpoint.
    url TEXT NOT NULL,
    -- `none`, `token` or `oauth`.
    auth TEXT NOT NULL,
    -- A JSON object sealed with the server's secret key and bound to the connection: the token, the extra headers,
    -- the OAuth client and tokens. Never sent to an app or an agent.
    secrets BLOB,
    -- `connected`, `signed_out` or `error`.
    status TEXT NOT NULL,
    -- Why it is not connected, in English; none while it works.
    error TEXT,
    -- The tools the server listed when last read, as JSON: [{name, title, description, inputSchema, enabled}].
    tools TEXT NOT NULL DEFAULT '[]',
    -- Whether every bot of the owner sees it; otherwise only the bots in `connection_bots`.
    all_bots INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX connections_slug ON connections(owner, slug);

-- The bots that see a connection whose `all_bots` is off.
CREATE TABLE connection_bots (
    connection TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    PRIMARY KEY (connection, bot)
);
