-- The time a routine was due when the page it checks first held it back and it looks again a little later: each
-- look after it counts from that time, so it stops looking once the hour is over. NULL when it is not looking again.
ALTER TABLE routines ADD COLUMN checking_since INTEGER;
