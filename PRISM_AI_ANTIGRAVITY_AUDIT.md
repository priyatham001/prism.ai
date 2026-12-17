# PRISM AI — Complete Repository & Architecture Audit (`PRISM_AI_ANTIGRAVITY_AUDIT.md`)

**Date:** 2026-12-17  
**Repository:** `https://github.com/priyatham001/prism.ai.git`  
**Active Working Branch:** `fix/production-auth-vercel` (latest commit `50edb29`) — strictly separated from `main`  
**Super Admin / Final Approver:** Priyatham (`P4`, default bound admin email `nani68629@gmail.com` + `PRISM_ADMIN_EMAILS`)  
**Audit Scope:** Full read-only inspection of frontend, backend, database, authentication, AI providers, GitHub workflows, multi-agent analysis, voice features, testing, and team permissions prior to modifying any application files.

---

## 1. Executive Summary

PRISM AI is already a substantial full-stack React + TypeScript + Express + Vercel Serverless application—not a blank template. It currently includes:
- A 3D Three.js/CSS/SVG **PRISM AI opening showcase** (`src/components/PrismIntroPage.tsx`, `src/prism/*`) with adaptive mobile performance fallback (`src/prism/deviceCapabilities.ts`).
- **Authentication & session infrastructure** supporting Guest Mode (`POST /api/auth/guest`), Firebase Google Sign-In (`signInWithPopup` + `signInWithRedirect` recovery + server token verification via `src/lib/firebase-admin.ts`), email/password signup/verification/reset (`server/authStore.ts`, `server/emailDelivery.ts`), and OAuth scaffolds (`server/oauthProviders.ts`).
- **Workspace & Studio UI** (`src/modules/app/PrismAppShell.tsx`) with collapsible sidebar, Dashboard (`DashboardView.tsx`), Projects (`ProjectsView.tsx`), History & Saved (`HistoryView.tsx`), Settings (`SettingsView.tsx`), Team Docs & Prompt Archive (`TeamDocsView.tsx`, `PromptArchiveView.tsx`), Embedded AI Chat (`AiWorkspaceView.tsx`), Multi-Tab Code Viewer (`CodeEditorPane.tsx`), and Multi-Agent Code Review (`CodeReviewDashboard.tsx`).
- **Two parallel code analysis pipelines** (`server/codeAnalysisEngine.ts` + `server/reviewCoordinator.ts`/`server/staticAnalyzers.ts`), safe ZIP/diff/file/paste importers (`server/zipImportService.ts`, `server/importStore.ts`), GitHub OAuth & public repo importer (`server/githubService.ts`), and Groq/Gemini/OpenRouter/Cloudflare integrations (`server/aiService.ts`, `server/aiProviders.ts`, `server/groqService.ts`).

However, across the **10 next-stage platform objectives**, key architectural gaps, duplicated pipelines, missing modules (`src/modules/preview/`, hierarchical file tree, multi-file AI editing, Git branch/commit/PR creation, automated test runner), and unconfigured local secrets prevent end-to-end completion today.

---

## 2. Technology Stack & Runtime Configuration

| Layer | Verified Implementation | Files |
|---|---|---|
| Frontend Framework | React `19.0.1`, Vite `8.3.0`, TypeScript `7.0.2`, Tailwind CSS `v4.3.3` (`@tailwindcss/vite`), `motion` `12.23.24`, `lucide-react`, `three` `0.187.0` | `package.json`, `vite.config.ts`, `tsconfig.json`, `src/main.tsx` |
| Backend Runtime | Node + Express `4.21.2` (`tsx server.ts` locally), bundled for Vercel Serverless (`esbuild server/vercelEntry.ts` → `api/index.js`, `maxDuration: 60`s) | `server.ts`, `server/vercelEntry.ts`, `server/createAuthApp.ts`, `vercel.json` |
| Client Archive / Parsing | `fflate` `0.8.4` (ZIP extraction on both browser `ImportModals.tsx` and server `server/zipImportService.ts`) | `package.json`, `server/zipImportService.ts`, `src/modules/studio/ImportModals.tsx` |
| AI SDKs | `@google/genai` `2.4.0` (`gemini-3.5-flash-lite`), `groq-sdk` `1.6.0`, fetch adapters for OpenRouter & Cloudflare Workers AI | `server/aiService.ts`, `server/aiProviders.ts`, `server/groqService.ts` |
| Database / Persistence | 4-mode persistence architecture:<br>1. PostgreSQL / Cloud SQL via Drizzle ORM (`drizzle-orm`, `pg`) when `SQL_HOST`/`SQL_USER`/`SQL_PASSWORD`/`SQL_DB_NAME` are set.<br>2. Vercel KV / Upstash Redis REST (`KV_REST_API_URL`/`TOKEN` or `UPSTASH_REDIS_REST_*`).<br>3. Local JSON stores under `.data/` (active locally).<br>4. Firebase Firestore client rules/workspace profile (`modular-hangout-3t3g1`). | `src/db/index.ts`, `src/db/schema.ts`, `src/db/workspaceRepository.ts`, `src/db/teamRepository.ts`, `server/authStore.ts`, `server/workspaceStore.ts`, `server/importStore.ts`, `firebase-applet-config.json` |

