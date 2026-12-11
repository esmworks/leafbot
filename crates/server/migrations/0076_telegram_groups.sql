-- The paired account may talk to the bot in a group too; answers go where it last wrote: the group's forum topic,
-- if any, and as a reply to its message there, so the others in the group see what is answered.
ALTER TABLE telegram_links ADD COLUMN tg_thread INTEGER;
ALTER TABLE telegram_links ADD COLUMN tg_reply INTEGER;
