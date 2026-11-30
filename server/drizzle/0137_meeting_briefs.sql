ALTER TABLE "follow_ups" ADD COLUMN "source_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "follow_ups_source_idx" ON "follow_ups" USING btree ("user_id","source_key");