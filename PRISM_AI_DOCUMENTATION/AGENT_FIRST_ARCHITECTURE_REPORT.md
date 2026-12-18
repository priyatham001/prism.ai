# PRISM AI — Agent-First Intelligence Architecture Report

## Overview

PRISM AI has been refactored into an **agent-first intelligence platform** centered on four distinct, accountable agents:

1. **Security Agent** — Vulnerability analysis, authentication/authorization boundary checks, input validation, SQL injection, XSS, secret exposure, and dependency security context.
2. **Performance Agent** — Algorithmic complexity, expensive loops, N+1 query patterns, memory/resource leaks, and runtime bottlenecks.
3. **Code Quality Agent** — Maintainability, readability, duplication, type safety, error handling, and language-specific rules.
4. **Coordinator** — Context routing, bounded cross-agent collaboration, deduplication, severity conflict resolution, evidence verification, and consolidated assessment synthesis.

AI providers (`Gemini`, `Groq`, `SambaNova`, `OpenRouter`, `Mistral`, `Cloudflare`, `NVIDIA`) and advisory feeds (`OSV.dev`) are treated strictly as internal server-side infrastructure and are never exposed in normal user interfaces, SSE scan events, Markdown exports, or public API payloads.

---

## Implemented Architecture & Key Modules

### 1. Repository Context & Agent Orchestration (`server/review/`)
- **`server/review/contextBuilder.ts`** (`buildProjectIntelligenceIndex`): Builds a static dependency and symbol index across scanned files (languages, domain roles `auth | api | db | config | ui | test | core`, relative import edges and reverse `importedBy` callers, symbol signatures, and linked test files).
- **`server/review/agentSchemas.ts`**: Prioritizes domain-relevant context per agent and attaches assigned tasks, inspected files, and analysis categories.
- **`server/review/specialistAgents.ts`**: Emits honest lifecycle progress events (`initializing` → `analyzing_code` → `investigating_context` → `completed` / `failed` / `skipped`), runs concurrently, records internal telemetry into `agentDiagnosticsStore.ts`, and tags public findings with `'PRISM Security Agent'`, `'PRISM Performance Agent'`, and `'PRISM Code Quality Agent'`.
- **`server/review/coordinator.ts`**: Executes bounded cross-agent verification (`runBoundedCrossAgentCollaboration`, max 1 round, 5500ms timeout, `AbortSignal`-aware), produces `CoordinatorAssessment`, sanitizes public `agentStatuses` / `coordinatorStatus` / `aiNotice` (`provider: 'prism'`, `model: 'prism-<role>-agent' | 'prism-coordinator'`), and retains raw internal provider/model telemetry strictly for Super Admin diagnostics.
- **`server/codeAnalysisEngine.ts`**: Emits `started` (`contextSummary`), `agent_stage` lifecycle events, and `complete` reports (`providerId: 'prism'`, `providerBadge: 'PRISM Multi-Agent Intelligence'`), and sanitizes repair patch metadata (`model: 'prism-repair-agent'`, `provider: 'prism'`).

### 2. Internal Telemetry & User-Safe Error Sanitization (`server/`)
- **`server/agentDiagnosticsStore.ts`**: Ring-buffered server telemetry store (`recordInternalAiRequest`, `recordInternalFallbackEvent`, `recordAgentExecutionDiagnostics`, `getAdminDiagnosticsSnapshot`, `sanitizeProviderErrorForUser`).
- **`server/aiProviderChain.ts`** & **`server/aiService.ts`**: Record per-call latency, token usage, rate-limit outcomes, and failover events internally while returning provider-clean messages to normal users.
- **`server/createAuthApp.ts`** & **`server/groqRoutes.ts`**:
  - `GET /api/ai/health` returns `{ provider: 'PRISM Intelligence', model: 'Multi-Agent Engine' }` with sanitized status messages.
  - `POST /api/ai/chat` and `POST /api/ai/chat/stream` enforce automatic internal routing and emit `PRISM Intelligence` metadata (`providerId: 'prism'`, `badgeText: 'PRISM Multi-Agent'`).
  - `GET /api/admin/diagnostics`, `GET /api/ai/providers`, `POST /api/ai/providers/orchestrate`, `GET /api/admin/providers`, and `GET /api/groq/settings` enforce `identity.isSuperAdmin === true` server-side and return HTTP `403` for guests and non-admin users.

### 3. Agent-First Frontend & Super-Admin Diagnostics (`src/modules/`)
- **`src/modules/studio/AgentIntelligenceBoard.tsx`** & **`src/modules/studio/AgentDetailModal.tsx`**: Live `"Your agents are working"` header with working **Cancel** (`AbortController`), interactive cards for the 4 agents showing truthful lifecycle states, and accessible modal inspection (assigned task, inspected files, categories, cross-agent collaborations, findings, completion summary).
- **`src/modules/studio/AnalysisProgressWidget.tsx`**, **`src/modules/studio/FindingsRepairPanel.tsx`**, **`src/modules/studio/CodeEditorPane.tsx`**, **`src/modules/studio/WorkspaceSubViews.tsx`**: Coordinator Consolidated Assessment card, sanitized patch attribution (`PRISM Repair Agent`), and provider-clean Markdown exports.
- **`src/modules/workspace/AiWorkspaceView.tsx`** & **`src/modules/settings/SettingsView.tsx`**: Removed provider/model selectors, provider execution drawers, and 7-provider settings cards from normal user views.
- **`src/modules/team/PromptArchiveView.tsx`** & **`src/modules/app/PrismAppShell.tsx`**: Gated provider filter dropdowns, raw provider/model badges, and `Technical Diagnostics` (`AdminDiagnosticsView.tsx`) strictly to `teamIdentity?.isSuperAdmin && !user.isGuest`.
- **`src/modules/team/AdminDiagnosticsView.tsx`**: Super-Admin-only Technical Diagnostics dashboard displaying external-processing notice, request/failure/rate-limit/fallback/token/latency telemetry, provider health & key management, fallback routing history, sanitized upstream errors, and multi-agent execution logs.

---

## Verification Results

- **TypeScript & Linting (`npm run lint` / `npx tsc --noEmit`)**: Passed with exit code `0`.
- **Production Build (`compile_applet`)**: Succeeded cleanly.
- **Automated Test Suite (`npx tsx --test tests/*.test.ts server/review/multiAgentReview.test.ts`)**: `54/54` tests passed across `13` suites (`0` failed, `0` skipped), including `tests/agentFirstArchitecture.test.ts` and `server/review/multiAgentReview.test.ts`.
- **Live Server Check (`http://localhost:3000`)**: Verified `GET /api/ai/health` returns `PRISM Intelligence` / `Multi-Agent Engine`, guest requests to `/api/admin/diagnostics`, `/api/ai/providers`, and `/api/groq/settings` return HTTP `403`, and `POST /api/code/analyze/stream` emits clean `started`, `agent_stage`, and `complete` SSE events with zero provider/model leakage.
