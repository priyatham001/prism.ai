# PRISM AI — Module Integration Plan & Development Phases

> **Integration Coordinator:** Priyatham (P4, SUPER ADMIN)

---

## 1. End-to-End Module Connection Flow

1. **Entry & Brand Intro (`P1` → `src/App.tsx`):**
   - `PrismIntroPage` renders the 3D cloud/rain/prism animation at `/`.
   - Clicking **Get Started** triggers `onGetStarted()`, navigating cleanly to `#/auth` (or `#/app` if already authenticated).
2. **Authentication Handshake (`P1` → `P4` → `P2`):**
   - `AuthPage` calls `authClient.ts` (`signInWithFirebaseGoogle()`, `loginWithEmail()`, `signupWithEmail()`, `handleSkipSignIn()`, or OAuth popup URL).
   - `P4` backend (`/api/auth/*`) validates credentials/tokens, syncs the user into Cloud SQL PostgreSQL (`syncSqlUser`), and issues a verified `AuthUser` + session cookie/token.
   - `onAuthenticated(user)` in `src/App.tsx` mounts `PrismAppShell` (`P2`) at `#/app`.
3. **Workspace Persistence (`P2` → `P4` Services → Cloud SQL):**
   - `PrismAppShell` and all P2 views (`DashboardView`, `ProjectsView`, `HistoryView`, `SettingsView`) call typed functions in `src/services/workspaceService.ts`.
   - Requests include fresh Firebase ID tokens (or session tokens) verified by `P4` `requireAuth` middleware and persisted to PostgreSQL via `src/db/workspaceRepository.ts`.
4. **AI Streaming Pipeline (`P2` → `P4` Gateway → `P3` Engine → PostgreSQL):**
   - `AiWorkspaceView` / `VoiceModeModal` calls `streamAiChatMessage()` → `POST /api/ai/chat/stream`.
   - `P4` validates session, prompt length, attachments, and project ownership, retrieves prior conversation turns from PostgreSQL, and invokes `P3` `streamPrismReply()`.
   - `P3` streams real SSE `step`, `thought`, and `delta` events from Gemini (`gemini-3.5-flash-lite`) back to `P2` (`ProcessStepsPanel` + `MarkdownMessage`).
   - On stream completion, `P4` atomically saves user + assistant messages in Cloud SQL `conversations` and `messages` and emits the final `done` payload.

---

## 2. Seven Development Phases

| Phase | Name | Focus & Owners | Status |
|---|---|---|---|
| **Phase 1** | Inspection & Partitioning | Inspect codebase, assign P1–P4 modules, create file matrix & `/docs` | **Active / Completing Now** |
| **Phase 2** | Architecture & Contracts | Freeze API contracts, PostgreSQL schema, auth handshake, `contracts.ts` | **Complete (Baseline Ready)** — pending `TBD` problem statement tools |
| **Phase 3** | Independent Development | Parallel feature work on `team/sujith`, `team/avinash`, `team/vikas`, and `P4` backend | **Ready upon P4 Approval** |
| **Phase 4** | Individual Testing | Each contributor verifies their module, mobile/desktop responsiveness, and docs | Upcoming |
| **Phase 5** | Integration | P1/P2/P3 open PRs into `main`; Priyatham (P4) reviews, resolves conflicts, merges | Upcoming |
| **Phase 6** | Complete App Testing | Full E2E UI, auth, PostgreSQL persistence, streaming AI, and security checks | Upcoming |
| **Phase 7** | Deployment | Production build, env var verification, Cloud Run / Vercel release & smoke test | Upcoming |

---

## 3. Shared Conflict Resolution Strategy

- **Rule 1 (Single Source of Contracts):** Whenever P2 needs a new field from P3 or P4, update `src/types/contracts.ts` + `docs/API_CONTRACTS.md` via P4 first before implementing UI or backend code.
- **Rule 2 (No Direct Cross-Module Imports from Backend to UI):** Frontend files (`P1`, `P2`) never import `server/*`, `src/db/*`, or `firebase-admin`. Backend files (`P3`, `P4`) never import React components.
- **Rule 3 (Problem-Statement Tool Slot):** When the official PRISM AI problem statement is provided (`TBD`), P3 implements the AI processor (`server/tools/*`), P4 exposes `/api/tools/*` + any needed PostgreSQL tables, and P2 builds the UI in `src/modules/tools/`.
