-- Chinese, Japanese and Korean are written without spaces, so the search index kept a whole run of them as one word
-- and a word inside it was never found. Such text is now indexed a character at a time. The rows already indexed
-- that hold any of it are listed here and indexed again as the server opens the database (`search::refold`).
CREATE TABLE IF NOT EXISTS search_refold (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    PRIMARY KEY (kind, id)
);
INSERT OR IGNORE INTO search_refold SELECT 'message', id FROM messages WHERE text GLOB '*[⺀-鿿가-힯豈-﫿ｦ-ﾟ]*';
INSERT OR IGNORE INTO search_refold SELECT 'note', id FROM notes WHERE text GLOB '*[⺀-鿿가-힯豈-﫿ｦ-ﾟ]*';
INSERT OR IGNORE INTO search_refold SELECT 'meeting', id FROM meetings
    WHERE (title || ' ' || transcript || ' ' || coalesce(minutes, '')) GLOB '*[⺀-鿿가-힯豈-﫿ｦ-ﾟ]*';
