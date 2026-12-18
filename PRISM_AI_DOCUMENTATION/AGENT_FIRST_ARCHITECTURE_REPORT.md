# PRISM AI — Agent-First Intelligence Architecture & User Experience Report

## 1. Executive Summary

PRISM AI has been architected as an **Agent-First Multi-Agent Code Intelligence Platform** centered on four visible, specialized agents:

1. **Security Agent** — Vulnerability analysis, authentication/authorization checks, input validation, SQL/command/XSS injection detection, secret exposure, and dependency security.
2. **Performance Agent** — Algorithmic complexity, expensive loops, N+1 database/network calls, memory and resource leaks, and runtime bottlenecks.
3. **Code Quality Agent** — Maintainability, readability, code duplication, type safety, error handling, and language-specific best practices.
4. **Coordinator** — Bounded context partitioning, specialist task assignment, controlled cross-agent collaboration, evidence validation, deduplication, and final consolidated reporting.

External AI providers (Gemini, Groq, SambaNova, OpenRouter, Mistral, Cloudflare Workers AI, NVIDIA NIM) are strictly encapsulated as replaceable server-side infrastructure behind a provider-independent gateway. Ordinary users interact solely with PRISM AI agents, while authorized Super Administrators have access to a dedicated Technical Diagnostics area.

---

## 2. Agent Responsibilities & Execution Architecture

### 2.1 Honest 8-State Lifecycle
Every agent and the Coordinator track real backend execution through eight explicit states (`AgentExecutionPhaseState` in `src/types/contracts.ts`):
- `idle`
- `initializing`
- `analyzing`
- `investigating_context`
- `validating_findings`
- `completed`
- `failed`
- `skipped`

Unrequested agents or agents with zero relevant files transition honestly to `skipped`. No simulated progress or fabricated findings are emitted.

### 2.2 Real-Time Execution & Cancellation
- **Asynchronous Execution**: `POST /api/reviews/run-async` starts `startAsyncMultiAgentReview` in `server/reviewCoordinator.ts` and returns a `runId` and initial `AgentExecutionRunSnapshot`.
- **Live Streaming**: `GET /api/reviews/runs/:runId/events` streams Server-Sent Events (SSE) backed by an in-memory `EventEmitter` run store, with `GET /api/reviews/runs/:runId` as a polling fallback.
- **Cancellation**: `POST /api/reviews/runs/:runId/cancel` aborts the run's `AbortController`, cleanly halting pending AI gateway calls and marking unfinished agents as `skipped`.

---

## 3. Context Flow & Language Analysis (`server/review/contextEngine.ts`)

Instead of sending an entire repository indiscriminately to every agent, `buildWorkspaceAnalysisContext` and `buildBoundedAgentContext` perform:
1. **Language & Module Detection**: Identifies source languages (TypeScript, JavaScript, Python, Go, etc.), top-level modules, and test files (`*.test.*`, `*.spec.*`, `__tests__/*`, `test_*.py`).
2. **Lightweight Structural & Dependency Extraction**: Extracts declared functions/classes/symbols, resolves relative imports into a workspace dependency graph, and computes reverse-dependency callers.
3. **Bounded Per-Agent Context**: Scores and selects up to 16 high-signal files per agent based on changed status, deterministic static-analyzer hits, domain signals (auth/SQL/exec for Security; loops/DB/network for Performance; complexity/error handling for Code Quality), and dependency neighbors.

---

## 4. Controlled Agent Collaboration (`server/reviewCoordinator.ts`)

After the initial parallel specialist pass, the Coordinator enters `investigating_context` for a **single bounded collaboration round** (`COLLAB_TIMEOUT_MS = 8000`):
- **Security -> Code Quality**: If Security Agent flags an unsafe input-handling, injection, or authentication issue, the Coordinator asks Code Quality Agent to inspect the validation and error-handling paths in that file and its resolved dependencies.
- **Performance -> Coordinator**: If Performance Agent flags a repeated DB/network query or loop bottleneck, the Coordinator traces the caller/dependency chain and records the collaboration trail in `collaborationEvents`.

Unlimited agent-to-agent loops are explicitly prevented.

---

## 5. Provider Abstraction & Failure Handling (`server/review/aiGateway.ts`)

- Agents request structured JSON analysis exclusively through `requestStructuredAgentAnalysis()` in `server/review/aiGateway.ts`.
- The gateway delegates to `executeChatWithFallbackChain()` (`server/aiProviderChain.ts`), which manages provider selection, 30s per-provider / 90s total timeouts, rate-limit handling, and silent fallback across configured providers.
- **Graceful Degradation**:
  - If all AI providers are unconfigured or fail, agents complete using deterministic static analyzers (`server/staticAnalyzers.ts`) and report `engineMode: 'static-only'` with a neutral diagnostic notice.
  - Every AI finding is validated by `validateAiCandidates()` against real file paths, line bounds, and non-empty redacted evidence; hallucinated file paths are rejected.

---

## 6. User-Facing Experience & Provider Hiding

- **Agent-First Analysis Screen** (`src/modules/review/AgentActivityPanel.tsx` & `CodeReviewDashboard.tsx`):
  - Heading: *"Your agents are working"*
  - Supporting text: *"PRISM AI is examining your code, understanding project dependencies, and validating potential issues."*
  - Four interactive agent cards (*Security Agent*, *Performance Agent*, *Code Quality Agent*, *Coordinator*) with live status badges, file/finding counts, and a detail modal showing assigned task, files inspected, categories, evidence collected, collaboration notes, and completion summary.
  - Final report includes **Overall Project Assessment**, detected languages, and findings grouped/filterable by Security, Performance, and Code Quality with Severity, File path, Line number, Evidence, Explanation, Confidence, and Suggested fix.
- **Provider Complexity Hidden**:
  - Removed provider switcher dropdowns, model badges (`Answered by Groq - ...`), and provider-specific labels from `AiWorkspaceView.tsx`, `DocumentAnalyzerModal.tsx`, `VoiceModeModal.tsx`, and normal-user `SettingsView.tsx`.

---

## 7. Admin Technical Diagnostics & Security Controls

- **Backend Telemetry** (`server/adminDiagnostics.ts`): Tracks per-provider request counts, failures, 429 rate limits, token consumption, latency, fallback history, and agent execution logs.
- **Authorization**: `GET /api/admin/diagnostics` verifies `resolveTeamMemberIdentity(user).isSuperAdmin` and returns `403 FORBIDDEN_SUPER_ADMIN_REQUIRED` to non-admin users.
- **Frontend View** (`src/modules/admin/AdminDiagnosticsView.tsx`): Rendered inside `SettingsView.tsx` exclusively when `isSuperAdmin` is true.
- **Secret Protection**: API keys remain encrypted server-side; outbound prompts and stored evidence are sanitized via `redactSecretsInText`.

---

## 8. Verification & Test Results

Executed inside `prism.ai/` after final edits:

| Check | Command | Result |
| --- | --- | --- |
| TypeScript Lint | `npm run lint` (`tsc --noEmit`) | **Passed** (0 errors) |
| Production Build | `npm run build` (`vite build` + `esbuild server/vercelEntry.ts`) | **Passed** (`dist/` + `api/index.js`) |
| Existing Multi-Agent & API Suite | `npx tsx --test server/review/multiAgentReview.test.ts` | **Passed** (9 / 9 tests) |
| Agent-First Architecture Suite | `npx tsx --test server/review/agentFirstArchitecture.test.ts` | **Passed** (5 / 5 tests) |

**Total Automated Tests**: **14 / 14 passed**, 0 failed, 0 skipped.
