# PRISM AI — Production Authentication & API Fix Report

## 1. Executive Summary

Investigation of the live production deployment (`https://prismai001.vercel.app`) alongside the repository (`origin/main` commit `21736b6`) identified **two independent root causes** behind the production authentication failures:

1. **Error 1 (`auth/unauthorized-domain`):** Firebase Authentication (`modular-hangout-3t3g1`) rejects `signInWithPopup` requests originating from `prismai001.vercel.app` because that hostname is not yet listed under **Firebase Console → Authentication → Settings → Authorized domains**. Additionally, `src/auth/authClient.ts` mapped every `auth/unauthorized-domain` error to a hardcoded `"This preview domain is not yet authorized..."` string even on production hosts.
2. **Error 2 (`HTTP 404` on `/api/*`):** Live probes of `https://prismai001.vercel.app/api`, `/api/index`, `/api/health`, `/api/auth/providers`, `/api/auth/me`, and `/auth/callback/github` all returned `404 Not Found` with header `X-Vercel-Error: NOT_FOUND`. Vercel deployed only static `dist/` assets (`index-BYF7w69A.js`) and registered **zero serverless functions** because `api/` did not exist in the Git repository before build, `vercel.json` rewrote `/api/(.*)` to `/api` rather than `/api/index`, and `package.json` had an `npm install` `ERESOLVE` conflict between `vite@^8.3.0` and `esbuild@^0.25.0`.

---

## 2. Root Cause Analysis

### Error 1 — Firebase Authorized Domain Rejection
- **Firebase Project:** `modular-hangout-3t3g1` (`authDomain: modular-hangout-3t3g1.firebaseapp.com`, configured in `firebase-applet-config.json` and initialized in `src/firebase/firebase.ts` and `src/lib/firebase-admin.ts`).
- **Mechanism:** `Continue with Google` in `src/components/auth/AuthPage.tsx` invokes `signInWithFirebaseGoogle()` (`src/auth/authClient.ts`), which executes `signInWithPopup(auth, googleProvider)` in the browser and then exchanges the Firebase ID token via `POST /api/auth/firebase`.
- **Why Production & Local Failed:**
  1. Querying Google Identity Toolkit (`identitytoolkit/v3/relyingparty/getProjectConfig`) for project `modular-hangout-3t3g1` (`134358556055`) confirmed its `authorizedDomains` currently contain only `modular-hangout-3t3g1.firebaseapp.com`, `modular-hangout-3t3g1.web.app`, `kforkidz.ai.studio`, `untitled-134358556055.us-west1.run.app`, and `ais-*.run.app` preview hosts — **neither `prismai001.vercel.app` nor `localhost` is authorized**.
  2. Live browser testing on `http://localhost:3000/#/auth` confirmed that clicking `Continue with Google` opens the Firebase handler popup (`modular-hangout-3t3g1.firebaseapp.com/__/auth/handler`), which logs `"App domain is unauthorized"` and renders `"The requested action is invalid."`.
  3. `src/auth/authClient.ts` unconditionally returned `"This preview domain is not yet authorized in Firebase Auth. Please try again from the primary app URL."` for `auth/unauthorized-domain`, masking which domain actually needed authorization.
  4. Even after domain authorization, `POST /api/auth/firebase` on `prismai001.vercel.app` would fail with HTTP 404 until `/api/index` is deployed on Vercel.

### Error 2 — Authentication API HTTP 404 on Vercel
- **Observed Production Probes (`https://prismai001.vercel.app`):**
  - `GET /` → `200 OK` (`text/html`, serving `dist/assets/index-BYF7w69A.js`, length `1,619,965` bytes matching commit `21736b6`)
  - `GET /api`, `GET /api/index`, `GET /api/health`, `GET /api/auth/providers`, `GET /api/auth/me`, `GET /auth/callback/github` → `404 Not Found` (`X-Vercel-Error: NOT_FOUND`)
- **Causes Identified:**
  1. **Missing `api/` Serverless Entry in Source Control:** `package.json` generated `api/index.js` only at the end of `npm run build`, and `api/` was absent from Git. In a `"framework": "vite"` + `"outputDirectory": "dist"` Vercel project, Vercel did not deploy a serverless function from a post-build `api/` side effect, leaving zero backend functions deployed.
  2. **Rewrite Destination Mismatch in `vercel.json`:** Rewrites targeted `"/api"` instead of explicitly targeting `"/api/index"` (and omitted `/api` itself).
  3. **Dependency Resolution Conflict (`ERESOLVE`) in `package.json`:** `"vite": "^8.3.0"` declares `peerOptional esbuild@"^0.27.0 || ^0.28.0"`, whereas `devDependencies` specified `"esbuild": "^0.25.0"`, causing `npm install` to fail with `ERESOLVE`.

