BEGIN;

ALTER TABLE public.photo_comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "allow insert own baby comments" ON public.photo_comments;
DROP POLICY IF EXISTS "baby scoped" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_select" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_insert" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_update" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_delete" ON public.photo_comments;

CREATE POLICY "photo_comments_select"
ON public.photo_comments
FOR SELECT
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos p
    WHERE p.id = photo_comments.photo_id
      AND p.baby_id = photo_comments.baby_id
  )
);

CREATE POLICY "photo_comments_insert"
ON public.photo_comments
FOR INSERT
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.daily_photos p
    WHERE p.id = photo_comments.photo_id
      AND p.baby_id = photo_comments.baby_id
  )
);

CREATE POLICY "photo_comments_update"
ON public.photo_comments
FOR UPDATE
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos p
    WHERE p.id = photo_comments.photo_id
      AND p.baby_id = photo_comments.baby_id
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.daily_photos p
    WHERE p.id = photo_comments.photo_id
      AND p.baby_id = photo_comments.baby_id
  )
);

CREATE POLICY "photo_comments_delete"
ON public.photo_comments
FOR DELETE
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos p
    WHERE p.id = photo_comments.photo_id
      AND p.baby_id = photo_comments.baby_id
  )
);

COMMIT;
