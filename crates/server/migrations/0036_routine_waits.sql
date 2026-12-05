-- A run can wait at a step (a number of minutes, or the person's approval) and go on later, even after the server
-- restarted: when the wait ends, and what reached the step, so it can be passed on.
ALTER TABLE routine_runs ADD COLUMN resume_at INTEGER;
ALTER TABLE routine_runs ADD COLUMN held TEXT;
CREATE INDEX routine_runs_waiting ON routine_runs (resume_at) WHERE status = 'waiting';
-- What a watched page read the last time, as a fingerprint, so an unchanged page skips the run.
ALTER TABLE routines ADD COLUMN watch_hash TEXT;
