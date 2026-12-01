-- A routine can start on each new message in a Teams channel or group chat its person is in, as it can
-- for a Slack channel; the place is the one where the person asked the bot for it, so its name is kept.
ALTER TABLE "routines" ADD COLUMN "teams_trigger" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "teams_trigger_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "teams_filter" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "teams_threads" ADD COLUMN "name" text DEFAULT '' NOT NULL;