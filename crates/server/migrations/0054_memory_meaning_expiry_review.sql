-- A note can run out: it is left out of what the bot is given and of search from this time on (Unix milliseconds),
-- but stays listed so the person sees it and decides.
ALTER TABLE notes ADD COLUMN expires_at INTEGER;
-- When a search last returned the note, so notes that are never found can be told from those that help.
ALTER TABLE notes ADD COLUMN used_at INTEGER;
-- The text's meaning as a vector (f32, little endian, length 1) and a hash of the model and text it was made from;
-- a note whose hash differs from the current one is made again.
ALTER TABLE notes ADD COLUMN embedding BLOB;
ALTER TABLE notes ADD COLUMN embedding_key TEXT;

-- Per person. The embeddings model, `provider/model`, is empty (off) until the person chooses one, because the text
-- of their notes goes to that provider. How often a bot goes over a chat to update its notes: after this many of the
-- person's turns; 0 is never.
ALTER TABLE people ADD COLUMN memory_embeddings TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN memory_review_every INTEGER NOT NULL DEFAULT 20;

-- Where a chat stands in the bot's review of it: the person's turns since the last one, and the time of the last
-- message that was gone over. The time, not a message id, because messages can be deleted and rewound.
CREATE TABLE memory_reviews (
    chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    turns INTEGER NOT NULL DEFAULT 0,
    reviewed_until INTEGER NOT NULL DEFAULT 0
);
