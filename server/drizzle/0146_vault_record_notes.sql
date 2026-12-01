-- A note on a saved login, card or contact record says when the bot should use it; a card also
-- carries a warning the server sets when a site turns it down.
ALTER TABLE "contact_details" ADD COLUMN "note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_cards" ADD COLUMN "note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_cards" ADD COLUMN "problem" jsonb;--> statement-breakpoint
ALTER TABLE "vault_logins" ADD COLUMN "note" text DEFAULT '' NOT NULL;