### Build & Tooling Health (Verified Locally on `2026-12-17`)
- `npm run lint` (`tsc --noEmit`): **Passes** (exit `0`).
- `npm run build` (`vite build` + `esbuild server/vercelEntry.ts` → `api/index.js`): **Passes** (`dist/` + `api/index.js`).
- `npx eslint .`: **Exits `0`, but misconfigured for code quality** — `eslint.config.mjs` explicitly ignores `src/**/*`, `server/**/*`, `*.ts`, `*.tsx`, `*.js` and only runs `@firebase/eslint-plugin-security-rules`.
- **Automated Test Suite in Repo:** **Missing** from `package.json` (`test` script does not exist; only `firestore.rules.test.ts` and external scratch verification scripts exist).
- `.env` file locally: **Absent** (`NO_.ENV_FILE`), so all optional server secrets are currently unset in local dev unless exported in environment.

---

## 3. Authentication & Security Audit

### Auth Architecture (`server/createAuthApp.ts`, `server/authStore.ts`, `server/oauthProviders.ts`, `src/auth/authClient.ts`, `src/lib/firebase-admin.ts`)
- **Session Mechanism:** Signed HTTP-only `prism_session` cookie + in-memory `Authorization: Bearer` token fallback (`src/auth/sessionToken.ts`) to handle cross-site/iframe previews seamlessly.
- **CSRF & Abuse Guards:** `requireSameOrigin` checks `Origin` / `Referer` against `APP_URL`, `ALLOWED_ORIGINS`, `VERCEL_*` URLs, and localhost origins; per-user/IP sliding rate limiting (`checkRateLimit`).
- **Configured Auth Flows Verified via Live Probe (`GET /api/auth/providers`):**
  - `guest` (`POST /api/auth/guest`): **Working** (creates isolated session, persists across page refresh, recovers automatically if entering `#/app` unauthenticated).
  - `google` (Firebase client SDK in `src/firebase/firebase.ts` + server JWT verification in `src/lib/firebase-admin.ts` → `POST /api/auth/firebase`): **Configured (`providers.google.configured = true`)** via Firebase project `modular-hangout-3t3g1`. Includes `signInWithRedirect` fallback on `auth/popup-blocked` and `consumeFirebaseRedirectResult()` on startup.
  - Server-side OAuth (`github`, `apple`, `microsoft`) and Email delivery (`RESEND_API_KEY`): **Not configured locally (`false`)** because `GITHUB_CLIENT_ID`/`SECRET`, `APPLE_CLIENT_ID`/`SECRET`, `MICROSOFT_CLIENT_ID`/`SECRET`, `RESEND_API_KEY`, and `AUTH_SECRET` are unset locally.
- **Security Findings / Risks Identified:**
  1. When `AUTH_SECRET` is unset on Vercel/Node, `authStore.ts` cannot sign durable cookies across serverless cold starts (`/api/health` reports `authSecretConfigured: false`, and without KV/SQL, serverless falls back to ephemeral `/tmp/prism-ai-data`).
  2. `src/components/auth/AuthPage.tsx` calls `signInWithFirebaseGoogle()`, while `signInWithFirebaseGitHub()` (added in `src/auth/authClient.ts`) is not yet wired into `AuthPage.tsx`'s GitHub login handler if Firebase GitHub Auth is desired alongside server OAuth.
  3. Server logs and code importers strictly strip `.env`, `.pem`, `.key`, `.p12`, `.pfx`, credentials files, and redact secrets inside team documentation (`redactSecretsInText`).

