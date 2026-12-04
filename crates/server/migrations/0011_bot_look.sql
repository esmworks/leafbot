-- A bot's own colour (`#rrggbb`), drawn under its face instead of one picked from its id, and a line saying what it
-- does, shown beside its name. Both are optional; a bot without them looks as before.
ALTER TABLE bots ADD COLUMN color TEXT;
ALTER TABLE bots ADD COLUMN description TEXT;
