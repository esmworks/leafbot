-- Per person. The provider and model that make the pictures and videos the person's bots make, `provider/model`;
-- empty is the first provider with a key, with its usual model, as before these could be chosen.
ALTER TABLE people ADD COLUMN image_model TEXT NOT NULL DEFAULT '';
ALTER TABLE people ADD COLUMN video_model TEXT NOT NULL DEFAULT '';
