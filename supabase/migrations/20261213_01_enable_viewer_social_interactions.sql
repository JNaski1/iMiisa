BEGIN;

CREATE OR REPLACE FUNCTION public.set_photo_comment_author()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF auth.uid() IS NOT NULL AND new.created_by IS DISTINCT FROM old.created_by THEN
      RAISE EXCEPTION 'Comment author cannot be changed';
    END IF;
    new.author_name := old.author_name;
    RETURN new;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    new.created_by := auth.uid();
  END IF;

  SELECT display_name
  INTO new.author_name
  FROM public.profiles
  WHERE user_id = new.created_by;

  IF new.author_name IS NULL AND new.created_by IS NOT NULL THEN
    RAISE EXCEPTION 'Comment author profile was not found';
  END IF;

  RETURN new;
END;
$$;

REVOKE ALL ON FUNCTION public.set_photo_comment_author() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS photo_comments_set_author ON public.photo_comments;
CREATE TRIGGER photo_comments_set_author
BEFORE INSERT OR UPDATE OF author_name, created_by, body
ON public.photo_comments
FOR EACH ROW
EXECUTE FUNCTION public.set_photo_comment_author();

-- Existing rows are preserved, while every new social interaction is identified
-- by the authenticated family member who created it.
DROP POLICY IF EXISTS photo_comments_insert_family_editor ON public.photo_comments;
DROP POLICY IF EXISTS photo_comments_update_family_editor ON public.photo_comments;
DROP POLICY IF EXISTS photo_comments_delete_family_editor ON public.photo_comments;
DROP POLICY IF EXISTS photo_reactions_insert_family_editor ON public.photo_reactions;
DROP POLICY IF EXISTS photo_reactions_delete_family_editor ON public.photo_reactions;
DROP POLICY IF EXISTS photo_comments_insert_family_member ON public.photo_comments;
DROP POLICY IF EXISTS photo_comments_update_own ON public.photo_comments;
DROP POLICY IF EXISTS photo_comments_delete_own ON public.photo_comments;
DROP POLICY IF EXISTS photo_reactions_insert_family_member ON public.photo_reactions;
DROP POLICY IF EXISTS photo_reactions_delete_own ON public.photo_reactions;

CREATE POLICY photo_comments_insert_family_member
ON public.photo_comments
FOR INSERT
TO authenticated
WITH CHECK (
  created_by = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND baby.id = photo_comments.baby_id
      AND public.can_view_family(baby.family_id)
  )
);

CREATE POLICY photo_comments_update_own
ON public.photo_comments
FOR UPDATE
TO authenticated
USING (
  created_by = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND public.can_view_family(baby.family_id)
  )
)
WITH CHECK (
  created_by = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND baby.id = photo_comments.baby_id
      AND public.can_view_family(baby.family_id)
  )
);

CREATE POLICY photo_comments_delete_own
ON public.photo_comments
FOR DELETE
TO authenticated
USING (
  created_by = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND public.can_view_family(baby.family_id)
  )
);

CREATE POLICY photo_reactions_insert_family_member
ON public.photo_reactions
FOR INSERT
TO authenticated
WITH CHECK (
  created_by = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_reactions.photo_id
      AND baby.id = photo_reactions.baby_id
      AND public.can_view_family(baby.family_id)
  )
);

CREATE POLICY photo_reactions_delete_own
ON public.photo_reactions
FOR DELETE
TO authenticated
USING (
  created_by = auth.uid()
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_reactions.photo_id
      AND public.can_view_family(baby.family_id)
  )
);

ALTER TABLE public.photo_reactions
  DROP CONSTRAINT IF EXISTS photo_reactions_photo_id_baby_id_emoji_key;

CREATE UNIQUE INDEX IF NOT EXISTS photo_reactions_user_emoji_unique
  ON public.photo_reactions (photo_id, created_by, emoji)
  WHERE created_by IS NOT NULL;

COMMIT;
