-- Cards a bot shows in a chat during a turn: questions and forms it waits on, and statuses it keeps up to date.
-- The spec and the answer are JSON in the shape of `protocol::CardSpec` and `protocol::CardAnswer`; a secret
-- answer goes only to the waiting bot and is never written here.
CREATE TABLE cards (
    id TEXT PRIMARY KEY,
    chat TEXT NOT NULL REFERENCES chats(id),
    turn TEXT NOT NULL,
    bot TEXT NOT NULL,
    spec TEXT NOT NULL,
    state TEXT NOT NULL,
    answer TEXT,
    created_at INTEGER NOT NULL,
    answered_at INTEGER
);
CREATE INDEX cards_waiting ON cards(chat) WHERE state = 'pending';
