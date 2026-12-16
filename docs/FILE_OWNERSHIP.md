# PRISM AI — Complete File Ownership Matrix

> **Rule:** Every existing and planned file has a single primary owner. Shared files require **Priyatham (P4, SUPER ADMIN)** coordination and approval before modification.

---

## 1. Root Configuration & Platform Files

| File Path | Purpose | Owner | Shared? | Depends On | P4 Approval? | Depended On By |
|---|---|---|---|---|---|---|
| `package.json` | Dependencies & npm scripts (`dev`, `build`, `start`, `lint`) | **P4 (Priyatham)** | Yes | — | **Yes** | All (P1–P4) |
| `tsconfig.json` | TypeScript compiler settings & path alias | **P4 (Priyatham)** | Yes | — | **Yes** | All TS files |
| `vite.config.ts` | Vite bundler, Tailwind plugin, dev HMR flags | **P4 (Priyatham)** | Yes | `package.json` | **Yes** | Frontend build & dev |
| `vercel.json` | Vercel SPA + `/api/*` & `/auth/callback/*` rewrites | **P4 (Priyatham)** | Yes | `server/vercelEntry.ts` | **Yes** | Production deploy |
| `metadata.json` | App title, description, Gemini API capability | **P4 (Priyatham)** | Yes | — | **Yes** | Platform & SEO |
| `index.html` | Root HTML shell, meta tags, Google Fonts | **P4 (Priyatham)** | Yes | `src/main.tsx` | **Yes** | P1, P2 |
| `.env.example` | Required & optional server env var template (no secrets) | **P4 (Priyatham)** | Yes | — | **Yes** | P3, P4 |
| `.gitignore` | Ignore `.env`, `.data/`, `node_modules`, `dist` | **P4 (Priyatham)** | Yes | — | **Yes** | Git repo |
| `bun.lock` | Lockfile | **P4 (Priyatham)** | Yes | `package.json` | **Yes** | Builds |
| `eslint.config.mjs` | ESLint security rules config for Firestore rules | **P4 (Priyatham)** | No | `firestore.rules` | **Yes** | P4 security checks |
| `server.ts` | Dev/Prod Express server mounting Vite or `dist/` | **P4 (Priyatham)** | Yes | `server/createAuthApp.ts` | **Yes** | Runtime |
| `public/assets/aistudio/*.png` | Static visual assets | **P1 / P4** | Yes | — | **Yes** | Frontend |

---

## 2. Core App Shell, Styles & Contracts (`src/`)

| File Path | Purpose | Owner | Shared? | Depends On | P4 Approval? | Depended On By |
|---|---|---|---|---|---|---|
| `src/main.tsx` | React root mount & CSS import | **P4 (Priyatham)** | Yes | `src/App.tsx`, `src/index.css` | **Yes** | P1, P2 |
| `src/App.tsx` | Top-level router (`intro` / `auth` / `app`), auth boot hydration, `ErrorBoundary` | **P4 (Priyatham)** | Yes | P1 (`PrismIntroPage`, `AuthPage`), P2 (`PrismAppShell`), `authClient` | **Yes** | P1, P2 |
| `src/index.css` | Global Tailwind v4 import, fonts, theme CSS variables, prism animations | **P4 (Priyatham)** *(shared CSS)* | Yes | `index.html` | **Yes** | P1, P2 |
| `src/types/contracts.ts` | Shared TypeScript interfaces (`AuthUser`, `PrismProject`, `AiConversation`, `AiProcessStep`, `PrismToolSlot`) | **P4 (Priyatham)** | Yes | — | **Yes** | P1, P2, P3, P4 |
| `src/contexts/ThemeContext.tsx` | Dark/light theme provider synced to DOM & settings | **P2 (Avinash)** *(P4-coordinated)* | Yes | `src/types/contracts.ts` | Recommended | P2 views |
| `src/components/ErrorBoundary.tsx` | Top-level React error boundary with safe recovery | **P4 (Priyatham)** | Yes | — | **Yes** | `src/App.tsx` |
| `src/services/workspaceService.ts` | Client REST + SSE API client bridging P2 UI to P4/P3 endpoints | **P4 (Priyatham)** *(contract)* | Yes | `src/types/contracts.ts`, `src/firebase/firebase.ts`, `src/auth/sessionToken.ts` | **Yes** | P2 (`PrismAppShell` & views) |

