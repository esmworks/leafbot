-- What each turn used, one row per model, as one turn can call several. The row keeps its bot, the person the
-- turn worked for (the chat's owner) and when it ended, so spending is added up without the chat, and a limit
-- holds whatever happens to the chat later.
CREATE TABLE turn_usage (
    turn TEXT NOT NULL,
    model TEXT NOT NULL,
    bot TEXT NOT NULL,
    person TEXT NOT NULL,
    engine TEXT NOT NULL,
    -- Input the prompt cache did not hold; the four counts add up to all the model took and gave.
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    -- US dollars, from the engine or else the price list; NULL when neither knew the model.
    cost_usd REAL,
    at INTEGER NOT NULL,
    PRIMARY KEY (turn, model)
);
CREATE INDEX turn_usage_at ON turn_usage(at);
CREATE INDEX turn_usage_bot ON turn_usage(bot, at);
CREATE INDEX turn_usage_person ON turn_usage(person, at);
CREATE INDEX turns_ended ON turns(ended_at);

-- The server's own settings, by name: `timezone` (the day and month spending is counted in), and the server's
-- `daily_limit_usd` and `monthly_limit_usd`.
CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Spending limits in US dollars; NULL is none.
ALTER TABLE bots ADD COLUMN daily_limit_usd REAL;
ALTER TABLE bots ADD COLUMN monthly_limit_usd REAL;
ALTER TABLE people ADD COLUMN monthly_limit_usd REAL;
