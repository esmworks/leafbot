-- A bot connected to Slack, Discord or Teams answers in channels and groups too: where the paired account calls it
-- (mentions it), that conversation becomes a chat of the bot of its own, and the bot's answers go back there.
-- One row is one such conversation: a Slack thread, a Discord reply chain, a Teams group chat or channel thread.
CREATE TABLE chat_app_channels (
    bot TEXT NOT NULL,
    kind TEXT NOT NULL,
    -- Slack's or Discord's channel id; Teams' conversation id, which names a channel's thread on its own.
    channel TEXT NOT NULL,
    -- What ties the conversation together inside the channel: Slack's `thread_ts`, the first message of a Discord
    -- reply chain; empty for Teams.
    root TEXT NOT NULL,
    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    -- The place's name as the platform shows it (`#general`), when the app may read it.
    name TEXT,
    -- The `created_at` of the last bot message sent there, so none goes twice, also after a restart.
    delivered_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (bot, kind, channel, root),
    FOREIGN KEY (bot, kind) REFERENCES chat_app_links(bot, kind) ON DELETE CASCADE
);
CREATE INDEX chat_app_channels_chat ON chat_app_channels(chat);
