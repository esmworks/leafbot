CREATE TABLE "conversation_evaluations" (
	"id" text PRIMARY KEY NOT NULL,
	"bot_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"through_at" timestamp with time zone NOT NULL,
	"checks" jsonb NOT NULL,
	"fields" jsonb NOT NULL,
	"flagged" boolean DEFAULT false NOT NULL,
	"cost_usd" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "evaluation" jsonb;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "evaluation_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_evaluations" ADD CONSTRAINT "conversation_evaluations_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_evaluations" ADD CONSTRAINT "conversation_evaluations_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_evaluations_thread_idx" ON "conversation_evaluations" USING btree ("thread_id","through_at");--> statement-breakpoint
CREATE INDEX "conversation_evaluations_bot_idx" ON "conversation_evaluations" USING btree ("bot_id","created_at");