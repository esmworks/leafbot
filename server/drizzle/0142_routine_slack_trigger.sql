-- A routine can start on each new message in a Slack channel its person is in, so an alert another
-- app posts there (Sentry, PagerDuty) or a team's request reaches the bot when it comes.
ALTER TABLE "routines" ADD COLUMN "slack_trigger" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "slack_filter" text DEFAULT '' NOT NULL;