-- A person's WhatsApp, linked to the server as one of the account's linked devices. The device's keys are not here:
-- the WhatsApp library keeps them in a file of their own, `<data>/whatsapp/<person>/<device>.sqlite`, so a link
-- that is not finished never touches the device that works.
CREATE TABLE whatsapp_links (
    person TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
    -- The name of the working device's file, without `.sqlite`; none until a link finishes, and again once WhatsApp
    -- removed the device.
    device TEXT,
    -- The linked account's number (digits, with the country code) and the name it goes by on WhatsApp.
    number TEXT,
    name TEXT,
    -- Why the link stopped or did not finish, as a short word the apps put in words; none while it works.
    error TEXT,
    created_at INTEGER NOT NULL
);
