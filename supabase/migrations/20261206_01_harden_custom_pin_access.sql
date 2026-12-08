BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA extensions;

ALTER TABLE public.babies
  ADD COLUMN IF NOT EXISTS pin_hash text;

ALTER TABLE public.babies
  ADD COLUMN IF NOT EXISTS auth_version integer NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'babies'
      AND column_name = 'pin'
  ) THEN
    EXECUTE $sql$
      UPDATE public.babies
      SET pin_hash = extensions.crypt(pin, extensions.gen_salt('bf', 12))
      WHERE pin IS NOT NULL
        AND pin_hash IS NULL
    $sql$;
  END IF;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.babies
    WHERE pin_hash IS NULL
  ) THEN
    RAISE EXCEPTION 'PIN hash missing for one or more babies; migration aborted';
  END IF;
END;
$$;

ALTER TABLE public.babies
  DROP COLUMN IF EXISTS pin;

CREATE TABLE IF NOT EXISTS public.app_login_attempts (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  baby_id uuid NOT NULL REFERENCES public.babies(id) ON DELETE CASCADE,
  attempt_key_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_login_attempts_baby_created
  ON public.app_login_attempts (baby_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_app_login_attempts_key_created
  ON public.app_login_attempts (attempt_key_hash, created_at DESC);

CREATE OR REPLACE FUNCTION public.consume_baby_login_attempt(
  target_baby_id uuid,
  target_attempt_key_hash text,
  max_baby_attempts integer,
  max_client_attempts integer,
  window_minutes integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  baby_count integer;
  client_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(target_baby_id::text));

  DELETE FROM public.app_login_attempts
  WHERE created_at < now() - make_interval(mins => window_minutes);

  SELECT count(*) INTO baby_count
  FROM public.app_login_attempts
  WHERE baby_id = target_baby_id
    AND created_at >= now() - make_interval(mins => window_minutes);

  SELECT count(*) INTO client_count
  FROM public.app_login_attempts
  WHERE attempt_key_hash = target_attempt_key_hash
    AND created_at >= now() - make_interval(mins => window_minutes);

  IF baby_count >= max_baby_attempts OR client_count >= max_client_attempts THEN
    RETURN false;
  END IF;

  INSERT INTO public.app_login_attempts (baby_id, attempt_key_hash)
  VALUES (target_baby_id, target_attempt_key_hash);

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_baby_pin(target_baby_id uuid, candidate_pin text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.babies
    WHERE id = target_baby_id
      AND pin_hash IS NOT NULL
      AND pin_hash = extensions.crypt(candidate_pin, pin_hash)
  );
$$;

CREATE OR REPLACE FUNCTION public.rotate_all_baby_pin_hashes(new_pin_hash text)
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH updated AS (
    UPDATE public.babies
    SET
      pin_hash = new_pin_hash,
      auth_version = auth_version + 1
    WHERE pin_hash IS DISTINCT FROM new_pin_hash
    RETURNING id
  )
  SELECT count(*)::integer FROM updated;
$$;

REVOKE ALL ON FUNCTION public.verify_baby_pin(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_baby_pin(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.verify_baby_pin(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.verify_baby_pin(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.rotate_all_baby_pin_hashes(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rotate_all_baby_pin_hashes(text) FROM anon;
REVOKE ALL ON FUNCTION public.rotate_all_baby_pin_hashes(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_all_baby_pin_hashes(text) TO service_role;
REVOKE ALL ON FUNCTION public.consume_baby_login_attempt(uuid, text, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_baby_login_attempt(uuid, text, integer, integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.consume_baby_login_attempt(uuid, text, integer, integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.consume_baby_login_attempt(uuid, text, integer, integer, integer) TO service_role;

ALTER TABLE public.babies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.photo_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.photo_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_login_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "babies_select_anon" ON public.babies;
DROP POLICY IF EXISTS "babies_select_authenticated" ON public.babies;

DROP POLICY IF EXISTS "allow all delete" ON public.events;
DROP POLICY IF EXISTS "allow all insert" ON public.events;
DROP POLICY IF EXISTS "allow all select" ON public.events;

DROP POLICY IF EXISTS "photo_comments_select" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_insert" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_update" ON public.photo_comments;
DROP POLICY IF EXISTS "photo_comments_delete" ON public.photo_comments;
DROP POLICY IF EXISTS "allow insert own baby comments" ON public.photo_comments;
DROP POLICY IF EXISTS "baby scoped" ON public.photo_comments;

DROP POLICY IF EXISTS "storage_objects_allow_anon_delete_daily_photos" ON storage.objects;
DROP POLICY IF EXISTS "storage_objects_allow_anon_insert_daily_photos" ON storage.objects;
DROP POLICY IF EXISTS "storage_objects_allow_anon_select_daily_photos" ON storage.objects;
DROP POLICY IF EXISTS "storage_objects_allow_anon_update_daily_photos" ON storage.objects;

REVOKE ALL PRIVILEGES ON TABLE public.babies FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.events FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.daily_photos FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.photo_comments FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.photo_reactions FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.app_login_attempts FROM PUBLIC, anon, authenticated;

REVOKE ALL PRIVILEGES ON TABLE storage.objects FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE storage.buckets FROM PUBLIC, anon, authenticated;
UPDATE storage.buckets
SET public = false
WHERE id = 'daily-photos';

COMMIT;
