CREATE TABLE "tunnel_tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"until" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "tunnel_tickets_until_idx" ON "tunnel_tickets" USING btree ("until");