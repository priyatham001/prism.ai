# PRISM AI — Authentication Integration Plan

> **UI Owner:** P1 (Sujith) — `src/components/auth/AuthPage.tsx`, `src/auth/authClient.ts`  
> **Backend & Security Owner:** P4 (Priyatham) — `server/createAuthApp.ts`, `server/authStore.ts`, `server/oauthProviders.ts`, `src/lib/firebase-admin.ts`, `src/middleware/auth.ts`

---

## 1. Supported Authentication Methods & Current Status

| Method | Client Trigger (P1) | Server Verification (P4) | Current Status |
|---|---|---|---|
| **Google Login** | `signInWithPopup(auth, googleProvider)` in `authClient.ts` | `POST /api/auth/firebase` → `adminAuth.verifyIdToken(idToken)` | **Active & Provisioned** via Firebase (`modular-hangout-3t3g1`) |
| **Email & Password** | Sign Up / Sign In / Verify Email / Forgot & Reset Password forms | `scrypt` salted password hashing + verification/reset tokens in `authStore.ts` | **Active** (Email inbox delivery via Resend activates when `RESEND_API_KEY` + `EMAIL_FROM` are set; dev uses preview verify/reset URLs) |
| **Skip sign in** | **Skip sign in** button (`handleSkipSignIn` → `POST /api/auth/guest`) | Creates temporary `gst_*` user + signed session + Cloud SQL user upsert | **Active** |
| **GitHub OAuth** | `requestOAuthUrl('github')` popup | `GET /auth/callback/github` | **Code Ready** — requires `GITHUB_CLIENT_ID` & `GITHUB_CLIENT_SECRET` (`TBD`) |
| **Apple OAuth** | `requestOAuthUrl('apple')` popup | `GET`/`POST /auth/callback/apple` (`form_post` supported) | **Code Ready** — requires `APPLE_CLIENT_ID` & `APPLE_CLIENT_SECRET` (`TBD`) |
| **Microsoft OAuth** | `requestOAuthUrl('microsoft')` popup (PKCE) | `GET /auth/callback/microsoft` | **Code Ready** — requires `MICROSOFT_CLIENT_ID` & `MICROSOFT_CLIENT_SECRET` (`TBD`) |

---

## 2. Session & Token Architecture

1. **Firebase Google Sign-In Flow:**
   - User clicks **Continue with Google** (`AuthPage.tsx`).
   - `signInWithFirebaseGoogle()` triggers Firebase `signInWithPopup(auth, googleProvider)` and obtains a short-lived Firebase ID token (`user.getIdToken()`).
   - Client exchanges the ID token at `POST /api/auth/firebase`.
   - Server validates the JWT cryptographically via `firebase-admin` (`adminAuth.verifyIdToken(idToken)`), ensures `email_verified === true`, links/creates the user in `authStore.ts`, runs `syncSqlUser()` in PostgreSQL, issues an HMAC-SHA256 `HttpOnly` cookie (`prism_session`) **plus** an in-memory `sessionToken` returned in JSON.
   - All subsequent workspace requests attach fresh `Authorization: Bearer <firebaseIdToken>` (or fallback `sessionToken`) alongside `credentials: 'include'` so iframe environments that block third-party cookies still remain authenticated.
2. **Startup Session Rehydration (`src/App.tsx`):**
   - On mount, `App.tsx` waits for `waitForFirebaseAuthReady()` and checks `GET /api/auth/me` concurrently.
   - If the server session expired while Firebase Auth still holds a valid user, `App.tsx` exchanges a fresh Firebase ID token cleanly without forcing re-login.
3. **Logout (`POST /api/auth/logout`):**
   - Revokes server session, clears `prism_session` cookie, clears in-memory fallback token, and signs out of Firebase client Auth if active.

---

## 3. Security Rules & Constraints

- **Origin / CSRF Enforcement:** All state-mutating auth endpoints and AI/workspace endpoints run `requireSameOrigin`, permitting localhost dev, `APP_URL`, `SHARED_APP_URL`, paired `ais-dev-*`/`ais-pre-*` preview origins, and same-host reverse-proxy requests while rejecting foreign cross-origin requests with HTTP `403`.
- **No Raw Token Persistence in `localStorage`:** Firebase ID tokens are requested on demand via `auth.currentUser.getIdToken()`; fallback session tokens live strictly in memory (`src/auth/sessionToken.ts`).
- **Account Linking:** `upsertOAuthUser` merges matching verified email accounts cleanly by email to prevent duplicate user records across providers.
- **No Fake Logins:** Backend rejects unverified emails or invalid tokens with explicit `401`/`403` errors surfaced transparently by `AuthPage.tsx`.
