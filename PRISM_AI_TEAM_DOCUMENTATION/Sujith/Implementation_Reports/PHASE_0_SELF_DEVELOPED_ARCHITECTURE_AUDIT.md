# PRISM AI — Phase 0: Complete Architecture Audit & Migration Plan
> **Author:** Sujith (Team CodeCatalysts)  
> **Project:** PRISM AI (`C:\Users\sujit\.gemini\antigravity\scratch\prism.ai`)  
> **Objective:** Transition from external LLM inference dependencies to a 100% self-developed deterministic multi-agent repository intelligence, review, repair, and verification platform — while preserving Firebase Authentication, Google Login, Guest mode, React/Vite UI, Express APIs, GitHub/ZIP imports, and diff/download workflows.

---

## 1. Existing Architecture Overview

PRISM AI consists of two primary tiers sharing strongly typed contracts in `src/types/contracts.ts`:

- **Frontend (React 19 + TypeScript + Vite 8 + Tailwind CSS v4):**
  - Entry & Routing: `src/main.tsx`, `src/App.tsx`, `src/components/PrismIntroPage.tsx`, `src/components/auth/AuthPage.tsx`
  - Main Workspace Shell: `src/modules/app/PrismAppShell.tsx`
  - Code Studio & Repair UI: `src/modules/studio/CodeEditorPane.tsx`, `src/modules/studio/FileExplorerTree.tsx`, `src/modules/studio/FindingsRepairPanel.tsx`, `src/modules/studio/FixAllPreviewModal.tsx`, `src/modules/studio/ImportModals.tsx`, `src/modules/studio/GitHubImportModal.tsx`, `src/modules/studio/GitHubSyncModal.tsx`, `src/modules/studio/repairUtils.ts`
  - Dashboards & History: `src/modules/dashboard/DashboardView.tsx`, `src/modules/history/HistoryView.tsx`, `src/modules/projects/ProjectsView.tsx`, `src/modules/settings/SettingsView.tsx`
  - Floating Assistant & Voice: `src/modules/workspace/AiWorkspaceView.tsx`, `src/modules/workspace/VoiceModeModal.tsx`, `src/modules/workspace/voiceSettings.ts`
  - API & Auth Clients: `src/services/workspaceService.ts`, `src/auth/authClient.ts`, `src/firebase/firebase.ts`, `src/firebase/firestoreWorkspace.ts`
- **Backend (Node.js + Express 4 + TypeScript, bundled via `esbuild` to `api/index.js` for Vercel):**
  - App & Routing Hub: `server.ts`, `server/vercelEntry.ts`, `server/createAuthApp.ts`
  - Analysis & Repair Engine: `server/codeAnalysisEngine.ts`, `server/review/specialistAgents.ts`, `server/review/coordinator.ts`, `server/review/agentSchemas.ts`
  - External AI Inference Layer (Target for Phase-by-Phase Replacement): `server/aiService.ts`, `server/aiProviderRegistry.ts`, `server/aiProviderChain.ts`, `server/aiProviders.ts`, `server/groqService.ts`, `server/groqRoutes.ts`, `server/config/groq.ts`
  - Core Platform Services (Preserve): `server/authStore.ts`, `server/workspaceStore.ts`, `server/githubService.ts`, `server/githubConnectionStore.ts`, `server/emailDelivery.ts`, `server/oauthProviders.ts`, `server/teamRoutes.ts`, `server/teamService.ts`, `server/teamUtils.ts`, `src/lib/firebase-admin.ts`, `src/db/*`

---

## 2. Dependency Map (Frontend -> Backend Routes -> Engines & External Inference)

