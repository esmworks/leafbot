-- Addresses mail is not sent to again: ones that bounced for good, and ones that asked to stop receiving a
-- sender's mailings. A mailing checks this list before it sends; a single mail only warns on its card.
CREATE TABLE "mail_suppressions" (
	"id" text PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"reason" text NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "mail_suppressions_key" ON "mail_suppressions" USING btree ("address","reason","scope");