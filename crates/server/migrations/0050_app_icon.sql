-- An app's icon on the person's Apps page: SVG markup its bot drew, checked to draw as a plain picture. None shows the
-- first letter of its name on its bot's colour.
ALTER TABLE apps ADD COLUMN icon TEXT;
