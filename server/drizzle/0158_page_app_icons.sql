-- A bot draws an icon for each app it saves; apps saved before keep their letter tile.
ALTER TABLE "page_apps" ADD COLUMN IF NOT EXISTS "icon" text;
