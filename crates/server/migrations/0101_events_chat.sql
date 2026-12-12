-- Deleting a message, a reaction or a chat removes its entries from the change log by chat; without an index each of
-- those read the whole log.
CREATE INDEX IF NOT EXISTS events_chat ON events(chat);
