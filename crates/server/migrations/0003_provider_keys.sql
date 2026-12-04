-- Keys a person gives for model providers, sealed with the server's secret key (AES-256-GCM, a fresh nonce
-- per write, bound to the owner and the provider). Never sent back to a client and never written to `events`.
CREATE TABLE provider_keys (
    owner TEXT NOT NULL REFERENCES people(id),
    provider TEXT NOT NULL,
    sealed BLOB NOT NULL,
    -- The endpoint of the person's own provider; a provider Pi knows uses its own address.
    base_url TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner, provider)
);
