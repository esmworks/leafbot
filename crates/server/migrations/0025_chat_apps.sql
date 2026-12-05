-- A bot can be reached from Slack, Discord and Microsoft Teams the way it is from Telegram: its owner gives it an app's tokens
-- and pairs their own account with a single-use code they send the app in a direct message; what that account
-- writes there becomes the owner's messages in one chat of the bot.
CREATE TABLE chat_app_links (
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    -- `slack`, `discord` or `teams`.
    kind TEXT NOT NULL CHECK (kind IN ('slack', 'discord', 'teams')),
    -- The bot token (Slack's `xoxb-`, Discord's, Teams' Azure client secret), sealed with the server's secret key and
    -- bound to the bot.
    token BLOB NOT NULL,
    -- Slack's app-level token (`xapp-`) for Socket Mode, sealed the same way; none for Discord.
    app_token BLOB,
    -- The bot user the tokens belong to, as the platform named it (Teams: the Azure bot's Microsoft App ID).
    account_id TEXT NOT NULL,
    name TEXT NOT NULL,
    -- The person whose messages the paired account writes, and who is charged for them.
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- The account paired with the link; nobody else is read.
    paired_user TEXT,
    paired_name TEXT,
    -- The single-use code of the pairing while it is valid, and until when (Unix milliseconds).
    pair_code TEXT,
    pair_until INTEGER,
    -- The chat the paired account writes into; made on the first message and again on `!new`.
    chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
    -- The direct-message channel the answers go to (Teams: the conversation's id).
    dm TEXT,
    -- Teams only: the Azure tenant the token is asked from (none: multi-tenant), and the connector address the
    -- last validated message of the paired account came from, which the answers are sent to.
    tenant TEXT,
    service_url TEXT,
    -- The `created_at` of the last bot message sent, so none goes twice, also after a restart.
    delivered_at INTEGER NOT NULL DEFAULT 0,
    -- Why the link stopped listening, in English; none while it works.
    error TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (bot, kind)
);
-- One Slack, Discord or Teams app answers for one bot only.
CREATE UNIQUE INDEX chat_app_links_account ON chat_app_links(kind, account_id);
CREATE INDEX chat_app_links_chat ON chat_app_links(chat);