---

## 4. Complete Backend API Route Inventory

| Group | Verified Routes (`server/createAuthApp.ts`, `server/teamRoutes.ts`, `server/groqRoutes.ts`) |
|---|---|
| Health & Session | `GET /api`, `GET /api/health`, `GET /api/app/session` |
| Auth & OAuth | `GET /api/auth/providers`, `GET /api/auth/me`, `GET /api/auth/oauth/:provider/url`, `GET|POST /auth/callback/:provider`, `POST /api/auth/signup`, `POST /api/auth/verify-email`, `POST /api/auth/resend-verification`, `POST /api/auth/login`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `POST /api/auth/guest`, `POST /api/auth/firebase`, `POST /api/auth/logout` |
| Workspace & CRUD | `GET /api/workspace/summary`, `GET|POST /api/projects`, `PATCH|DELETE /api/projects/:id`, `GET /api/conversations`, `GET|DELETE /api/conversations/:id`, `DELETE /api/history`, `GET|POST /api/saved`, `DELETE /api/saved/:id`, `GET|PATCH /api/settings` |
| AI Engine & Providers | `GET /api/ai/health`, `GET /api/ai/providers`, `POST /api/ai/providers/orchestrate`, `POST /api/ai/chat`, `POST /api/ai/chat/stream`, `GET|PATCH /api/groq/settings`, `POST /api/groq/test`, `POST /api/groq/chat` |
| GitHub Integration | `GET /api/github/status`, `GET /api/github/oauth/url`, `GET /api/github/callback`, `POST /api/github/disconnect`, `GET /api/github/repos`, `GET /api/github/branches`, `GET /api/github/commits`, `GET /api/github/pulls`, `POST /api/github/import`, `POST /api/github/pulls/:number/comment` |
| Imports & Multi-Agent Reviews | `GET /api/imports`, `GET|DELETE /api/imports/:id`, `POST /api/imports/zip`, `POST /api/imports/files`, `POST /api/imports/diff`, `POST /api/imports/paste`, `POST /api/reviews/run`, `GET /api/reviews`, `GET /api/reviews/:id`, `PATCH /api/reviews/:id/findings/:findingId`, `POST /api/reviews/:id/findings/:findingId/explain` |
| Studio Code Pipeline | `POST /api/code/github/import`, `POST /api/code/diff/parse`, `POST /api/code/analyze`, `POST /api/code/fix`, `GET /api/code/reviews`, `DELETE /api/code/reviews/:id` |
| Team Governance & Audit | `GET /api/team/me`, `GET /api/team/members`, `PATCH /api/team/members/:memberKey/binding`, `GET /api/team/folders`, `GET|POST /api/team/docs`, `GET|PATCH|DELETE /api/team/docs/:id`, `GET /api/team/docs/:id/download`, `POST /api/team/docs/upload`, `GET /api/team/docs/:id/versions`, `POST /api/team/docs/:id/approve`, `POST /api/team/docs/:id/request-changes`, `POST /api/team/docs/:id/rollback`, `GET|POST /api/team/tasks`, `PATCH|DELETE /api/team/tasks/:id`, `GET /api/team/prompts`, `GET /api/team/prompts/export`, `GET /api/team/activity`, `GET /api/team/audit-logs` |

---

## 5. AI Provider Integration Verification (`http://localhost:3000`)

Live probe results captured against running dev server (`npm run dev`):
- **Google Gemini (`server/aiService.ts`):**
  - Model: `gemini-3.5-flash-lite` (validated as current Gemini model in Gemini API docs).
  - Status (`GET /api/ai/health?force=1`): `state: "configuration_error"`, `configured: false`, `errorCode: "MISSING_API_KEY"` (local `GEMINI_API_KEY` not set).
  - Architecture: Streaming (`POST /api/ai/chat/stream`), deep thinking (`ThinkingLevel.MEDIUM`), retry budget (`52s`, up to `5` attempts), structured JSON (`generateStructuredAiJson`), finding explanations (`explainReviewFindingWithAi`), and honest configuration errors (no fake AI fallbacks).