| Frontend Surface | Backend Route(s) | Backend Service / Engine | External Inference? | Disposition |
|---|---|---|---|---|
| `AuthPage.tsx`, `authClient.ts`, `firebase.ts` | `/api/auth/me`, `/api/app/session`, `/api/auth/firebase`, `/api/auth/login`, `/api/auth/signup`, `/api/auth/guest`, `/api/auth/logout`, `/api/auth/providers` | `authStore.ts`, `src/lib/firebase-admin.ts`, `oauthProviders.ts` | **No** (Firebase ID token verification & OAuth) | **Preserve untouched** |
| `GitHubImportModal.tsx`, `GitHubSyncModal.tsx`, `ImportModals.tsx` | `/api/github/*`, `/api/code/github/import`, `/api/code/github/pr/publish`, `/api/code/diff/parse` | `githubService.ts`, `githubConnectionStore.ts`, `codeAnalysisEngine.ts` (`parseUnifiedDiffToFiles`, `publishGitHubPrReview`) | **No** (GitHub REST API & diff parser) | **Preserve & integrate** |
| `PrismAppShell.tsx`, `CodeEditorPane.tsx`, `FindingsRepairPanel.tsx` | `/api/code/analyze`, `/api/code/analyze/stream`, `/api/code/demo`, `/api/code/reviews` | `codeAnalysisEngine.ts` (`scanSingleFileAgents`, `runOsvDependencyAudit`), `review/specialistAgents.ts`, `review/coordinator.ts` | **Yes (Partial)** — Static regex + OSV are deterministic; `runSpecialistAiAgents()` & `coordinateMultiAgentFindings()` call Gemini/Groq/secondary LLMs | **Phase 1–3 Replacement** |
| `FindingsRepairPanel.tsx`, `FixAllPreviewModal.tsx`, `PrismAppShell.tsx` | `/api/code/fix`, `/api/code/repair/verify` | `codeAnalysisEngine.ts` (`generateCodeFixSuggestion`, `tryBuildDeterministicDependencyFix`, `verifyAppliedCodeRepair`, `validateCodeSyntaxAndStructure`) | **Yes (Partial)** — Manifest dep upgrades & `verifyAppliedCodeRepair` static checks are deterministic; code fix synthesis & non-deterministic verification call Gemini/Groq/chain | **Phase 4 Replacement** |
| `AiWorkspaceView.tsx`, `VoiceModeModal.tsx` | `/api/ai/chat`, `/api/ai/chat/stream`, `/api/ai/providers/orchestrate`, `/api/ai/health`, `/api/ai/providers`, `/api/groq/*` | `aiService.ts`, `aiProviderChain.ts`, `aiProviders.ts`, `groqService.ts`, `groqRoutes.ts`, `workspaceStore.ts` | **Yes (Full)** — Uses Gemini, Groq, SambaNova, OpenRouter, Mistral, Cloudflare, NVIDIA | **Preserve in Phase 1; Phase 5 Deterministic Assistant replacement** |
| `SettingsView.tsx`, `PrismAppShell.tsx` (Admin drawer) | `/api/settings`, `/api/admin/providers*`, `/api/groq/settings` | `aiProviderRegistry.ts`, `groqService.ts`, `workspaceStore.ts` | Manages provider configuration | **Preserve during migration** |
| `DashboardView.tsx`, `ProjectsView.tsx`, `HistoryView.tsx` | `/api/workspace/summary`, `/api/projects*`, `/api/conversations*`, `/api/saved*`, `/api/history` | `workspaceStore.ts`, `src/db/workspaceRepository.ts` | **No** | **Preserve untouched** |

---

## 3. Complete External Inference Dependency Inventory

