BEGIN;

INSERT INTO public.families (external_key, name)
VALUES ('production-naski-laitinen', 'Naski-Laitinen')
ON CONFLICT (external_key) DO UPDATE
SET name = EXCLUDED.name;

INSERT INTO public.families (external_key, name)
VALUES ('development-fixtures', 'Kehitys- ja testiperheet')
ON CONFLICT (external_key) DO UPDATE
SET name = EXCLUDED.name;

UPDATE public.babies
SET family_id = (
  SELECT id
  FROM public.families
  WHERE external_key = 'production-naski-laitinen'
)
WHERE name = 'Miisa';

UPDATE public.babies
SET family_id = (
  SELECT id
  FROM public.families
  WHERE external_key = 'development-fixtures'
)
WHERE name IN ('Baby Burrito', 'Lähderinne');

DO $$
DECLARE
  target_family_id uuid;
  member_email text;
  member_user_id uuid;
  member_user_confirmed boolean;
  member record;
BEGIN
  SELECT id INTO target_family_id
  FROM public.families
  WHERE external_key = 'production-naski-laitinen';

  FOR member IN
    SELECT *
    FROM (
      VALUES
        ('Jussi', 'jussi.naski@outlook.com', 'owner'),
        ('Cecilia', 'cecilia_laitinen@hotmail.com', 'parent'),
        ('Svetlana', 'svetlana.laitinen@icloud.com', 'viewer'),
        ('Elina', 'elina.naski@outlook.com', 'viewer')
    ) AS seed(invited_name, invited_email, role)
  LOOP
    member_email := lower(btrim(member.invited_email));
    SELECT id, true
    INTO member_user_id, member_user_confirmed
    FROM auth.users
    WHERE lower(email) = member_email
      AND email_confirmed_at IS NOT NULL
    LIMIT 1;

    INSERT INTO public.family_members (
      family_id,
      user_id,
      invited_email,
      invited_name,
      role,
      status,
      accepted_at
    )
    VALUES (
      target_family_id,
      member_user_id,
      member_email,
      member.invited_name,
      member.role,
      CASE WHEN member_user_confirmed THEN 'active' ELSE 'pending' END,
      CASE WHEN member_user_confirmed THEN now() ELSE NULL END
    )
    ON CONFLICT (family_id, invited_email_norm)
    DO UPDATE
    SET
      user_id = COALESCE(family_members.user_id, EXCLUDED.user_id),
      invited_name = EXCLUDED.invited_name,
      role = EXCLUDED.role,
      status = CASE
        WHEN member_user_confirmed THEN 'active'
        ELSE 'pending'
      END,
      accepted_at = COALESCE(
        family_members.accepted_at,
        CASE WHEN member_user_confirmed THEN now() END
      );
  END LOOP;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.babies
    WHERE family_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot finalize family assignment: one or more babies have no family';
  END IF;
END;
$$;

ALTER TABLE public.babies
  ALTER COLUMN family_id SET NOT NULL;

COMMIT;
