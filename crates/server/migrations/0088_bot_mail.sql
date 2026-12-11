-- The mail relay: the domain bots' addresses are under and its secret, sealed with the server's key.
CREATE TABLE mail_relay (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    domain TEXT NOT NULL DEFAULT '',
    secret BLOB
);
-- The names before the `@`. A name outlives the bot that had it, and never passes to another: mail meant for the
-- one that gave it up is dropped rather than read by a newcomer.
CREATE TABLE bot_mail_names (
    name TEXT PRIMARY KEY,
    bot TEXT REFERENCES bots(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX bot_mail_names_bot ON bot_mail_names (bot) WHERE bot IS NOT NULL;
-- Mail that came to a bot's address. `attachments` lists the files ([{name, size, kept}]), kept in the bot's folder
-- under mail/<id>.
CREATE TABLE bot_mails (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    to_addr TEXT NOT NULL,
    from_addr TEXT NOT NULL,
    from_name TEXT NOT NULL,
    subject TEXT NOT NULL,
    text TEXT NOT NULL,
    message_id TEXT,
    attachments TEXT NOT NULL DEFAULT '[]',
    received_at INTEGER NOT NULL,
    read_at INTEGER
);
CREATE UNIQUE INDEX bot_mails_message ON bot_mails (bot, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX bot_mails_bot ON bot_mails (bot, received_at);
