-- A person's sign-ins to websites. A bot never reads one: `browser_login` types it into a sign-in form on the login's
-- own site, and `browser_code` types the code made from its authenticator secret.
CREATE TABLE vault_logins (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- The site it is for: a registrable domain like `example.com` (its subdomains too), or a host that has none,
    -- like `localhost`, matched alone.
    site TEXT NOT NULL,
    username TEXT NOT NULL,
    -- The password, sealed with the server's secret key and bound to the row's id, owner and site.
    secret BLOB NOT NULL,
    -- The authenticator (TOTP) secret, sealed apart from the password; none when the site asks for no code.
    totp BLOB,
    -- When to use it, in the person's words.
    note TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE UNIQUE INDEX vault_logins_site ON vault_logins(owner, site, username);