- **Groq (`server/groqService.ts`, `server/groqRoutes.ts`):**
  - Status (`GET /api/groq/settings`): `enabled: true`, `configured: false`, `defaultModel: "llama-3.3-70b-versatile"`, `keySource: "none"`.
  - Features: AES-encrypted admin key storage + model/temp/token controls gated behind Super Admin Priyatham (`identity.isSuperAdmin`), rate limit `30 req/min`.
- **OpenRouter & Cloudflare Workers AI (`server/aiProviders.ts`):**
  - OpenRouter (`meta-llama/llama-3.3-70b-instruct:free`): `configured: false`, `status: "not_configured"` (`OPENROUTER_API_KEY` unset).
  - Cloudflare (`@cf/meta/llama-3.1-8b-instruct`): `configured: false`, `status: "not_configured"` (`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` unset).

---

## 6. Four-Person Team Structure & Permissions (`server/teamUtils.ts`, `server/teamService.ts`, `server/teamRoutes.ts`)

| Code | Member | Role | Default Scope & Guardrails |
|---|---|---|---|
| **P1** | **Sujith** | `member` (`team/sujith`) | Intro Experience (`PrismIntroPage.tsx`, `src/prism/*`) & Auth UI (`AuthPage.tsx`, `AuthBackdrop.tsx`). Restricted from modifying backend/DB/team admin bindings. |
| **P2** | **Avinash** | `member` (`team/avinash`) | Main Frontend Shell (`PrismAppShell.tsx`, `DashboardView.tsx`, `AiWorkspaceView.tsx`, `ProjectsView.tsx`, `HistoryView.tsx`, `SettingsView.tsx`). |
| **P3** | **Vikas** | `member` (`team/vikas`) | AI Engine & Code Analysis (`aiService.ts`, `aiProviders.ts`, `codeAnalysisEngine.ts`, `reviewCoordinator.ts`, `staticAnalyzers.ts`). |
| **P4** | **Priyatham** | `super_admin` (`main`) | **SUPER ADMIN & Final Approver.** Sole authority for `/api/team/members/:memberKey/binding`, `/api/team/docs/:id/approve`, `/api/team/docs/:id/request-changes`, `/api/team/docs/:id/rollback`, `/api/groq/settings` (`PATCH`), `/api/team/prompts/export`, and audit logs. Bound by default to `nani68629@gmail.com` or `PRISM_ADMIN_EMAILS`. |

All team permission checks are enforced server-side in `server/teamRoutes.ts` (`requireTeamMember`, `requireSuperAdmin`) and `server/groqRoutes.ts`, with full audit logging (`appendTeamAuditLog`).

---

## 7. Gap Analysis Against the 10 Next Major Objectives

