-- A person may link more than one WhatsApp account (their own number and a firm's line), so a link gets an id of its
-- own. The link that works now is carried over as it is: its device file keeps its name and place, so it stays linked.
CREATE TABLE whatsapp_links_by_id (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    -- The name of the working device's file, without `.sqlite`; none until a link finishes, and again once WhatsApp
    -- removed the device.
    device TEXT,
    -- The linked account's number (digits, with the country code) and the name it goes by on WhatsApp.
    number TEXT,
    name TEXT,
    -- Why the link stopped or did not finish, as a short word the apps put in words; none while it works.
    error TEXT,
    -- Which chats are read and kept: `none` (nothing, until the person chooses), `all` (every direct chat but those set
    -- aside) or `chosen` (only the chats the person picked). Groups are read only once picked, whatever this says.
    reads TEXT NOT NULL DEFAULT 'none',
    created_at INTEGER NOT NULL
);
INSERT INTO whatsapp_links_by_id (id, person, device, number, name, error, created_at)
    SELECT lower(hex(randomblob(16))), person, device, number, name, error, created_at FROM whatsapp_links;
DROP TABLE whatsapp_links;
ALTER TABLE whatsapp_links_by_id RENAME TO whatsapp_links;
CREATE INDEX whatsapp_links_person ON whatsapp_links (person);

-- The chats a link has seen or the person named. A direct chat is known by the other side's number (digits with the
-- country code), or by its WhatsApp address when the number is hidden; a group by its address, ending `@g.us`.
CREATE TABLE whatsapp_chats (
    link TEXT NOT NULL REFERENCES whatsapp_links(id) ON DELETE CASCADE,
    chat TEXT NOT NULL,
    group_chat INTEGER NOT NULL DEFAULT 0,
    -- The group's subject, or the name the other side goes by.
    name TEXT,
    -- What the person set for this chat: `read` or `skip`; none follows the link's `reads`.
    rule TEXT,
    -- When the newest message kept for it came, in Unix milliseconds.
    last_at INTEGER,
    PRIMARY KEY (link, chat)
);

-- The messages kept of the chats a link reads, for as long as the server keeps them.
CREATE TABLE whatsapp_messages (
    link TEXT NOT NULL,
    chat TEXT NOT NULL,
    -- WhatsApp's id of the message, which names it within its chat.
    id TEXT NOT NULL,
    -- The sender's number (digits) when known, and the name they go by.
    sender TEXT,
    sender_name TEXT,
    -- Written from the linked account itself (on the phone, or sent from here).
    from_me INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    -- The message looked like a one-time code and its words were not kept.
    withheld INTEGER NOT NULL DEFAULT 0,
    -- The id of the message this one answers.
    quoted TEXT,
    -- A file sent with it: its name and type, and where it is kept under the link's media folder (none when it could
    -- not be fetched; `file_error` says why).
    file_name TEXT,
    file_mime TEXT,
    file TEXT,
    file_error TEXT,
    PRIMARY KEY (link, chat, id),
    FOREIGN KEY (link, chat) REFERENCES whatsapp_chats (link, chat) ON DELETE CASCADE
);
CREATE INDEX whatsapp_messages_at ON whatsapp_messages (link, chat, at);
CREATE INDEX whatsapp_messages_kept ON whatsapp_messages (at);

-- Messages a bot wrote to send from a link. One the person must allow waits here as a draft until they press Send,
-- which sends exactly these words to exactly this chat.
CREATE TABLE whatsapp_drafts (
    id TEXT PRIMARY KEY,
    link TEXT NOT NULL REFERENCES whatsapp_links(id) ON DELETE CASCADE,
    chat TEXT NOT NULL,
    text TEXT NOT NULL,
    -- The bot that wrote it, and the routine whose run did, if one.
    bot TEXT,
    routine TEXT,
    -- `draft` (waits for the person), `sending`, `sent`, `failed` or `dropped`.
    state TEXT NOT NULL,
    error TEXT,
    -- WhatsApp's id of the sent message.
    message TEXT,
    -- Sent without a press, by a routine allowed to answer the chat that started it; these are what the hourly limit
    -- counts.
    auto INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    done_at INTEGER
);
CREATE INDEX whatsapp_drafts_link ON whatsapp_drafts (link, state);
