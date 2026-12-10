BEGIN;

REVOKE ALL PRIVILEGES ON TABLE public.profiles
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.profiles TO authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.families
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.families TO authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.family_members
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.family_members TO authenticated;

DROP POLICY IF EXISTS storage_daily_photos_insert_family_editor
  ON storage.objects;
DROP POLICY IF EXISTS storage_daily_photos_update_family_editor
  ON storage.objects;
DROP POLICY IF EXISTS storage_daily_photos_delete_family_editor
  ON storage.objects;

COMMIT;
