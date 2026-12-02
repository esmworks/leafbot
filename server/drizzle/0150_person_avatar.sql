-- A person's own picture, kept like a bot's: a small raster image as a data URL. Null means none.
ALTER TABLE "users" ADD COLUMN "avatar" text;
