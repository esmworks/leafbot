-- The note about the person that keeps what a meeting decided, so writing the minutes again changes that note and
-- deleting the meeting forgets it; none while the minutes hold no decision.
ALTER TABLE meetings ADD COLUMN decisions_note TEXT;