---

## 3. Preview vs. Production Configuration Comparison

| Configuration | Development / Preview (`localhost` / `ais-*.run.app`) | Production (`https://prismai001.vercel.app`) |
|---|---|---|
| **Firebase Project ID** | `modular-hangout-3t3g1` (`firebase-applet-config.json`) | `modular-hangout-3t3g1` (`firebase-applet-config.json`) |
| **Firebase Auth Enabled** | Google popup via `authDomain: modular-hangout-3t3g1.firebaseapp.com`; Admin token verification via `firebase-admin` | Same Firebase project; requires `prismai001.vercel.app` in Firebase Authorized Domains |
| **Authorized Hostname** | `localhost` / AI Studio preview domains | `prismai001.vercel.app` must be added under Firebase Auth → Settings → Authorized domains |
| **API Base URL** | Same-origin (`''` via `VITE_API_BASE_URL` unset) | Same-origin (`''` via `VITE_API_BASE_URL` unset) |
| **API Endpoints** | `/api/auth/{me,providers,firebase,login,signup,verify-email,resend-verification,forgot-password,reset-password,guest,logout,oauth/:provider/url}`, `/api/app/session`, `/api/health`, `/auth/callback/:provider` | Same endpoints, rewritten via `vercel.json` to `/api/index` (`api/index.js`) |
| **Environment Variables** | `APP_URL`, `GEMINI_API_KEY` (optional OAuth/Resend/SQL vars) | `AUTH_SECRET` (required for cross-instance signed sessions), `GEMINI_API_KEY`, `APP_URL` (`https://prismai001.vercel.app`), optional `KV_REST_API_URL`/`KV_REST_API_TOKEN` or `SQL_*`, optional OAuth & `RESEND_API_KEY`/`EMAIL_FROM` |
| **OAuth Redirect URL** | `<APP_URL>/auth/callback/<provider>` | `https://prismai001.vercel.app/auth/callback/<provider>` |
| **Backend Deployment** | Express + Vite middleware (`tsx server.ts`) | Vercel Serverless Function (`api/index.js` built from `server/vercelEntry.ts`) + static `dist/` |

---

## 4. Files Modified & Added (Branch `fix/production-auth-vercel`)

| File | Change |
|---|---|
| `vercel.json` | Updated rewrites so `/api`, `/api/(.*)`, and `/auth/callback/(.*)` route explicitly to `/api/index`. |
| `api/index.js` | Generated via `npm run build` (`esbuild server/vercelEntry.ts --bundle --platform=node --format=esm --packages=external --outfile=api/index.js`) and committed so Vercel detects and deploys the Node serverless function. |
| `package.json` | Updated `esbuild` from `^0.25.0` to `^0.28.0` to resolve the `npm install` `ERESOLVE` conflict with `vite@^8.3.0`. |
| `src/auth/authClient.ts` | Updated `auth/unauthorized-domain` error handling to distinguish AI Studio preview hosts (`ais-dev-*`/`ais-pre-*`) from production/custom hostnames and report the exact unauthorized domain. |
| `vite.config.ts` | Replaced `__dirname` with `import.meta.dirname` to eliminate Vite 8 native config loader warnings. |
| `server/oauthProviders.ts` | Added explicit `type` modifiers to type-only imports for Node.js 24 ESM compatibility. |
| `server/createAuthApp.ts` | Added explicit `type` modifiers to type-only imports (`Express`, `NextFunction`, `Request`, `Response`, `PublicUser`, `AiAttachmentInput`). |

---

## 5. Login Methods & Backend Coverage

