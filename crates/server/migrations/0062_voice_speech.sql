-- Per person. The text-to-speech model, `provider/model`, and the voice it speaks in are empty until the person
-- chooses them: the words read aloud go to that provider, with their own key, and until then the device reads them.
ALTER TABLE people ADD COLUMN speech TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN speech_voice TEXT NOT NULL DEFAULT '';