| # | Objective | Current Status | Verified Evidence & Exact Gaps / Bugs |
|---|---|---|---|
| **1** | Direct GitHub repository import | **Working (Needs Unification)** | `server/githubService.ts` + `PlusImportModal.tsx` support GitHub OAuth, repo/branch/commit/PR selection, tarball fast-path, and public repo URL import; `src/utils/githubImport.ts` provides standalone public API fetch. **Gap:** Two separate backend import pipelines (`POST /api/code/github/import` vs `POST /api/github/import`) duplicate logic and diverge in stored state (`codeFiles` vs `importStore`). |
| **2** | Full project file explorer | **Partial (Flat List Only)** | `PrismAppShell.tsx` lines `1032–1091` render a flat filtered list in a `max-h-44` container with finding count badges. **Gap:** No collapsible hierarchical directory/folder tree, no new file/folder creation, rename, delete, or dirty-file indicators. |
| **3** | Professional code editor | **Partial** | `CodeEditorPane.tsx` + `codeSyntax.tsx` provide multi-file tabs, regex syntax highlighting in view mode, line numbers, finding badges, line-jump, and a plain `<textarea>` edit toggle. **Gap/Bug:** Edit mode has no syntax highlight alignment, search/replace, indentation/tab handling, or save/persistence to `importStore` / backend (edits exist only in volatile React state). |
| **4** | Isolated live application preview | **Missing** | No `src/modules/preview/` module (`LivePreviewPane` / sandboxed `iframe` runner) exists yet; imported web apps (HTML/CSS/JS/React/Vite snippets) cannot be previewed safely inside Studio. |
| **5** | Project-aware AI assistant | **Working (Single-File Context Cap)** | `AiWorkspaceView.tsx` injects `studioContext` (source label, file count, summary counts, selected finding, active file up to `18000` chars) and `activeImport` paths into `POST /api/ai/chat/stream`. **Gap:** Cannot automatically index/retrieve relevant helper files across the loaded workspace unless manually attached or currently focused; requires server `GEMINI_API_KEY` or configured backup provider. |
| **6** | Multi-agent security, performance and code quality analysis | **Working (Split Across 2 Engines)** | `server/reviewCoordinator.ts` + `staticAnalyzers.ts` + `CodeReviewDashboard.tsx` implement 3 agents, deduplication, human decisions (`accepted`/`rejected`/`reviewed`/`false_positive`), and PR commenting; `server/codeAnalysisEngine.ts` separately powers `CodeEditorPane` + OSV advisories. **Gap:** Dual engines should be consolidated cleanly; `src/utils/downloadReport.ts` (`.md`/`.pdf` export) is built standalone and not yet wired into `CodeReviewDashboard.tsx`. |
| **7** | Voice input and output | **Working (Modal & Settings) / Standalone Widget Unplugged** | `VoiceModeModal.tsx`, `voiceSettings.ts`, `voiceUtils.ts`, and `VoiceSettingsSection.tsx` work cleanly in Studio & Settings. **Gap:** `VoiceRecordingBar.tsx` and standalone `src/components/VoiceChatBot.tsx` (voice commands `"review_code"`, `"check_security"`, `"download_report"`, `"stop"`) are not yet plugged into `AiWorkspaceView.tsx` composer / toolbar. |
| **8** | AI-assisted multi-file editing | **Missing** | Only single-finding single-file fix (`POST /api/code/fix` + `FixDiffPreviewCard`) exists today. **Gap:** No backend endpoint or Studio UI for generating, diff-previewing, selectively approving, applying, or rolling back coordinated edits across multiple workspace files simultaneously, nor saving edited snapshots. |
| **9** | Browser-based application testing | **Missing in Repo** | No `npm test` script or committed Playwright/Vitest test suite exists (`verify_prism_suite.mjs` / `cdp_diag.mjs` live in agent scratch). Also `eslint.config.mjs` ignores all TypeScript/React code. |
| **10** | Git diff, commit and pull request workflows | **Partial (Read + PR Comment Only)** | Supports importing unified diffs, browsing repos/branches/commits/PRs, and posting confirmed PR review comments (`POST /api/github/pulls/:number/comment`). **Gap:** Missing local workspace working-tree diff view (original imported snapshot vs edited `codeFiles`), creating a branch, committing multi-file edits to GitHub, and creating Pull Requests (`workspaceGitRoutes` missing). |

### Notable Code-Level Bugs & Cleanups Needed
1. **`VoiceRecordingBar` & `VoiceChatBot` unreferenced:** Built cleanly and passing `tsc`, but neither is rendered in `AiWorkspaceView.tsx` yet.
2. **`downloadReport.ts` & `demoCode.ts` unreferenced:** Ready standalone utilities not yet exposed as UI buttons ("Download Report .md/.pdf", "Load Demo Vulnerable Python Repo") in `CodeReviewDashboard.tsx` / `PlusImportModal.tsx`.
3. **Volatile Studio edits:** Calling `onUpdateFileContent` or `handleConfirmApplyFix` in `PrismAppShell.tsx` mutates client state `codeFiles` only—no `PATCH /api/imports/:id/files` persistence and no original-vs-edited baseline snapshot for `git diff`.
4. **Dual analysis schemas (`CodeReviewReport` vs `ReviewReport`):** Importing via Studio top bar calls `/api/code/*`, whereas importing via `+` modal / Review tab calls `/api/github/*` & `/api/reviews/*`, leading to inconsistent state unless synced carefully.
5. **Firebase GitHub login mismatch in `AuthPage.tsx`:** `signInWithFirebaseGitHub()` exists in `src/auth/authClient.ts`, while `AuthPage.tsx` only special-cases `google` for Firebase popup sign-in.

---

## 8. Recommended Phased Implementation Plan (Awaiting Approval Before Editing Code)

All implementation work will stay strictly on a non-`main` development branch (continuing on `fix/production-auth-vercel` or a clean feature branch branched from it), preserve all working intro/auth/team-permission flows, and preserve P4 Priyatham Super Admin approvals.

