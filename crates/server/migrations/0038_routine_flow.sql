-- Where a routine's boxes sit on its flow view, and the notes written there; only the view reads them.
ALTER TABLE routines ADD COLUMN layout TEXT NOT NULL DEFAULT '{}';
ALTER TABLE routines ADD COLUMN notes TEXT NOT NULL DEFAULT '[]';
