# PRISM AI — Project Architecture

> **Tagline:** One Light. Infinite Possibilities.  
> **SUPER ADMIN:** Priyatham (P4)  
> **Status:** Inspected & Partitioned (Ready for P4 Review)

---

## 1. High-Level System Overview

PRISM AI is a full-stack TypeScript web application combining:
1. **Cinematic 3D WebGL Intro (`P1`)** — Custom GLSL/Three.js sequence featuring monsoon clouds, rain, camera zoom into a single raindrop, liquid-to-prism morphing, seven-color spectral dispersion, `PRISMAI` reveal, and Git-command reveal leading to **Get Started**.
2. **Authentication & Account Access (`P1` UI + `P4` Backend)** — Firebase Google Sign-In (`signInWithPopup` + server-side `firebase-admin` verification), GitHub/Apple/Microsoft OAuth 2.0 routes, Email/Password signup/login/verification/reset, and **Skip sign in**.
3. **Application Workspace (`P2`)** — ChatGPT-style conversational AI workspace with responsive left sidebar, model selector (`PRISM Fast` / `PRISM Deep`), Claude-style process & reasoning drawer, voice modal, dashboard overview, projects manager, searchable conversation history, saved items, and settings.
4. **AI Engine (`P3`)** — Server-side `@google/genai` integration streaming live SSE responses (`gemini-3.5-flash-lite`), process step telemetry, and optional medium-depth thinking traces (`ThinkingLevel.MEDIUM`).
5. **Relational Cloud Persistence & Security (`P4`)** — Cloud SQL for PostgreSQL (`ai-studio-7cdf8229`, project `modular-hangout-3t3g1`, region `us-west1`) via Drizzle ORM (`src/db/schema.ts`, `src/db/workspaceRepository.ts`), Express API (`server/createAuthApp.ts`), with local `.data/` + Vercel KV fallback when `SQL_*` env vars are absent.

---

## 2. Technology Stack

| Layer | Technologies Found in Repository |
|---|---|
| **Frontend Framework** | React `19.0.1`, TypeScript (`~7.0.2`), Vite `8.3.0`, Tailwind CSS `v4` (`@tailwindcss/vite`), `motion` (`12.23.24`), `lucide-react` |
| **3D / Graphics** | Three.js `0.187.0`, custom GLSL shaders (`src/prism/shaders.ts`), procedural morph geometry (`src/prism/morphGeometry.ts`) |
| **Backend Server** | Node.js + Express `4.21.2` (`server.ts` mounts Vite middleware in dev and serves `dist/` in prod; `server/vercelEntry.ts` exports Express app for serverless) |
| **AI SDK & Model** | `@google/genai` `^2.4.0` using `gemini-3.5-flash-lite` (server-side `GEMINI_API_KEY` only) |
| **Authentication** | Firebase Auth (`firebase` `13.5.1` client popup + `firebase-admin` server RS256 ID token verification), HMAC-signed session cookies + Bearer fallback (`server/authStore.ts`), OAuth 2.0 scaffold (`server/oauthProviders.ts`), Resend email API (`server/emailDelivery.ts`) |
| **Primary Relational Database** | Cloud SQL for PostgreSQL (`drizzle-orm`, `drizzle-kit`, `pg`) configured in `src/db/` |
| **Secondary / Provisioned NoSQL** | Provisioned Firestore (`firebase-applet-config.json`, `firestore.rules`, `src/firebase/`) — currently superseded on runtime workspace routes by Cloud SQL PostgreSQL; retained in repo unless pruned by P4 |
| **Lint & Build Tooling** | `tsx`, `esbuild`, `tsc --noEmit`, ESLint (`eslint.config.mjs` with `@firebase/eslint-plugin-security-rules`) |

---

## 3. Module Architecture Diagram

```text
+-----------------------------------------------------------------------------------+
|                               BROWSER CLIENT (React 19 + Vite)                    |
|                                                                                   |
|  [P1: Intro & Auth UI]                  [P2: Main Application UI]                 |
|  - PrismIntroPage (Three.js/GLSL)       - PrismAppShell (Sidebar + Model Picker)  |
|  - AuthPage (Google/OAuth/Email/Skip)   - AiWorkspaceView (SSE Chat + VoiceModal) |
|  - AuthClient (src/auth/authClient.ts)  - Dashboard, Projects, History, Settings  |
|                |                                       |                          |
+----------------|---------------------------------------|--------------------------+
                 | Firebase ID Token / Cookie / Bearer   | REST + SSE JSON Contracts
                 v                                       v
+-----------------------------------------------------------------------------------+
|                        [P4] EXPRESS API GATEWAY (server/createAuthApp.ts)         |
|  - CSRF / Origin Check (isAllowedRequestOrigin) + Rate Limiting                   |
|  - Dual Auth Guard (requireAuth): Signed Session Token OR firebase-admin verify   |
|  - Routes: /api/auth/*, /auth/callback/*, /api/workspace/summary, /api/projects,  |
|            /api/conversations, /api/history, /api/saved, /api/settings,           |
|            /api/ai/chat, /api/ai/chat/stream                                      |
|                |                                       |                          |
|                v                                       v                          |
|  [P4] DATA LAYER (PostgreSQL + Auth Store)   [P3] AI ENGINE (server/aiService.ts) |
|  - src/db/workspaceRepository.ts (Drizzle)   - GoogleGenAI singleton              |
|  - Cloud SQL PostgreSQL (us-west1)           - Fast & Deep (ThinkingLevel.MEDIUM) |
|  - server/authStore.ts (sessions/email/KV)   - SSE steps, thoughts, text deltas   |
+-----------------------------------------------------------------------------------+
```

---

## 4. Runtime Entry & Build Flow

- **Development (`npm run dev`):** Runs `tsx server.ts` on `0.0.0.0:3000`. Express attaches all `/api/*` and `/auth/callback/*` routes first, then mounts Vite in middleware mode for SPA rendering.
- **Production (`npm run build`):**
  1. `vite build` bundles the React client into `dist/`.
  2. `esbuild server/vercelEntry.ts --bundle --platform=node --format=esm --packages=external --outfile=api/index.js` builds the Vercel serverless entry.
- **Production Start (`npm start`):** Runs `tsx server.ts` serving `dist/` + API routes (or `vercel.json` routes `/api/(.*)` and `/auth/callback/(.*)` to `/api`).

---

## 5. Observed Architectural Gaps & TBD Items

- **Problem Statement / Custom P3 Tools:** No external problem-statement specification file or `src/modules/tools/` directory exists yet (`PrismToolSlot` in `src/types/contracts.ts` is defined as an extension contract, marked `TBD`).
- **Dormant Firestore Layer (`src/firebase/`):** Both Firestore (`src/firebase/firebase.ts`, `src/firebase/firestoreWorkspace.ts`, `firestore.rules`) and Cloud SQL (`src/db/*`) exist in the repository. Currently, `src/services/workspaceService.ts` routes all requests to Express + Cloud SQL PostgreSQL. P4 should decide whether to archive/remove `src/firebase/firestoreWorkspace.ts` or keep it strictly inactive.
- **Automated Test Suite:** No Vitest/Playwright runner is configured in `package.json` yet (`TBD`).
