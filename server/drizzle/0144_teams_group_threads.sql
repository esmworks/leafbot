-- The Teams bot answers in group chats and channel threads when mentioned: each such place is a team
-- conversation per bot named there, and someone with no link is told once what linking adds.
CREATE TABLE "teams_guests" (
	"teams_user_id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teams_threads" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"bot_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"service_url" text NOT NULL,
	"team_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "teams_threads" ADD CONSTRAINT "teams_threads_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams_threads" ADD CONSTRAINT "teams_threads_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "teams_threads_uq" ON "teams_threads" USING btree ("conversation_id","bot_id");