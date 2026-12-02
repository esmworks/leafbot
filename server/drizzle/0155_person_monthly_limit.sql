-- An admin can limit what the turns that work for one invited person may spend in a month.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "monthly_limit_usd" double precision;
