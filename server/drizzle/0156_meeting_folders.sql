-- A person can keep their meetings in folders of their own, and ask a question across a folder.
CREATE TABLE IF NOT EXISTS "meeting_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_folder_items" (
	"folder_id" text NOT NULL,
	"meeting_id" text NOT NULL,
	CONSTRAINT "meeting_folder_items_folder_id_meeting_id_pk" PRIMARY KEY("folder_id","meeting_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "meeting_folders" ADD CONSTRAINT "meeting_folders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "meeting_folder_items" ADD CONSTRAINT "meeting_folder_items_folder_id_meeting_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."meeting_folders"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "meeting_folder_items" ADD CONSTRAINT "meeting_folder_items_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_folders_user_idx" ON "meeting_folders" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_folder_items_meeting_idx" ON "meeting_folder_items" USING btree ("meeting_id");
