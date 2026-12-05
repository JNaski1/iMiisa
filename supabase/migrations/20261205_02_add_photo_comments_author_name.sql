BEGIN;

ALTER TABLE public.photo_comments
  ADD COLUMN IF NOT EXISTS author_name text;

COMMIT;
