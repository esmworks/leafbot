-- The bot a person talks to in their WhatsApp "Message yourself" chat, and the chat of that bot the words go to.
CREATE TABLE whatsapp_talk (
    link TEXT PRIMARY KEY,
    bot TEXT NOT NULL,
    chat TEXT NOT NULL,
    delivered_at INTEGER NOT NULL DEFAULT 0
);
