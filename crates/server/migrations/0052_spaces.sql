-- Team spaces. A group with a kind is a space: it belongs to the server, not to its `owner` (kept as who made it), and
-- the bots in it are open to its members. A group without one stays its owner's folder, as before.
-- open: everyone sees it and may join; closed: everyone sees it and asks to join; secret: only its members and those
-- who manage the server see it.
ALTER TABLE groups ADD COLUMN kind TEXT;
-- Members may also change the space's bots, not only talk with them.
ALTER TABLE groups ADD COLUMN members_edit INTEGER NOT NULL DEFAULT 0;

CREATE TABLE space_members (
    space TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    person TEXT NOT NULL REFERENCES people(id),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (space, person)
);
CREATE INDEX space_members_by_person ON space_members(person);

-- Asking to join a closed space; one request per person and space, gone once answered.
CREATE TABLE space_requests (
    space TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    person TEXT NOT NULL REFERENCES people(id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (space, person)
);
