-- A person can keep skills of their own beside the team's, under a name a team skill already has.
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'team' NOT NULL;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "user_id" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "skills" ADD CONSTRAINT "skills_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DROP INDEX IF EXISTS "skills_name_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "skills_name_uq" ON "skills" USING btree ("name") WHERE "skills"."scope" = 'team';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "skills_personal_name_uq" ON "skills" USING btree ("user_id","name") WHERE "skills"."scope" = 'personal';