| Backend File | Inference Symbols / Providers Used | Purpose in Current System |
|---|---|---|
| `server/aiService.ts` | `@google/genai` (`GoogleGenAI`), `generatePrismReply`, `streamPrismReply`, `generateStructuredGeminiCall`, `checkAiHealth` | Primary Gemini text/streaming & structured JSON calls |
| `server/groqService.ts`, `server/config/groq.ts`, `server/groqRoutes.ts` | `groq-sdk`, `askGroq`, `/api/groq/chat`, `/api/groq/test`, `/api/groq/settings` | Groq GPT-OSS / Llama inference & encrypted key management |
| `server/aiProviderChain.ts` | `executeChatWithFallbackChain` (`gemini -> groq -> sambanova -> openrouter -> mistral -> cloudflare -> nvidia`) | OpenAI-compatible HTTP chat fallback chain |
| `server/aiProviderRegistry.ts` | `MANAGED_PROVIDERS`, `resolveProviderRuntimeConfig`, `testManagedProvider` | Provider runtime status & encrypted secret resolution |
| `server/aiProviders.ts` | `callSecondaryReviewProvider`, `orchestrateProvidersPrompt`, `getAllAiProviderStatuses` | Multi-provider fan-out & secondary LLM review fallback |
| `server/review/specialistAgents.ts` | `runSpecialistAiAgents` (Security -> Gemini reasoning; Performance -> Gemini Flash; Quality -> Groq + secondary fallbacks) | LLM-generated specialist findings JSON |
| `server/review/coordinator.ts` | `coordinateMultiAgentFindings` (Gemini -> Groq -> secondary + deterministic deduplication/bounds checks) | LLM deduplication/verdict/summary enrichment |
| `server/codeAnalysisEngine.ts` | `generateCodeFixSuggestion` (lines 1840–1917), `verifyAppliedCodeRepair` non-deterministic AI check (lines 2187–2250), `analyzeCodeProject` Stage B/C calls | LLM patch generation & AI verification fallback |
| `server/createAuthApp.ts` | `/api/ai/chat`, `/api/ai/chat/stream`, `/api/ai/providers/orchestrate`, `/api/ai/health`, `/api/ai/providers`, `/api/admin/providers*` | HTTP routing into the external provider layer |

---

## 4. Current Capabilities vs. Missing Self-Developed Capabilities

### Reusable Existing Components
- Deterministic rule scanners in `server/codeAnalysisEngine.ts` (`scanSingleFileAgents`: `SEC-*`, `PERF-*`, `QUAL-*`) & SHA-256 file cache.
- OSV.dev advisory query pipeline (`runOsvDependencyAudit`) and deterministic manifest patcher (`tryBuildDeterministicDependencyFix`) in `server/codeAnalysisEngine.ts`.
- Syntax & regression validator (`validateCodeSyntaxAndStructure`, `verifyAppliedCodeRepair`) in `server/codeAnalysisEngine.ts`.
- GitHub PR diff parser (`parseUnifiedDiffToFiles`), safe PR comment publisher (`publishGitHubPrReview`), webhook HMAC verifier, and path/SSRF guards in `server/githubService.ts`.
- Secret redaction & prompt sanitization in `server/teamUtils.ts` (`redactSecretsInText`).
- Repair eligibility, overlap/conflict detection, transactional patch applier, and ledger metrics in `src/modules/studio/repairUtils.ts`.
- Complete Phase 1–4 UI (`CodeEditorPane`, `FindingsRepairPanel`, `FixAllPreviewModal`, `FileExplorerTree`, `InitialWorkspaceHero`).

