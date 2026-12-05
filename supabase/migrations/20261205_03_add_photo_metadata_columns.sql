BEGIN;

ALTER TABLE public.daily_photos
  ADD COLUMN IF NOT EXISTS is_favorite boolean NOT NULL DEFAULT false;

ALTER TABLE public.daily_photos
  ADD COLUMN IF NOT EXISTS memory_caption text;

COMMIT;
