-- The routine run a turn belonged to, kept on what it used: a routine's run history is cut to its latest runs, and a
-- routine that runs every few minutes would otherwise show only the cost of those.
ALTER TABLE turn_usage ADD COLUMN routine TEXT;
ALTER TABLE turn_usage ADD COLUMN run TEXT;
UPDATE turn_usage SET
    run = (SELECT t.run FROM routine_run_turns t WHERE t.turn = turn_usage.turn LIMIT 1),
    routine = (SELECT r.routine FROM routine_run_turns t JOIN routine_runs r ON r.id = t.run WHERE t.turn = turn_usage.turn LIMIT 1);
CREATE INDEX turn_usage_routine ON turn_usage(routine, at) WHERE routine IS NOT NULL;
