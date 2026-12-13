BEGIN;

SELECT plan(33);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.families
    WHERE external_key = 'production-naski-laitinen'
      AND name = 'Naski-Laitinen'
  ),
  'production family exists'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.babies baby
    JOIN public.families family ON family.id = baby.family_id
    WHERE baby.name = 'Miisa'
      AND family.external_key = 'production-naski-laitinen'
  ),
  'Miisa belongs to the production family'
);

UPDATE public.photo_comments
SET body = 'Unauthorized edit'
WHERE id = '40000000-0000-4000-8000-000000000001';

SELECT is(
  (
    SELECT count(*)
    FROM public.family_members member
    JOIN public.families family ON family.id = member.family_id
    WHERE family.external_key = 'production-naski-laitinen'
      AND member.status = 'active'
  ),
  0::bigint,
  'seed members start without active Auth accounts'
);

SELECT results_eq(
  $$
    SELECT invited_email_norm, role
    FROM public.family_members member
    JOIN public.families family ON family.id = member.family_id
    WHERE family.external_key = 'production-naski-laitinen'
    ORDER BY invited_email_norm
  $$,
  $$
    VALUES
      ('cecilia_laitinen@hotmail.com'::text, 'parent'::text),
      ('elina.naski@outlook.com'::text, 'viewer'::text),
      ('jussi.naski@outlook.com'::text, 'owner'::text),
      ('svetlana.laitinen@icloud.com'::text, 'viewer'::text)
  $$,
  'seed roles match the approved family members'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM public.babies baby
    JOIN public.families family ON family.id = baby.family_id
    WHERE baby.name IN ('Lähderinne', 'Baby Burrito')
      AND family.external_key = 'production-naski-laitinen'
  ),
  'development babies are excluded from production'
);

SELECT ok(
  (SELECT count(*) FROM public.babies WHERE family_id IS NULL) = 0,
  'all babies have a family'
);

SELECT ok(
  (
    SELECT count(*)
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'family_members'
      AND cmd = 'SELECT'
      AND 'authenticated' = ANY (roles)
  ) = 1,
    'users can select their own membership through an authenticated policy'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'family_members'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE')
      AND 'authenticated' = ANY (roles)
  ),
  'member mutations are backend-only'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'storage_daily_photos_select_family'
  ),
  'Storage family select policy exists'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'storage_daily_photos_insert_family_editor'
  ),
  'direct Storage upload policy does not exist'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE')
      AND 'authenticated' = ANY (roles)
  ),
  'authenticated Storage writes have no RLS policies'
);

SELECT ok(
  NOT has_table_privilege('authenticated', 'public.daily_photos', 'INSERT'),
  'Photo database rows are created only by the authorized backend'
);

SELECT ok(
  NOT has_column_privilege(
    'authenticated',
    'public.babies',
    'pin_hash',
    'SELECT'
  ),
  'authenticated clients cannot read legacy PIN hashes'
);

SELECT ok(
  NOT has_column_privilege(
    'authenticated',
    'public.babies',
    'auth_version',
    'UPDATE'
  ),
  'authenticated clients cannot change legacy session versions'
);

SELECT ok(
  NOT public.can_view_family('00000000-0000-0000-0000-000000000000'),
  'anonymous users cannot view an unrelated family'
);

SELECT ok(
  NOT COALESCE(
    public.can_write_family('00000000-0000-0000-0000-000000000000'),
    false
  ),
  'anonymous users cannot edit an unrelated family'
);

INSERT INTO auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@example.test', '{}', '{}'),
  ('10000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'parent@example.test', '{}', '{}'),
  ('10000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'viewer@example.test', '{}', '{}'),
  ('10000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'outsider@example.test', '{}', '{}');

INSERT INTO public.profiles (user_id, display_name)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'Owner'),
  ('10000000-0000-4000-8000-000000000002', 'Parent'),
  ('10000000-0000-4000-8000-000000000003', 'viewer'),
  ('10000000-0000-4000-8000-000000000004', 'Outsider')
ON CONFLICT (user_id) DO UPDATE
SET display_name = EXCLUDED.display_name;

WITH test_family AS (
  INSERT INTO public.families (external_key, name)
  VALUES ('authorization-test-family', 'Authorization test')
  RETURNING id
)
INSERT INTO public.family_members (
  family_id,
  user_id,
  invited_email,
  invited_name,
  role,
  status,
  accepted_at
)
SELECT id, '10000000-0000-4000-8000-000000000001'::uuid, 'owner@example.test', 'Owner', 'owner', 'active', now()
FROM test_family
UNION ALL
SELECT id, '10000000-0000-4000-8000-000000000002'::uuid, 'parent@example.test', 'Parent', 'parent', 'active', now()
FROM test_family
UNION ALL
SELECT id, '10000000-0000-4000-8000-000000000003'::uuid, 'viewer@example.test', 'Viewer', 'viewer', 'active', now()
FROM test_family;

INSERT INTO public.babies (id, family_id, name)
SELECT
  '20000000-0000-4000-8000-000000000001',
  id,
  'Authorization baby'
FROM public.families
WHERE external_key = 'authorization-test-family';

SELECT set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000003',
  true
);

SELECT is(
  public.current_family_role(
    (SELECT id FROM public.families WHERE external_key = 'authorization-test-family')
  ),
  'viewer',
  'Viewer role resolves from active family membership'
);

SELECT ok(
  public.can_view_family(
    (SELECT id FROM public.families WHERE external_key = 'authorization-test-family')
  ),
  'Viewer can view own family'
);

SELECT ok(
  NOT public.can_write_family(
    (SELECT id FROM public.families WHERE external_key = 'authorization-test-family')
  ),
  'Viewer cannot edit own family'
);

SELECT set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000002',
  true
);

