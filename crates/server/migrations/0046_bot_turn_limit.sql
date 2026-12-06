-- A bot's limit on what one turn spends, in US dollars; none for no limit.
ALTER TABLE bots ADD COLUMN turn_limit_usd REAL;
