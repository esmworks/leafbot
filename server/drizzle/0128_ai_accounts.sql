CREATE TABLE "ai_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"secret" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "account" text;--> statement-breakpoint
CREATE INDEX "ai_accounts_provider_idx" ON "ai_accounts" USING btree ("provider");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_accounts_default_uq" ON "ai_accounts" USING btree ("provider") WHERE "ai_accounts"."is_default";