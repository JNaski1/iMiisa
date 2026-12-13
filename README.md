# iMiisa

iMiisa is a React + TypeScript family diary backed by Supabase and suitable for a
Vercel static deployment.

## Local development

```bash
npm install
npm run dev
```

Create a `.env.local` file using `.env.example`. The browser only needs
`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.

## KVH 1.0 authorization

KVH 1.0 uses Supabase email/password Auth, families, family members and
baby-scoped data. Roles are:

- `owner`: manages the family, members, invitations and babies.
- `parent`: reads and edits baby diary data.
- `viewer`: views diary data and can comment on photos and add personal emoji
  reactions, but cannot manage family or diary content.

Authorization is enforced in both Supabase RLS policies and `imiisa-api`.
Family ownership is checked before data is read or changed, and Storage access
is limited by the `daily_photos` row and the owning baby's family.

Users enter the app after sign-in and select a family or baby inside the app.
There is no public baby list and no PIN-based session.

## Database migrations

Apply migrations in filename order:

1. `supabase/migrations/20261209_01_create_family_authorization.sql`
2. `supabase/migrations/20261209_02_seed_naski_laitinen_family.sql`
3. `supabase/migrations/20261213_01_enable_viewer_social_interactions.sql`

The second migration creates `Naski-Laitinen`, adds the four requested pending
members, attaches Miisa, and moves `Lähderinne` and `Baby Burrito` into an
unshared development family. It does not update existing events, photos,
comments, reactions, journal entries or Storage object paths.

The additive KVH migrations intentionally retain the old PIN columns during the
cutover. Remove them only in a later, separately approved migration after the
new frontend and Edge Function are verified.

The social interaction migration keeps existing comments and reactions intact.
New comments and reactions use the authenticated Supabase user ID for
ownership. Comment and reaction deletion is limited to that user, and a
partial unique index prevents one user from adding the same emoji twice.

## Production cutover

Do not deploy the KVH changes without a separate production approval.

1. Back up the Supabase database and `daily-photos` bucket.
2. Apply and verify the two KVH migrations.
3. Configure Supabase Auth email/password and the production Site URL.
4. Set Edge Function secrets:
   - `IMIISA_ALLOWED_ORIGINS`: `https://i-miisa.vercel.app,https://imiisa.fi,https://www.imiisa.fi`.
   - `RESEND_API_KEY`: Supabase Secret Manager secret used by the Auth email
     hook.
   - `AUTH_EMAIL_HOOK_SECRET`: Standard Webhooks secret in
     `v1,whsec_<base64_encoded_secret>` format, used only for Supabase Auth's
     email hook.
   - `AUTH_EMAIL_FROM`: verified Resend sender, for example
     `iMiisa <noreply@example.fi>`.
   - `IMIISA_SITE_URL`: `https://imiisa.fi`.
   - `OPENAI_API_KEY`: only if diary transcription is enabled.
5. Deploy both functions with JWT verification enabled for `imiisa-api` and
   disabled only for the authenticated `send-auth-email` hook:

   ```bash
   npx supabase functions deploy imiisa-api --use-api
   npx supabase functions deploy send-auth-email --no-verify-jwt --use-api
   ```

6. Configure the Supabase Auth Send Email Hook endpoint to
   `https://<project-ref>.supabase.co/functions/v1/send-auth-email` using the
   Standard Webhooks secret `AUTH_EMAIL_HOOK_SECRET`. The versioned
   `supabase/config.jsonc` declares the production hook and function JWT
   settings. Configure the hook once for signup, invitation and password
   recovery emails.
7. Set Supabase Auth Site URL to `https://imiisa.fi` and add
   `https://imiisa.fi/` to Redirect URLs. Do not use `localhost` in
   production.
8. Build and deploy the frontend after the functions and Auth configuration
   are active:

   ```bash
   npm run build
   ```

9. Send the initial invites from a secure local environment:

   ```bash
   npm run kvh:invite
   ```

   `SUPABASE_SERVICE_ROLE_KEY` is accepted only by this maintainer script and must
   never be placed in a `VITE_*` variable or committed.

10. Verify one owner, parent and viewer account, cross-family denial, Storage
   denial, read-only Viewer controls, and all existing Miisa data.

If the frontend/function cutover fails, rollback the frontend and function
deployments first. The additive migrations are safe for the old service-role
backend and do not modify existing diary rows or Storage paths.

## Validation

```bash
npm run lint
npm run build
npx deno check supabase/functions/imiisa-api/index.ts
```

The SQL authorization scenarios are documented in
`supabase/tests/family_authorization.test.sql` for execution in a disposable
Supabase test database.
