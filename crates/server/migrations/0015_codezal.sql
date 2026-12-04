-- Bots that ran on the pi agent run on codezal, which takes the same provider/model names and the same keys.
UPDATE bots SET engine = 'codezal' WHERE engine = 'pi';
