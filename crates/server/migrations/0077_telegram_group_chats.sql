-- Each group (and forum topic) the paired account speaks to the bot in has a chat of its own, so a group sees only
-- what is said there and the private chat keeps its own history and answers. The link's single standing target
-- that group messages used to move goes: answers to the private chat go to the account's own chat again (a private
-- chat's id is the account's).
CREATE TABLE telegram_group_chats (
    bot TEXT NOT NULL REFERENCES telegram_links(bot) ON DELETE CASCADE,
    tg_chat INTEGER NOT NULL,
    -- The forum topic, 0 for a group without topics.
    tg_thread INTEGER NOT NULL DEFAULT 0,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    -- The account's last message there, which answers reply to.
    reply INTEGER,
    delivered_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bot, tg_chat, tg_thread)
);
CREATE INDEX telegram_group_chats_chat ON telegram_group_chats(chat);
UPDATE telegram_links SET tg_chat = paired_user WHERE paired_user IS NOT NULL;
ALTER TABLE telegram_links DROP COLUMN tg_thread;
ALTER TABLE telegram_links DROP COLUMN tg_reply;
