BEGIN;

CREATE TABLE IF NOT EXISTS public.profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.families (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  external_key text UNIQUE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.family_members (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  invited_email text NOT NULL CHECK (char_length(btrim(invited_email)) BETWEEN 3 AND 320),
  invited_email_norm text GENERATED ALWAYS AS (lower(btrim(invited_email))) STORED,
  invited_name text,
  role text NOT NULL CHECK (role IN ('owner', 'parent', 'viewer')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active')),
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  CHECK (
    (status = 'pending' AND user_id IS NULL AND accepted_at IS NULL)
    OR
    (status = 'active' AND user_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS family_members_family_email_unique
  ON public.family_members (family_id, invited_email_norm);

CREATE UNIQUE INDEX IF NOT EXISTS family_members_family_user_unique
  ON public.family_members (family_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS family_members_user_status_idx
  ON public.family_members (user_id, status);

ALTER TABLE public.babies
  ADD COLUMN IF NOT EXISTS family_id uuid REFERENCES public.families(id) ON DELETE RESTRICT;

ALTER TABLE public.photo_comments
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid();

ALTER TABLE public.photo_reactions
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid();

CREATE OR REPLACE FUNCTION public.current_family_role(target_family_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT member.role
  FROM public.family_members AS member
  WHERE member.family_id = target_family_id
    AND member.user_id = auth.uid()
    AND member.status = 'active'
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.can_view_family(target_family_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.current_family_role(target_family_id) IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.can_write_family(target_family_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.current_family_role(target_family_id) IN ('owner', 'parent')
$$;

CREATE OR REPLACE FUNCTION public.is_family_owner(target_family_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.current_family_role(target_family_id) = 'owner'
$$;

CREATE OR REPLACE FUNCTION public.create_family_for_current_user(family_name text)
RETURNS public.families
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  new_family public.families;
  current_email text;
  profile_name text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT email INTO current_email
  FROM auth.users
  WHERE id = auth.uid();

  IF current_email IS NULL THEN
    RAISE EXCEPTION 'Email is required';
  END IF;

  INSERT INTO public.families (name, created_by)
  VALUES (btrim(family_name), auth.uid())
  RETURNING * INTO new_family;

  SELECT display_name INTO profile_name
  FROM public.profiles
  WHERE user_id = auth.uid();

  INSERT INTO public.family_members (
    family_id,
    user_id,
    invited_email,
    invited_name,
    role,
    status,
    invited_by,
    accepted_at
  )
  VALUES (
    new_family.id,
    auth.uid(),
    current_email,
    profile_name,
    'owner',
    'active',
    auth.uid(),
    now()
  );

  RETURN new_family;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  display_name text;
BEGIN
  display_name := nullif(btrim(new.raw_user_meta_data ->> 'display_name'), '');
  IF display_name IS NULL THEN
    display_name := split_part(coalesce(new.email, ''), '@', 1);
  END IF;

  INSERT INTO public.profiles (user_id, display_name)
  VALUES (new.id, display_name)
  ON CONFLICT (user_id) DO UPDATE
  SET
    display_name = EXCLUDED.display_name,
    updated_at = now();

  IF new.email IS NOT NULL AND new.email_confirmed_at IS NOT NULL THEN
    UPDATE public.family_members
    SET
      user_id = new.id,
      status = 'active',
      accepted_at = now()
    WHERE invited_email_norm = lower(btrim(new.email))
      AND status = 'pending';
  END IF;

  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT OR UPDATE OF email, email_confirmed_at, raw_user_meta_data ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.handle_new_auth_user();

CREATE OR REPLACE FUNCTION public.find_auth_user_id_by_email(target_email text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT id
  FROM auth.users
  WHERE lower(email) = lower(btrim(target_email))
    AND email_confirmed_at IS NOT NULL
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.guard_baby_family_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF old.family_id IS DISTINCT FROM new.family_id
    AND auth.uid() IS NOT NULL
    AND (
      NOT public.is_family_owner(old.family_id)
      OR NOT public.is_family_owner(new.family_id)
    )
  THEN
    RAISE EXCEPTION 'Only an Owner can move a baby between families';
  END IF;
  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS babies_guard_family_change ON public.babies;
CREATE TRIGGER babies_guard_family_change
BEFORE UPDATE OF family_id ON public.babies
FOR EACH ROW
EXECUTE FUNCTION public.guard_baby_family_change();

CREATE OR REPLACE FUNCTION public.guard_daily_photo_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND (
    old.baby_id IS DISTINCT FROM new.baby_id
    OR old.photo_path IS DISTINCT FROM new.photo_path
    OR old.photo_url IS DISTINCT FROM new.photo_url
  ) THEN
    RAISE EXCEPTION 'Photo identity can only be changed by the authorized backend';
  END IF;
  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS daily_photos_guard_identity ON public.daily_photos;
CREATE TRIGGER daily_photos_guard_identity
BEFORE UPDATE OF baby_id, photo_path, photo_url ON public.daily_photos
FOR EACH ROW
EXECUTE FUNCTION public.guard_daily_photo_identity();

REVOKE ALL ON FUNCTION public.current_family_role(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_view_family(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_write_family(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_family_owner(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_family_for_current_user(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.find_auth_user_id_by_email(text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.current_family_role(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_family(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_write_family(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_family_owner(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_family_for_current_user(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.find_auth_user_id_by_email(text) TO service_role;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.families ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.family_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.babies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.photo_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.photo_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_journal_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
ON public.profiles
FOR SELECT
TO authenticated
USING (user_id = auth.uid());

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
ON public.profiles
FOR UPDATE
TO authenticated
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS families_select_member ON public.families;
CREATE POLICY families_select_member
ON public.families
FOR SELECT
TO authenticated
USING (public.can_view_family(id));

DROP POLICY IF EXISTS families_update_owner ON public.families;
CREATE POLICY families_update_owner
ON public.families
FOR UPDATE
TO authenticated
USING (public.is_family_owner(id))
WITH CHECK (public.is_family_owner(id));

DROP POLICY IF EXISTS family_members_select_family ON public.family_members;
DROP POLICY IF EXISTS family_members_select_own ON public.family_members;
CREATE POLICY family_members_select_own
ON public.family_members
FOR SELECT
TO authenticated
USING (user_id = auth.uid() AND status = 'active');

DROP POLICY IF EXISTS babies_select_family ON public.babies;
CREATE POLICY babies_select_family
ON public.babies
FOR SELECT
TO authenticated
USING (public.can_view_family(family_id));

DROP POLICY IF EXISTS babies_insert_family_editor ON public.babies;
CREATE POLICY babies_insert_family_editor
ON public.babies
FOR INSERT
TO authenticated
WITH CHECK (public.is_family_owner(family_id));

DROP POLICY IF EXISTS babies_update_family_editor ON public.babies;
CREATE POLICY babies_update_family_editor
ON public.babies
FOR UPDATE
TO authenticated
USING (public.can_write_family(family_id))
WITH CHECK (public.can_write_family(family_id));

DROP POLICY IF EXISTS babies_delete_family_editor ON public.babies;
CREATE POLICY babies_delete_family_editor
ON public.babies
FOR DELETE
TO authenticated
USING (public.is_family_owner(family_id));

DROP POLICY IF EXISTS events_select_family ON public.events;
CREATE POLICY events_select_family
ON public.events
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = events.baby_id
      AND public.can_view_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS events_insert_family_editor ON public.events;
CREATE POLICY events_insert_family_editor
ON public.events
FOR INSERT
TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = events.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS events_update_family_editor ON public.events;
CREATE POLICY events_update_family_editor
ON public.events
FOR UPDATE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = events.baby_id
      AND public.can_write_family(baby.family_id)
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = events.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS events_delete_family_editor ON public.events;
CREATE POLICY events_delete_family_editor
ON public.events
FOR DELETE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = events.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS daily_photos_select_family ON public.daily_photos;
CREATE POLICY daily_photos_select_family
ON public.daily_photos
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_photos.baby_id
      AND public.can_view_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS daily_photos_insert_family_editor ON public.daily_photos;
CREATE POLICY daily_photos_insert_family_editor
ON public.daily_photos
FOR INSERT
TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_photos.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS daily_photos_update_family_editor ON public.daily_photos;
CREATE POLICY daily_photos_update_family_editor
ON public.daily_photos
FOR UPDATE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_photos.baby_id
      AND public.can_write_family(baby.family_id)
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_photos.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS daily_photos_delete_family_editor ON public.daily_photos;
CREATE POLICY daily_photos_delete_family_editor
ON public.daily_photos
FOR DELETE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_photos.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_comments_select_family ON public.photo_comments;
CREATE POLICY photo_comments_select_family
ON public.photo_comments
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND public.can_view_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_comments_insert_family_editor ON public.photo_comments;
CREATE POLICY photo_comments_insert_family_editor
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
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_comments_update_family_editor ON public.photo_comments;
CREATE POLICY photo_comments_update_family_editor
ON public.photo_comments
FOR UPDATE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND public.can_write_family(baby.family_id)
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND baby.id = photo_comments.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_comments_delete_family_editor ON public.photo_comments;
CREATE POLICY photo_comments_delete_family_editor
ON public.photo_comments
FOR DELETE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_comments.photo_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_reactions_select_family ON public.photo_reactions;
CREATE POLICY photo_reactions_select_family
ON public.photo_reactions
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_reactions.photo_id
      AND public.can_view_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_reactions_insert_family_editor ON public.photo_reactions;
CREATE POLICY photo_reactions_insert_family_editor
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
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS photo_reactions_delete_family_editor ON public.photo_reactions;
CREATE POLICY photo_reactions_delete_family_editor
ON public.photo_reactions
FOR DELETE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.id = photo_reactions.photo_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS journal_select_family ON public.daily_journal_entries;
CREATE POLICY journal_select_family
ON public.daily_journal_entries
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_journal_entries.baby_id
      AND public.can_view_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS journal_insert_family_editor ON public.daily_journal_entries;
CREATE POLICY journal_insert_family_editor
ON public.daily_journal_entries
FOR INSERT
TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_journal_entries.baby_id
      AND public.can_write_family(baby.family_id)
  )
  AND (
    daily_journal_entries.photo_id IS NULL
    OR EXISTS (
      SELECT 1
      FROM public.daily_photos photo
      WHERE photo.id = daily_journal_entries.photo_id
        AND photo.baby_id = daily_journal_entries.baby_id
    )
  )
);

DROP POLICY IF EXISTS journal_update_family_editor ON public.daily_journal_entries;
CREATE POLICY journal_update_family_editor
ON public.daily_journal_entries
FOR UPDATE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_journal_entries.baby_id
      AND public.can_write_family(baby.family_id)
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_journal_entries.baby_id
      AND public.can_write_family(baby.family_id)
  )
  AND (
    daily_journal_entries.photo_id IS NULL
    OR EXISTS (
      SELECT 1
      FROM public.daily_photos photo
      WHERE photo.id = daily_journal_entries.photo_id
        AND photo.baby_id = daily_journal_entries.baby_id
    )
  )
);

DROP POLICY IF EXISTS journal_delete_family_editor ON public.daily_journal_entries;
CREATE POLICY journal_delete_family_editor
ON public.daily_journal_entries
FOR DELETE
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = daily_journal_entries.baby_id
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS storage_daily_photos_select_family ON storage.objects;
CREATE POLICY storage_daily_photos_select_family
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'daily-photos'
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.photo_path = storage.objects.name
      AND public.can_view_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS storage_daily_photos_insert_family_editor ON storage.objects;
CREATE POLICY storage_daily_photos_insert_family_editor
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'daily-photos'
  AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = split_part(name, '/', 1)::uuid
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS storage_daily_photos_update_family_editor ON storage.objects;
CREATE POLICY storage_daily_photos_update_family_editor
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'daily-photos'
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.photo_path = storage.objects.name
      AND public.can_write_family(baby.family_id)
  )
)
WITH CHECK (
  bucket_id = 'daily-photos'
  AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1
    FROM public.babies baby
    WHERE baby.id = split_part(name, '/', 1)::uuid
      AND public.can_write_family(baby.family_id)
  )
);

DROP POLICY IF EXISTS storage_daily_photos_delete_family_editor ON storage.objects;
CREATE POLICY storage_daily_photos_delete_family_editor
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'daily-photos'
  AND EXISTS (
    SELECT 1
    FROM public.daily_photos photo
    JOIN public.babies baby ON baby.id = photo.baby_id
    WHERE photo.photo_path = storage.objects.name
      AND public.can_write_family(baby.family_id)
  )
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT SELECT, UPDATE ON public.families TO authenticated;
GRANT SELECT ON public.family_members TO authenticated;
REVOKE ALL ON TABLE public.babies FROM authenticated;
GRANT SELECT (id, name, birth_date, created_at, family_id)
  ON public.babies TO authenticated;
GRANT INSERT (name, birth_date, family_id)
  ON public.babies TO authenticated;
GRANT UPDATE (name, birth_date, family_id)
  ON public.babies TO authenticated;
GRANT DELETE ON public.babies TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.events TO authenticated;
GRANT SELECT, UPDATE, DELETE ON public.daily_photos TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.photo_comments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.photo_reactions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.daily_journal_entries TO authenticated;

GRANT SELECT ON storage.objects TO authenticated;

UPDATE storage.buckets
SET
  file_size_limit = 26214400,
  allowed_mime_types = ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif',
    'image/gif'
  ]::text[]
WHERE id = 'daily-photos';

COMMIT;
