-- A bot can be reached from Telegram: its owner gives it a Telegram bot's token and pairs their own Telegram account
-- with it, and the words that account writes to the Telegram bot become the owner's messages in one chat of the bot.
CREATE TABLE telegram_links (
    bot TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
    -- The token BotFather gave, sealed with the server's secret key and bound to the bot.
    token BLOB NOT NULL,
    -- The Telegram bot the token belongs to, as `getMe` named it.
    account_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    name TEXT NOT NULL,
    -- The person whose messages the paired account writes, and who is charged for them.
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- The Telegram user paired with the link; nobody else is read.
    paired_user INTEGER,
    paired_name TEXT,
    -- The paired account's language as Telegram gives it (`tr`, `en-US`), for what the server itself says there.
    language TEXT,
    -- The single-use code of the pairing link while it is valid, and until when (Unix milliseconds).
    pair_code TEXT,
    pair_until INTEGER,
    -- The chat the paired account writes into; made on the first message and again on `/new`.
    chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
    -- The private Telegram chat the answers go to.
    tg_chat INTEGER,
    -- The next update to ask Telegram for, kept once an update is handled.
    cursor INTEGER NOT NULL DEFAULT 0,
    -- The `created_at` of the last bot message sent to Telegram, so none goes twice, also after a restart.
    delivered_at INTEGER NOT NULL DEFAULT 0,
    -- Why the link stopped listening, in English; none while it works.
    error TEXT,
    created_at INTEGER NOT NULL
);
-- One Telegram bot answers for one bot only.
CREATE UNIQUE INDEX telegram_links_account ON telegram_links(account_id);