| Method | Implementation | Production Requirements |
|---|---|---|
| **Google** | Firebase Auth popup (`signInWithFirebaseGoogle`) → `POST /api/auth/firebase` (`adminAuth.verifyIdToken`) | Add `prismai001.vercel.app` to Firebase Authorized Domains; ensure Google provider is enabled in Firebase Auth |
| **GitHub** | Server-side OAuth (`GET /api/auth/oauth/github/url` + `/auth/callback/github`) | Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`; register callback `https://prismai001.vercel.app/auth/callback/github` |
| **Apple** | Server-side OAuth (`GET /api/auth/oauth/apple/url` + `GET/POST /auth/callback/apple`) | Set `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET`; register callback `https://prismai001.vercel.app/auth/callback/apple` |
| **Microsoft** | Server-side OAuth (`GET /api/auth/oauth/microsoft/url` + `/auth/callback/microsoft`) | Set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, optional `MICROSOFT_TENANT_ID`; register callback `https://prismai001.vercel.app/auth/callback/microsoft` |
| **Email & Password Login / Signup** | `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/verify-email` | Works on `/api/index`; set `AUTH_SECRET` and durable storage (`KV_REST_API_URL`/`KV_REST_API_TOKEN` or `SQL_HOST`/`SQL_USER`/`SQL_PASSWORD`/`SQL_DB_NAME`) for persistence across serverless cold starts |
| **Password Recovery & Reset** | `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` | Set `RESEND_API_KEY` and `EMAIL_FROM` in Vercel for production reset email delivery |
| **Skip Sign In (Guest)** | `POST /api/auth/guest` | Works immediately once `/api/index` is deployed; set `AUTH_SECRET` for cross-instance cookie persistence |
| **Logout & Session Persistence** | `POST /api/auth/logout`, `GET /api/auth/me`, `GET /api/app/session` | Cookie (`prism_session`) + in-memory Bearer token + Firebase `waitForFirebaseAuthReady()` fallback |

---

## 6. Required Environment Variables (Names Only — No Values Exposed)

Set in **Vercel Project Settings → Environment Variables** (Production & Preview):

- **Required for session persistence across serverless invocations:**
  - `AUTH_SECRET` (32+ byte random string)
  - `APP_URL` (`https://prismai001.vercel.app`)
- **Required for AI features:**
  - `GEMINI_API_KEY`
- **Recommended for durable serverless account/session storage:**
  - `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`), **and/or** PostgreSQL (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`)
- **Optional OAuth providers (for GitHub, Apple, Microsoft buttons):**
  - `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
  - `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET`
  - `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID`
- **Optional email verification & password recovery delivery:**
  - `RESEND_API_KEY`, `EMAIL_FROM`

---

## 7. Verification Executed

- **`npm install`:** Passed cleanly after updating `esbuild` to `^0.28.0`.
- **`npm run lint` (`tsc --noEmit`):** Passed with `0` TypeScript errors.
- **`npm run build`:** Passed (`dist/` client build + `api/index.js` `141.1kb`).
- **Simulated Vercel Serverless Bundle Test (`api/index.js` with `VERCEL=1`, `VERCEL_ENV=production`):** Passed (`VERCEL_SERVERLESS_BUNDLE_CHECKS_PASSED`):
  - `GET /api/health` → `200` (`runtime: "vercel-serverless"`, `authSecretConfigured: true`)
  - `GET /api/auth/providers` → `200` (`google.configured: true`)
  - `POST /api/auth/firebase` (invalid token) → `401` (verifies route reaches `adminAuth.verifyIdToken`, not `404`)
  - `POST /api/auth/signup` → `201` (with `sessionToken` + `prism_session` cookie)
  - `GET /api/auth/me` → `200` (`authenticated: true`)
  - `GET /api/app/session` → `200` (`authenticated: true`)
  - `POST /api/auth/logout` → `200`, followed by `GET /api/app/session` → `401`
  - `POST /api/auth/guest` → `201` (`isGuest: true`)

---

## 8. Remaining Manual Actions Required (External Consoles)

Because `firebase-tools` and `vercel` CLIs are not authenticated on this machine (`No authorized accounts` / `Logged out`), the following external steps could not be executed locally and must be completed from your account:

1. **Firebase Console (`modular-hangout-3t3g1`):**
   - Open Firebase Console → project **`modular-hangout-3t3g1`** → **Authentication → Settings → Authorized domains** (`https://console.firebase.google.com/project/modular-hangout-3t3g1/authentication/settings`).
   - Click **Add domain** and add **`prismai001.vercel.app`** and **`localhost`** (hostnames only, no `https://` or paths), plus any custom production domain if used.
   - Under **Authentication → Sign-in method**, confirm **Google** is enabled.
2. **Git Integration & Vercel Redeploy:**
   - Review and merge branch `fix/production-auth-vercel` into `main` via Pull Request and push to GitHub (or deploy directly with `vercel --prod`).
   - Confirm `AUTH_SECRET`, `APP_URL=https://prismai001.vercel.app`, `GEMINI_API_KEY`, and optional storage/OAuth/email variables are saved in **Vercel Project Settings → Environment Variables**, then trigger a **Redeploy**.
3. **Post-Deploy Production Smoke Verification on `https://prismai001.vercel.app`:**
   - Verify `https://prismai001.vercel.app/api/health` returns HTTP `200` JSON (`"runtime":"vercel-serverless"`).
   - Verify **Continue with Google**, **Email Signup / Login**, **Skip Sign In**, page refresh session persistence, and **Sign Out** on `https://prismai001.vercel.app/#/auth`.
