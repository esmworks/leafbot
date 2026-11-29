CREATE TABLE "remote_servers" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"host" text NOT NULL,
	"port" integer DEFAULT 22 NOT NULL,
	"username" text NOT NULL,
	"host_key" text NOT NULL,
	"auth" text NOT NULL,
	"secret" text NOT NULL,
	"restricted" boolean DEFAULT false NOT NULL,
	"install_dir" text,
	"runtime" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "built_in" text;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "built_in_hash" text;--> statement-breakpoint
ALTER TABLE "remote_servers" ADD CONSTRAINT "remote_servers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "remote_servers_address_uq" ON "remote_servers" USING btree ("user_id","host","port");