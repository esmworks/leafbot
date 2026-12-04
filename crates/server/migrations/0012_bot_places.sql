-- Where each person keeps a bot in their sidebar: pinned to the top or not, and its order. A bot's group stays on the
-- bot (its owner's), but those it is shared with pin and order it too, so this is kept per person.
CREATE TABLE bot_places (
    person TEXT NOT NULL,
    bot TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (person, bot)
);
