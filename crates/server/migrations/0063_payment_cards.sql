-- A person's payment cards, typed by the server into a checkout page with `browser_fill_card` on a site the person
-- agreed to. The number, security code and name on the card are sealed; what shows the card in the list (its network,
-- last four digits and expiry) is not.
CREATE TABLE payment_cards (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    brand TEXT NOT NULL,
    last4 TEXT NOT NULL,
    exp_month INTEGER NOT NULL,
    exp_year INTEGER NOT NULL,
    -- The number, security code and name as JSON, sealed with the server's secret key and bound to the row's id and owner.
    secret BLOB NOT NULL,
    has_cvc INTEGER NOT NULL,
    -- The sites it may be filled on without asking again, as a JSON list, sealed and bound the same way.
    sites BLOB,
    note TEXT,
    -- A site's refusal the bot reported, as JSON (reason, site, at), until the person reads it or changes the card.
    problem TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE INDEX payment_cards_owner ON payment_cards(owner);