---

## 3. P1 — Sujith (Intro Animation & Authentication Frontend)

| File Path | Purpose | Owner | Shared? | Depends On | P4 Approval? | Depended On By |
|---|---|---|---|---|---|---|
| `src/components/PrismIntroPage.tsx` | Full intro sequence, HUD wordmark, Git terminal reveal, Get Started CTA | **P1 (Sujith)** | Interface to `App.tsx` | `src/prism/*` | Only props change | `src/App.tsx` |
| `src/prism/constants.ts` | Intro timeline, 7-color spectral config, easing helpers | **P1 (Sujith)** | No | — | No | `PrismIntroPage`, `PrismSceneEngine` |
| `src/prism/morphGeometry.ts` | Raindrop-to-prism procedural 3D morph geometry | **P1 (Sujith)** | No | `three` | No | `PrismSceneEngine` |
| `src/prism/shaders.ts` | GLSL shaders for volumetric clouds, rain, dispersion beams | **P1 (Sujith)** | No | — | No | `PrismSceneEngine` |
| `src/prism/PrismSceneEngine.ts` | WebGL Three.js scene controller & camera spline | **P1 (Sujith)** | No | `three`, `constants`, `morphGeometry`, `shaders` | No | `PrismIntroPage` |
| `src/components/auth/AuthPage.tsx` | Login, Signup, Verify, Forgot/Reset Password, Google/OAuth/Email/Skip UI | **P1 (Sujith)** | Interface to `App.tsx` | `src/auth/authClient.ts`, `AuthBackdrop`, `ProviderIcons` | Only props/contracts | `src/App.tsx` |
| `src/components/auth/AuthBackdrop.tsx` | Subtle dark glass optical backdrop for auth screen | **P1 (Sujith)** | No | — | No | `AuthPage` |
| `src/components/auth/ProviderIcons.tsx` | Google, GitHub, Apple, Microsoft & Prism vector logo marks | **P1 (Sujith)** | Used by P2 logo | — | No | `AuthPage`, `PrismAppShell` |
| `src/auth/authClient.ts` | Frontend auth API wrapper (`fetchCurrentUser`, `signInWithFirebaseGoogle`, `continueAsGuest`, email/OAuth flows) | **P1 / P4** *(P4 approves API signatures)* | Yes | `src/firebase/firebase.ts`, `src/auth/sessionToken.ts` | **Yes** | `AuthPage`, `App.tsx` |
| `src/auth/sessionToken.ts` | In-memory bearer fallback token for iframe cookie environments | **P4 (Priyatham)** | Yes | — | **Yes** | `authClient.ts`, `workspaceService.ts` |

---

## 4. P2 — Avinash (Main Frontend & Application Interface)

