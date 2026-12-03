-- Passages of the files in a bot's folders, so a bot can search its library by meaning.
CREATE TABLE IF NOT EXISTS "library_chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"folder" text NOT NULL,
	"path" text NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"file_mtime" double precision NOT NULL,
	"file_size" integer NOT NULL,
	"file_hash" text NOT NULL,
	"embedding" real[],
	"embedding_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "library_chunks_file_idx" ON "library_chunks" USING btree ("folder","path","position");
