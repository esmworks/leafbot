ALTER TABLE "memories" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "links" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "address" text;