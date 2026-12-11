-- Who a person's bots mail without a card is the person's to say once, not each bot's: the list moves from the bots
-- to the person, keeping what was set on any of their bots.
ALTER TABLE people ADD COLUMN mail_recipients TEXT NOT NULL DEFAULT '[]';
UPDATE people SET mail_recipients = (
    SELECT json_group_array(value) FROM (SELECT DISTINCT j.value FROM bots b, json_each(b.mail_recipients) j WHERE b.owner = people.id)
) WHERE EXISTS (SELECT 1 FROM bots b WHERE b.owner = people.id AND b.mail_recipients <> '[]');
ALTER TABLE bots DROP COLUMN mail_recipients;
