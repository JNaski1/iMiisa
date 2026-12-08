# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

## Production deployment

Quick checklist to deploy this app to production:

- Provide Supabase environment variables to the hosting platform (see `.env.example`).
- Run a production build locally to verify: `npm run build`.
- Serve the `dist/` folder on any static host (Vercel, Netlify, Cloudflare Pages, S3+CloudFront).
- Optionally run `npm run preview` to locally preview the production build.

Environment variables required:

- `VITE_SUPABASE_URL` — your Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — your Supabase anon/public key

Supabase migrations:

- Apply SQL migrations from [supabase/migrations](./supabase/migrations/) to keep database policies in sync with the app.
- For the photo diary views, ensure migrations adding `photo_comments.author_name`, `daily_photos.is_favorite`, and `daily_photos.memory_caption` are executed.

## Secured PIN session deployment

The browser no longer calls protected tables or Storage directly. It calls the
`imiisa-api` Edge Function with a short-lived HMAC-signed session issued after the
Edge Function verifies the baby's PIN.

Before deploying the frontend:

1. Back up the database and Storage.
2. Apply `supabase/migrations/20261206_01_harden_custom_pin_access.sql`.
3. Generate independent secrets locally. For example:

   ```bash
   openssl rand -base64 48
   openssl rand -base64 48
   ```

   The first value is `IMIISA_SESSION_SECRET` and the second is
   `IMIISA_PIN_ROTATION_SECRET`. Keep them in Supabase's secret manager.
4. Set the Edge Function secrets:
   - `IMIISA_SESSION_SECRET`: 32 or more random bytes.
   - `IMIISA_PIN_ROTATION_SECRET`: a different 32-or-more-byte random value.
   - `IMIISA_ALLOWED_ORIGINS`: the exact production origin.
5. Deploy `imiisa-api` with Supabase JWT verification disabled because it validates
   iMiisa's own signed session in the `x-imiisa-session` header:

   ```bash
   npx supabase functions deploy imiisa-api --no-verify-jwt --use-api
   ```

6. Confirm that the migration created `pin_hash` values without changing the
   existing PIN values. Do not run the PIN rotation script when preserving the
   current PINs.
7. Confirm that the `daily-photos` Storage bucket is private.
8. Run `node scripts/test-supabase.mjs` and then deploy the new frontend.

PIN rotation is optional and must be a separate, explicitly approved operation.
When rotation is intentionally performed, `scripts/rotate-imiisa-pin.mjs` prompts
without echoing the values, creates one new bcrypt hash, updates all baby
records, increments each baby's `auth_version`, and invalidates old sessions.

The frontend uses only the public Supabase anon key. `SUPABASE_SERVICE_ROLE_KEY`
and both iMiisa secrets must exist only in the Edge Function environment.

The old frontend loses direct table/Storage access as soon as the migration is
applied. Plan a short maintenance window and deploy the protected frontend
immediately after the Edge Function tests pass.

## AI-assisted day entries

The photo viewer can record a short daily narration and create an editable
Finnish day entry. Audio is held in browser memory only and is sent directly to
the authenticated Edge Function for transcription. The recording is not stored
in Supabase Storage.

Deployment requirements:

1. Apply
   `supabase/migrations/20261208_01_create_daily_journal_entries.sql`.
2. Set `OPENAI_API_KEY` in Supabase Edge Function Secrets. The key must never be
   exposed as a `VITE_*` variable.
3. Redeploy `imiisa-api` after setting the secret.

The Edge Function uses `gpt-transcribe` for Finnish speech transcription and
`gpt-6.1-terra` for the 2–3 sentence summary. Current API list prices are
approximately $0.0045 per transcription minute, $1 per million summary input
tokens and $5 per million summary output tokens. A normal short daily entry is
therefore expected to cost only fractions of a cent for the summary plus the
transcription charge. Set an OpenAI project spending limit for the production
key. Audio and generated drafts are sent to OpenAI only for processing, while
the confirmed transcript and edited entry are stored in
`daily_journal_entries`.

Security notes:

- Never commit real keys to Git. Use the hosting provider's secret manager or environment settings.
- Consider using Supabase Row Level Security (RLS) and appropriate policies for production.

If you want, I can:

- Create a `.env.example` file with placeholders.
- Run `npm run build` and `npx tsc --noEmit` locally (I've already run these successfully).
- Help prepare a small deployment guide for a specific host (Vercel/Netlify).
You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```