### Missing Capabilities Required for Self-Developed Architecture
1. **Repository Intelligence Engine (`server/intelligence/` — Phase 1 Target):**
   - Recursive workspace/filesystem scanner supporting both local directory roots and in-memory uploaded/imported code bundles, ignoring `.git`/`node_modules`/`dist`/`build` and preventing path traversal.
   - Real TypeScript/JavaScript AST parsing (note: repo's `typescript@7.0.2` root package exposes only `{ version, versionMajorMinor }` and no `ts.createSourceFile` sync JS API; resolved by adding pure-JS `@babel/parser@^7.26.0` supporting Node `>=6.0.0`, Vercel serverless, TS/TSX/JS/JSX, and `errorRecovery: true`).
   - Structured `SymbolIndex` (functions, classes, methods, variables, imports, exports, function calls, parameters, return types, parent/child scoping, export status, and cross-file references).
   - Resolved repository `ImportGraph` distinguishing `resolved_internal`, `external_package`, and `unresolved` edges without guessing.
   - Explicit language support classification (`supported`, `partially_supported`, `unsupported`, `parse_failed`).
2. **Phase 2–4 Future Targets (Out of Scope for Phase 1):**
   - AST + control-flow/taint Security, Performance, Code Quality, and Dependency specialist agents replacing `specialistAgents.ts` LLM calls.
   - Deterministic Coordinator replacing `coordinator.ts` LLM verdict calls.
   - AST/rule-based deterministic code repair synthesis replacing `generateCodeFixSuggestion` LLM calls.
   - Deterministic workspace Q&A assistant backed by `RepositoryIntelligenceResult` (Phase 5).

---

## 5. Firebase & Google Login Preservation Assessment

- **Verified Config & Integration Files:**
  - `firebase-applet-config.json` (`projectId`, `appId`, `apiKey`, `authDomain`, `firestoreDatabaseId`)
  - `src/firebase/firebase.ts` (`initializeApp`, `getFirestore`, `getAuth`, `GoogleAuthProvider`, `GithubAuthProvider`)
  - `src/auth/authClient.ts` (`signInWithPopup` / `signInWithRedirect` -> `/api/auth/firebase`)
  - `src/lib/firebase-admin.ts` (`verifyFirebaseIdToken`)
  - `src/firebase/firestoreWorkspace.ts` & `firestore.rules`
- **Assessment:** Firebase's client `apiKey` is a public Firebase project identifier for client SDK initialization and OAuth flows, **not** an LLM inference secret. No Firebase configuration, OAuth provider setup, session middleware, or login route will be altered or removed during Phase 0–5.

---

## 6. Phased Migration Strategy

1. **Phase 0 (This Audit):** Document dependency map, inference sites, compiler API findings, and Firebase preservation baseline. **Zero removal of existing providers.**
2. **Phase 1 (Current Task):** Build `server/intelligence/` (Scanner, Language Detector, AST Parser, Symbol Index, Dependency/Import Graph, Intelligence Metrics, Schema) with full integration export & optional read-only API hook (`POST /api/code/intelligence` gated behind `requireAuth` & `requireSameOrigin`) + 20+ automated tests. **Do not modify auth, dashboard design, or Gemini/Groq configurations.**
3. **Phase 2:** Replace LLM calls in Security, Performance, Quality, and Dependency agents with deterministic AST/dataflow/graph analyzers consuming `RepositoryIntelligenceResult`.
4. **Phase 3:** Make `coordinator.ts` 100% deterministic (graph-backed evidence/path/symbol corroboration and confidence scoring).
5. **Phase 4:** Implement deterministic AST/template code repair generation and multi-check verification without external LLMs.
6. **Phase 5:** Replace chat/assistant inference with deterministic codebase-indexed engineering Q&A and retire external LLM keys cleanly after parity verification.

---

## 7. Risks & Compatibility Constraints

- **TypeScript 7 Native Package Quirks:** Installed `typescript@7.0.2` removed `ts.createSourceFile` from its root export (breaking `@typescript-eslint/typescript-estree`). Adding `@babel/parser@^7.26.0` (pure JS, Node `>=6`, 1 dependency `@babel/types`) guarantees cross-platform local Windows + Linux Vercel serverless execution without touching `typescript@7.0.2` or breaking `tsc --noEmit`.
- **Vercel Serverless Execution:** Bundle output `api/index.js` externalizes `dependencies`; therefore `@babel/parser` must live in `dependencies` (not `devDependencies`), and filesystem scanning must enforce strict size, file count, timeout, and path-traversal guards.
- **Backward API Compatibility:** Existing routes (`/api/code/analyze`, `/api/code/fix`, `/api/code/repair/verify`, `/api/ai/chat/stream`) and `src/types/contracts.ts` remain intact throughout Phase 1.
