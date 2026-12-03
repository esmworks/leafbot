-- Saved apps become the person's own: a copy of the page with data of its own, kept when the
-- bot that made it is deleted, and an archive to put them away in.
CREATE TABLE "page_app_state" (
	"app_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"size" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_app_state_app_id_key_pk" PRIMARY KEY("app_id","key")
);
--> statement-breakpoint
ALTER TABLE "page_apps" DROP CONSTRAINT "page_apps_bot_id_bots_id_fk";
--> statement-breakpoint
ALTER TABLE "page_apps" ALTER COLUMN "bot_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "page_apps" ADD COLUMN "file" text;--> statement-breakpoint
ALTER TABLE "page_apps" ADD COLUMN "copy_sha" text;--> statement-breakpoint
ALTER TABLE "page_apps" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "page_app_state" ADD CONSTRAINT "page_app_state_app_id_page_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."page_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_apps" ADD CONSTRAINT "page_apps_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;