| File Path | Purpose | Owner | Shared? | Depends On | P4 Approval? | Depended On By |
|---|---|---|---|---|---|---|
| `src/modules/app/PrismAppShell.tsx` | Main app shell, responsive sidebar, chat search, model menu, tab routing | **P2 (Avinash)** | Interface to `App.tsx` | `workspaceService`, `ThemeContext`, all P2 subviews | Only props change | `src/App.tsx` |
| `src/modules/dashboard/DashboardView.tsx` | Workspace overview stats, recent projects, chats & quick actions | **P2 (Avinash)** | No | `contracts.ts` | No | `PrismAppShell` |
| `src/modules/workspace/AiWorkspaceView.tsx` | ChatGPT-style AI chat composer, streaming message list, attachments, voice launcher | **P2 (Avinash)** | No | `workspaceService`, `MarkdownMessage`, `ProcessStepsPanel`, `VoiceModeModal` | No | `PrismAppShell` |
| `src/modules/workspace/MarkdownMessage.tsx` | Safe Markdown + code block + copy button message renderer | **P2 (Avinash)** | No | — | No | `AiWorkspaceView` |
| `src/modules/workspace/ProcessStepsPanel.tsx` | Claude-style collapsible thinking & step progress panel | **P2 (Avinash)** | No | `contracts.ts` (`AiProcessStep`) | No | `AiWorkspaceView` |
| `src/modules/workspace/VoiceModeModal.tsx` | Full-screen interactive voice conversation modal | **P2 (Avinash)** | No | `voiceUtils.ts`, `workspaceService` | No | `AiWorkspaceView` |
| `src/modules/workspace/voiceUtils.ts` | Web Speech API STT/TTS wrappers & browser voice helpers | **P2 (Avinash)** | No | Browser Web Speech API | No | `VoiceModeModal` |
| `src/modules/projects/ProjectsView.tsx` | Project CRUD cards, custom context notes editor | **P2 (Avinash)** | No | `workspaceService`, `contracts.ts` | No | `PrismAppShell` |
| `src/modules/history/HistoryView.tsx` | Searchable conversation archive & Saved Items manager | **P2 (Avinash)** | No | `workspaceService`, `contracts.ts` | No | `PrismAppShell` |
| `src/modules/settings/SettingsView.tsx` | Profile display name, theme, default project, AI status & sign out | **P2 (Avinash)** | No | `workspaceService`, `ThemeContext` | No | `PrismAppShell` |
| `src/modules/tools/` *(Planned)* | Problem-statement-specific tool panels (`TBD`) | **P2 (Avinash)** | No | `workspaceService`, `contracts.ts` | On route add | `PrismAppShell` |

---

## 5. P3 — Vikas (AI Engine & Backend Processing)

| File Path | Purpose | Owner | Shared? | Depends On | P4 Approval? | Depended On By |
|---|---|---|---|---|---|---|
| `server/aiService.ts` | `@google/genai` client, `generatePrismReply`, `streamPrismReply`, modes, error mapping | **P3 (Vikas)** | Interface to P4 | `@google/genai`, `GEMINI_API_KEY` | Contract changes | `server/createAuthApp.ts` |
| `server/tools/` *(Planned)* | Problem-statement AI processors & structured tools (`TBD`) | **P3 (Vikas)** | No | `server/aiService.ts` | **Yes** (when wired) | `server/createAuthApp.ts` |
| `server/aiService.test.ts` *(Planned)* | Unit & live integration tests for Gemini AI & streaming (`TBD`) | **P3 (Vikas)** | No | `server/aiService.ts` | No | P4 CI/Testing |

---

## 6. P4 — Priyatham (Backend, Auth Integration, Database & Integration)

