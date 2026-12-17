# PRISM AI — Production Deployment Plan

> **Release Authority:** Priyatham (P4, SUPER ADMIN)  
> **Supported Targets:** Express Node Container (AI Studio / Cloud Run) & Vercel Serverless (`vercel.json`)

---

## 1. Environment Variables Checklist (Configure via Platform Secrets — Never Commit `.env`)

### Required for Core App
- `GEMINI_API_KEY` — Server-side Google Gemini API key (`server/aiService.ts`).
- `APP_URL` — Canonical deployment HTTPS origin (e.g., `https://...` for OAuth redirects & CORS origin check).
- `AUTH_SECRET` — Strong 32+ byte random secret for signing `prism_session` cookies & OAuth state (mandatory on multi-instance serverless).

### Cloud SQL PostgreSQL (Provisioned for `modular-hangout-3t3g1` / `us-west1` / `ai-studio-7cdf8229`)
- `SQL_HOST` — Unix socket path `/app/cloudsql/modular-hangout-3t3g1:us-west1:ai-studio-7cdf8229` (or private host).
- `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` — Application read/write runtime credentials (`cloud_sql_production_database` in prod).
- `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` — Schema push credentials used only by `src/db/drizzle.config.ts`.

### Optional Providers (Currently `TBD` / Unconfigured Until Supplied)
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
- `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET`
- `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID`
- `RESEND_API_KEY`, `EMAIL_FROM` — Required for production transactional verification & password-reset emails.
- `KV_REST_API_URL`, `KV_REST_API_TOKEN` — Recommended on Vercel for durable auth session & email-user storage across cold starts.
- `ALLOWED_ORIGINS` — Comma-separated extra allowed origins if serving behind custom domains.

---

## 2. Pre-Deployment Verification Steps

1. Confirm `main` contains only P4-approved Pull Requests from `team/sujith`, `team/avinash`, and `team/vikas`.
2. Verify Firebase authorized domains in Firebase Console include the production domain so `signInWithPopup` Google Sign-In works cleanly.
3. Push any PostgreSQL schema changes to production via Drizzle (`src/db/drizzle.config.ts`) and verify columns against `information_schema.columns`.
4. Run full typecheck & build:
   ```bash
   npm run lint
   npm run build
   ```
5. Verify no secrets appear in `dist/` or `git status`.

---

## 3. Post-Deployment Smoke Test

1. Visit `/` → Confirm 3D intro plays and **Get Started** transitions to `#/auth`.
2. Test **Continue with Google** (Firebase popup) and **Skip sign in** → Confirm `#/app` loads cleanly.
3. Send a message in **PRISM Fast** and **PRISM Deep** → Confirm real-time SSE streaming and reload persistence in Cloud SQL PostgreSQL.
4. Create and delete a test project & saved item → Confirm clean CRUD persistence and zero console/server errors.
5. Check `GET /api/health` returns `{ ok: true }` with zero secret values leaked.
