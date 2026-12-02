-- A routine can start from the person's calendar, before a meeting starts or after it ends.
ALTER TABLE "routines" ADD COLUMN IF NOT EXISTS "calendar_trigger" jsonb;