### Phase 1 — Unify Workspace Snapshot State, Persistence & Environment Hygiene
- Add original-baseline + working-copy file storage & `PATCH /api/imports/:id/files` (with user ownership enforcement and original snapshot preservation for diffs).
- Add workspace import adapters so `/api/imports/*` and Studio `codeFiles` share one canonical source of truth without breaking existing `/api/code/*` endpoints.
- Document required `.env` keys (`GEMINI_API_KEY`, `AUTH_SECRET`, `GITHUB_CLIENT_ID`/`SECRET`, `KV_REST_API_*` or `SQL_*`) so operators can enable live AI & GitHub OAuth immediately.

### Phase 2 — Hierarchical File Explorer & Upgraded Code Editor (`P2`)
- Build `src/modules/studio/FileExplorerTree.tsx` with recursive collapsible folder tree, search highlighting, dirty (`M`) / issue count markers, new file, rename, and delete actions.
- Upgrade `CodeEditorPane.tsx` & `codeSyntax.tsx`: synchronized editable code surface (Tab key, line highlight, Cmd/Ctrl+F find in file, dirty badge, Reset-to-original action, save-to-workspace persistence).

### Phase 3 — Isolated Live Application Preview (`P2` / `P4`)
- Create `src/modules/preview/previewEngine.ts` + `src/modules/preview/LivePreviewPane.tsx`.
- Bundle multi-file HTML/CSS/JS (and lightweight client JSX/TSX preview where safe) inside a strictly sandboxed `<iframe sandbox="allow-scripts">` with strict CSP (`default-src 'none'`), capturing runtime console errors/logs back into the Studio panel for AI debugging—never accessing parent cookies/tokens (`allow-same-origin` disabled).

### Phase 4 — Project-Aware AI Assistant + Multi-File Editing Engine (`P3` / `P4`)
- Upgrade context selection in `server/aiService.ts` + `AiWorkspaceView.tsx` to include a compact workspace file tree + relevant multi-file excerpts within the safe token budget.
- Implement `POST /api/code/edit-plan` + Studio multi-file patch proposal UI: AI returns structured file ops (`modify` / `create` / `delete` + unified diff per file), user inspects unified diffs, checks/unchecks files, applies atomically to working copy, or rolls back cleanly.

### Phase 5 — Wire Voice Command Center, Inline Recording Bar & Report Export (`P1` / `P2`)
- Wire `VoiceRecordingBar.tsx` into `AiWorkspaceView.tsx` inline dictation and integrate `VoiceChatBot.tsx` commands (`"Review my code"`, `"Check security"`, `"Download report"`, `"Stop"`) cleanly alongside `VoiceModeModal.tsx`.
- Wire `downloadReport.ts` (`.md` & `.pdf`) into `CodeReviewDashboard.tsx` and `demoCode.ts` one-click demo loader into `PlusImportModal.tsx` / `CodeReviewDashboard.tsx`.

### Phase 6 — Git Diff, Commit & Pull Request Workflows (`P4`)
- Create `server/workspaceGitRoutes.ts` (plus GitHub Git Data API helpers in `server/githubService.ts`) using per-user encrypted GitHub OAuth tokens:
  - Compute real unified diff between original imported commit SHA / snapshot and edited Studio working files.
  - Explicit-confirmation workflows to create a branch from base branch, commit changed files, and open a Pull Request on GitHub—never auto-committing, auto-merging, or touching `main` without explicit user confirmation.

### Phase 7 — Automated Browser & Integration Test Suite (`P3` / `P4`)
- Enable proper ESLint coverage in `eslint.config.mjs` (TypeScript/React linting without breaking rules) and add reproducible test scripts (`npm test` / `npm run test:e2e`) covering Auth, Guest mode, GitHub & ZIP imports, File Explorer, Code Editor, Live Preview isolation, Multi-Agent Review, Multi-File Edits, and Git Diff/Commit/PR validation.

---

## 9. Confirmation Needed Before Proceeding

Per instructions, **no application files were modified during this audit**.  
Please confirm if you would like execution to begin with **Phase 1 & Phase 2** on our development branch (keeping `main` protected and Priyatham as `P4` Super Admin). If you also want live Gemini AI, Groq, or GitHub private-repo OAuth tested against live external APIs, add `GEMINI_API_KEY` (and optional `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` or `GROQ_API_KEY`) to `.env` locally (never committed to Git).