| File Path | Purpose | Owner | Shared? | Depends On | P4 Approval? | Depended On By |
|---|---|---|---|---|---|---|
| `server/createAuthApp.ts` | Express router: CSRF, rate limits, auth endpoints, AI routes, CRUD API | **P4 (Priyatham)** | Central integration hub | `authStore`, `oauthProviders`, `emailDelivery`, `aiService`, `workspaceRepository`, `workspaceStore`, `firebase-admin` | **Yes** | `server.ts`, `server/vercelEntry.ts` |
| `server/vercelEntry.ts` | Vercel serverless Express adapter | **P4 (Priyatham)** | No | `server/createAuthApp.ts` | **Yes** | Vercel runtime |
| `server/authStore.ts` | Signed sessions, scrypt password hashing, rate limiting, KV/disk auth fallback | **P4 (Priyatham)** | No | `node:crypto`, KV/local disk | **Yes** | `server/createAuthApp.ts` |
| `server/oauthProviders.ts` | GitHub/Apple/Microsoft/Google OAuth 2.0 URL builders & code exchange | **P4 (Priyatham)** | No | `server/authStore.ts` | **Yes** | `server/createAuthApp.ts` |
| `server/emailDelivery.ts` | Resend transactional verification & reset email sender | **P4 (Priyatham)** | No | `RESEND_API_KEY`, `EMAIL_FROM` | **Yes** | `server/createAuthApp.ts` |
| `server/workspaceStore.ts` | Fallback disk/KV workspace persistence when `SQL_*` vars are unset | **P4 (Priyatham)** | No | `server/aiService.ts` types | **Yes** | `server/createAuthApp.ts` |
| `src/lib/firebase-admin.ts` | `firebase-admin` SDK init via static `firebase-applet-config.json` import | **P4 (Priyatham)** | No | `firebase-admin`, `firebase-applet-config.json` | **Yes** | `src/middleware/auth.ts`, `server/createAuthApp.ts` |
| `src/middleware/auth.ts` | `verifyFirebaseBearerToken` & `requireFirebaseAuth` Express middleware | **P4 (Priyatham)** | No | `src/lib/firebase-admin.ts` | **Yes** | `server/createAuthApp.ts` |
| `src/db/schema.ts` | Drizzle PostgreSQL schema (`users`, `projects`, `conversations`, `messages`, `saved_items`) | **P4 (Priyatham)** | Yes (schema) | `drizzle-orm/pg-core` | **Yes** | `src/db/index.ts`, `workspaceRepository.ts` |
| `src/db/index.ts` | Lazy `pg.Pool` connection pool (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`) | **P4 (Priyatham)** | No | `pg`, `drizzle-orm/node-postgres`, `src/db/schema.ts` | **Yes** | `workspaceRepository.ts` |
| `src/db/drizzle.config.ts` | Drizzle Kit push config (`SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`) | **P4 (Priyatham)** | No | `drizzle-kit`, `dotenv` | **Yes** | Schema updates |
| `src/db/workspaceRepository.ts` | Type-safe PostgreSQL CRUD & atomic `syncSqlUser` upsert | **P4 (Priyatham)** | No | `src/db/index.ts`, `src/db/schema.ts` | **Yes** | `server/createAuthApp.ts` |
| `src/firebase/firebase.ts` | Client Firebase App, Auth, GoogleProvider, Firestore instance | **P4 (Priyatham)** | Yes | `firebase`, `firebase-applet-config.json` | **Yes** | `authClient.ts`, `App.tsx`, `workspaceService.ts` |
| `src/firebase/firestoreWorkspace.ts` | Dormant/legacy Firestore workspace client (superseded by Cloud SQL API) | **P4 (Priyatham)** | No | `src/firebase/firebase.ts`, `contracts.ts` | **Yes** | None actively (`TBD` cleanup) |
| `firebase-applet-config.json` | Provisioned Firebase project config (`modular-hangout-3t3g1`) | **P4 (Priyatham)** | Yes | Firebase provisioning | **Yes** | `src/firebase/firebase.ts`, `src/lib/firebase-admin.ts` |
| `firebase-blueprint.json`, `firestore.rules`, `firestore.rules.test.ts`, `security_spec.md` | Provisioned Firestore blueprint, deployed security rules, and test specs | **P4 (Priyatham)** | No | `@firebase/eslint-plugin-security-rules` | **Yes** | Firestore database |
| `docs/*.md` | Architecture, partitioning, API, DB, auth & deployment docs | **P4 (Priyatham)** | Yes | Repo state | **Yes** | All (P1–P4) |

---

## 7. Conflict-Avoidance Notes

1. **Shared Icon File (`src/components/auth/ProviderIcons.tsx`):** `PrismLogoMark` is imported by both P1 (`AuthPage.tsx`) and P2 (`PrismAppShell.tsx`). P1 maintains the file; P2 must not alter `PrismLogoMark` props/exports without coordinating with P1 & P4.
2. **Client Session Hydration (`src/auth/authClient.ts` & `src/App.tsx`):** P1 invokes `signInWithFirebaseGoogle()`, `continueAsGuest()`, and email methods; P4 owns the endpoints and session token handling. Changes to response shapes require updating `src/types/contracts.ts` under P4 approval.
3. **Dual DB Artifacts (`src/db/` vs `src/firebase/firestoreWorkspace.ts`):** Runtime persistence currently flows through Express → Cloud SQL PostgreSQL (`src/db/workspaceRepository.ts`). P2 and P3 must not write directly to Firestore from the browser so relational integrity in PostgreSQL remains the single source of truth.
