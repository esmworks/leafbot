-- A chat in which another bot writes to this one, for one person: the bot that writes. A person's own chats have
-- none. One such chat per person, bot and writing bot.
ALTER TABLE chats ADD COLUMN from_bot TEXT REFERENCES bots(id);
CREATE UNIQUE INDEX chats_from_bot ON chats(owner, bot, from_bot) WHERE from_bot IS NOT NULL;

-- A manager bot may read the chats of its person's other bots.
ALTER TABLE bots ADD COLUMN manager INTEGER NOT NULL DEFAULT 0;
