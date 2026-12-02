-- A mute that leaves the bot's cards, questions and failures on, and the manager a bot reports to.
-- Written to run again on a database a build of this branch already changed.
ALTER TABLE "bot_mutes" ADD COLUMN IF NOT EXISTS "keep_cards" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "manager_id" text;--> statement-breakpoint
ALTER TABLE "bots" DROP CONSTRAINT IF EXISTS "bots_manager_id_bots_id_fk";--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_manager_id_bots_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;
