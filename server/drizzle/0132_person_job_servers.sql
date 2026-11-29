ALTER TABLE "person_jobs" ADD COLUMN "keep" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "person_jobs" ADD COLUMN "ports" jsonb DEFAULT '[]'::jsonb NOT NULL;