-- The model a run's chat agent is on while a step with a model of its own runs (none: the routine's, else the
-- bot's). Kept on the run so a restarted agent picks it up, and cleared when the step or the run ends.
ALTER TABLE routine_runs ADD COLUMN step_model TEXT;

-- What a step's smart condition was answered ("yes" or "no"), so a run that goes on again does not ask twice.
CREATE TABLE routine_asks (
    run TEXT NOT NULL REFERENCES routine_runs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    answer TEXT NOT NULL,
    PRIMARY KEY (run, position)
);
