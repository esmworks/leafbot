-- The manager bot a bot reports to: the manager answers the questions its team asks their person. Cleared when that
-- bot stops being a manager.
ALTER TABLE bots ADD COLUMN reports_to TEXT;