SELECT ok(
  public.can_write_family(
    (SELECT id FROM public.families WHERE external_key = 'authorization-test-family')
  ),
  'Parent can edit own family'
);

SELECT set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000004',
  true
);

SELECT ok(
  NOT public.can_view_family(
    (SELECT id FROM public.families WHERE external_key = 'authorization-test-family')
  ),
  'Outsider cannot view another family'
);

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000003';

SELECT is(
  (SELECT count(*) FROM public.babies WHERE id = '20000000-0000-4000-8000-000000000001'),
  1::bigint,
  'Viewer RLS can select own family baby'
);

RESET ROLE;
SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000004';
SET LOCAL ROLE authenticated;

SELECT is(
  (SELECT count(*) FROM public.babies WHERE id = '20000000-0000-4000-8000-000000000001'),
  0::bigint,
  'Cross-family RLS hides babies from outsiders'
);

RESET ROLE;

INSERT INTO public.daily_photos (
  id,
  baby_id,
  photo_date,
  photo_path,
  photo_url
)
VALUES (
  '30000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001',
  '2026-12-13',
  '20000000-0000-4000-8000-000000000001/authorization.jpg',
  '20000000-0000-4000-8000-000000000001/authorization.jpg'
);

INSERT INTO public.photo_comments (
  id,
  baby_id,
  photo_id,
  body,
  author_name,
  created_by
)
VALUES (
  '40000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001',
  '30000000-0000-4000-8000-000000000001',
  'Owner comment',
  'Owner',
  '10000000-0000-4000-8000-000000000001'
);

SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claim.sub" = '10000000-0000-4000-8000-000000000003';

SELECT lives_ok(
  $$
    INSERT INTO public.photo_comments (
      id,
      baby_id,
      photo_id,
      body,
      author_name,
      created_by
    )
    VALUES (
      '40000000-0000-4000-8000-000000000002',
      '20000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000001',
      'Viewer comment',
      'Spoofed owner name',
      '10000000-0000-4000-8000-000000000003'
    )
  $$,
  'Viewer can add a comment to an accessible family photo'
);

SELECT is(
  (
    SELECT author_name
    FROM public.photo_comments
    WHERE id = '40000000-0000-4000-8000-000000000002'
  ),
  'viewer',
  'Comment author name is derived server-side from the authenticated identity'
);

SELECT lives_ok(
  $$
    INSERT INTO public.photo_reactions (
      id,
      baby_id,
      photo_id,
      emoji,
      created_by
    )
    VALUES (
      '50000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000001',
      '❤️',
      '10000000-0000-4000-8000-000000000003'
    )
  $$,
  'Viewer can add an emoji reaction'
);

SELECT throws_ok(
  $$
    INSERT INTO public.photo_reactions (
      baby_id,
      photo_id,
      emoji,
      created_by
    )
    VALUES (
      '20000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000001',
      '❤️',
      '10000000-0000-4000-8000-000000000003'
    )
  $$,
  '23505',
  'duplicate key value violates unique constraint "photo_reactions_user_emoji_unique"',
  'Duplicate reaction for the same user and emoji is rejected'
);

SELECT is(
  (
    SELECT count(*)
    FROM public.photo_comments
    WHERE id = '40000000-0000-4000-8000-000000000001'
      AND body = 'Unauthorized edit'
  ),
  0::bigint,
  'Viewer cannot edit another member comment'
);

UPDATE public.photo_comments
SET body = 'Viewer own update'
WHERE id = '40000000-0000-4000-8000-000000000002';

DELETE FROM public.photo_comments
WHERE id = '40000000-0000-4000-8000-000000000001';

SELECT is(
  (
    SELECT count(*)
    FROM public.photo_comments
    WHERE id = '40000000-0000-4000-8000-000000000001'
  ),
  1::bigint,
  'Viewer cannot delete another member comment'
);

SELECT lives_ok(
  $$
    DELETE FROM public.photo_comments
    WHERE id = '40000000-0000-4000-8000-000000000002'
  $$,
  'Viewer can delete their own comment'
);

SELECT lives_ok(
  $$
    DELETE FROM public.photo_reactions
    WHERE id = '50000000-0000-4000-8000-000000000001'
      AND created_by = '10000000-0000-4000-8000-000000000003'
  $$,
  'Viewer can remove their own reaction'
);

RESET ROLE;

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'photo_comments'
      AND policyname = 'photo_comments_insert_family_member'
      AND cmd = 'INSERT'
  ),
  'Comment member-insert policy is installed'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'photo_reactions'
      AND policyname = 'photo_reactions_insert_family_member'
      AND cmd = 'INSERT'
  ),
  'Reaction member-insert policy is installed'
);

SELECT * FROM finish();

ROLLBACK;
