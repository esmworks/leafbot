-- People the owner allowed to talk with a bot on Slack, Discord or Teams besides themselves (`chatapp_guests.rs`).
CREATE TABLE chat_app_guests (
    bot TEXT NOT NULL,
    kind TEXT NOT NULL,
    -- The platform's id of the person.
    user TEXT NOT NULL,
    -- Their name as the owner was told it, which `!remove` takes.
    name TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (bot, kind, user),
    FOREIGN KEY (bot, kind) REFERENCES chat_app_links(bot, kind) ON DELETE CASCADE
);

-- The chats a guest talks in: the bot only talks there, with no tools and none of the owner's notes. A chat stays a
-- guest's after the guest is removed, since what they wrote is still in it.
CREATE TABLE guest_chats (
    chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    name TEXT NOT NULL
);
