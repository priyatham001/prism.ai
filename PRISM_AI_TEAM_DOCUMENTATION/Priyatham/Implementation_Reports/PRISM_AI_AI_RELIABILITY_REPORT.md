# PRISM AI — Reliability Engineering & Integrated AI Studio Report

**Date:** December 16, 2026  
**Target Model:** `gemini-3.5-flash-lite` (via `@google/genai`, server-side only)  
**Local Runtime Verified:** `http://127.0.0.1:3000` (Node/Express + Vite SPA)  
**Production URL Inspected:** `https://prismai001.vercel.app`

---

## 1. Root Causes of Intermittent AI Chat Failures & Fixes Implemented

### Identified Root Causes
1. **Upstream `503 Service Unavailable` spikes with zero retries:** `gemini-3.5-flash-lite` exhibits occasional transient `503` overload bursts (~1–2s per rejection). Previously, `generatePrismReply` and `streamPrismReply` performed zero retries, causing immediate mid-session chat failures.
2. **Double-call race on SSE failure:** `src/services/workspaceService.ts` previously fell back to `POST /api/ai/chat` after `POST /api/ai/chat/stream` threw an error, triggering duplicate Gemini requests under load or returning misleading errors.
3. **Missing per-attempt & stream chunk-idle timeouts + keepalive:** Long-running deep reasoning requests risked silent hangs or serverless proxy drops without `: keepalive\n\n` SSE heartbeats or chunk-inactivity watchdogs.
4. **Premature Express abort detection (`req.on('close')`):** Node 22 / Express 4 fires `req` `close` once the request body finishes reading rather than only on client socket disconnect, risking spurious aborts.
5. **History role alternation & regenerate truncation:** Naive `history.slice(-14)` could start on an `assistant` turn or retain duplicated turns on **Regenerate**. Unscoped `streaming` / `failedTurn` state could bleed across threads when switching chats mid-stream.
6. **Silent plain-object error swallowing:** `extractUpstreamErrorInfo` checked `err instanceof Error` only, missing `.message` on plain error objects shaped `{ status, message }`.

### Implemented Hardening (`server/aiService.ts`, `server/createAuthApp.ts`, `server/workspaceStore.ts`, `src/db/workspaceRepository.ts`, `src/services/workspaceService.ts`, `src/modules/workspace/AiWorkspaceView.tsx`)
- **Controlled Pre-Output Retries:** `MAX_RETRIES = 4` with jittered exponential backoff + `Retry-After` honoring strictly bounded inside `MAX_TOTAL_REQUEST_BUDGET_MS = 52_000` (safe under Vercel's 60s ceiling). Non-retryable errors (`API_KEY_INVALID`, `PERMISSION_DENIED`, `CONTENT_BLOCKED`, `CONTEXT_TOO_LARGE`, `MODEL_UNAVAILABLE`) fail fast on attempt 0.
- **Per-Attempt, Chunk-Idle & Client Watchdogs:** Server enforces `FAST_ATTEMPT_TIMEOUT_MS = 22s`, `DEEP_ATTEMPT_TIMEOUT_MS = 32s`, `STREAM_CHUNK_IDLE_TIMEOUT_MS = 24s`, and emits `: keepalive\n\n` every `8s`. Client enforces `58s` chat timeout, `32s` stream first-event timeout, `25s` idle timeout, and `60s` total cap, preserving `partialText` on mid-stream drops.
- **Proper Client Disconnect Handling:** Switched from `req.on('close')` to `res.on('close')` guarded by `!res.writableEnded`.
- **Normalized Alternating History & Clean Regenerate:** Trims up to 24 recent turns within 64,000 chars, merges adjacent identical roles, ensures user-first turn ordering, and supports `replaceFromMessageId` in both local/KV store and Cloud SQL PostgreSQL.
- **Conversation-Scoped UI State & Live Health Check:** Added cached, single-flight `GET /api/ai/health` using lightweight `ai.models.get` metadata verification plus clickable live AI status indicator.
- **Secret-Free Structured Diagnostics:** `logAiDiagnostic` logs `{ requestId, timestamp, endpoint, model, durationMs, httpStatus, retryAttempts, errorCategory, responseReceived }`—never logging keys, tokens, prompts, or source files.

---

## 2. Unified Google AI Studio-Style Coding & Vulnerability Workspace

Everything is integrated into ONE cohesive workspace (`src/modules/app/PrismAppShell.tsx`) preserving all existing authentication flows (Email/Password, Google/OAuth, Firebase Auth, Guest Skip Sign In), Cloud SQL / persistent store, Voice Mode, Projects, Saved Items, History, Settings, and Dark/Light themes:

1. **Left Sidebar:** Brand & logo, **New workspace**, **GitHub import**, **Upload project**, live searchable **Project explorer** with issue counts per file, chronological **Previous conversations** opening directly inside the right-side AI panel, persisted **Review history** (`/api/code/reviews`), **Settings**, and **Admin controls** drawer.
2. **Central Workspace (`src/modules/studio/CodeEditorPane.tsx`, `codeSyntax.tsx`, `ImportModals.tsx`):**
   - **`+` Add Code Menu (6 real actions):** *Import from GitHub*, *Upload project ZIP* (`fflate.unzipSync` client-side with zip-slip `..` rejection and `node_modules/`/`.git/`/`dist/` exclusion), *Upload individual files*, *Paste code*, *Import pull request or code diff* (GitHub PR URL/number or unified diff parser), and *Open existing project*.
   - **Code Editor:** File tabs, zero-dependency syntax highlighting, line numbers, inline severity highlights, Read/Edit mode toggle, and exact `file:line` jump when clicking any finding.
   - **Embedded Multi-Agent Analysis Engine (`server/codeAnalysisEngine.ts`):** Runs Security SAST (Semgrep-style rules), Secret & High-Entropy Scanner (Gitleaks rules with secret masking in snippets), Performance Analyzer, Code Quality Analyzer, and real **OSV.dev** dependency vulnerability checks (`https://api.osv.dev/v1/querybatch`) concurrently via `Promise.all`, prioritizing `changed` files and utilizing a bounded SHA-256 content-hash cache (`fileAnalysisCache`).
   - **Human-Confirmed Before/After Fixes:** Clicking **Suggest Fix** generates a targeted Gemini remediation diff (`/api/code/fix`) that requires explicit **Confirm & Apply Fix** user approval before updating file content and re-scanning. Never auto-approves or merges remote PRs.
3. **Right-Side Embedded AI Panel (`src/modules/workspace/AiWorkspaceView.tsx`, `server/aiProviders.ts`):**
   - Shares the open workspace file, repository summary, and selected finding context automatically with chat turns and **Explain** clicks.
   - Supports **Gemini** (default SSE stream), **All Providers**, **Groq**, **OpenRouter**, and **Cloudflare Workers AI** via `/api/ai/providers` and `/api/ai/providers/orchestrate`, reporting honest readiness (`Connected`, `Ready`, `Not configured`) without mock responses.

---

## 3. Verified Test Results (`http://127.0.0.1:3000`)

| # | Scenario / Capability | Outcome | Measured Result |
|---|----------------------|---------|-----------------|
| 1 | `GET /api/ai/health?refresh=1` | PASS | `state: "connected"`, `gemini-3.5-flash-lite`, `297ms` |
| 2 | Greeting (`Hello PRISM AI, who are you?`) | PASS | HTTP 200, grounded reply in `779ms` |
| 3 | Code generation (TS Binary Search + complexity) | PASS | HTTP 200, valid TS + `O(\log n)`, `2303ms` |
| 4 | Multi-digit math (`987654 * 876543`, Deep mode) | PASS | HTTP 200, exact integer `865,721,200,122`, `21174ms` |
| 5 | SQLi code security audit | PASS | HTTP 200, identified SQL injection & parameterization, `7321ms` |
| 6 | Stack vs Queue comparison | PASS | HTTP 200, LIFO vs FIFO concise breakdown, `3581ms` |
| 7 | Python regex email validator | PASS | HTTP 200, clean Python `re` implementation, `8599ms` |
| 8 | Multi-turn context retention (`AURORA-774`) | PASS | HTTP 200, recalled token accurately across turns |
| 9 | Sequential turn stability & thread persistence | PASS | HTTP 200, 6 messages persisted and reloaded via `GET /api/conversations/:id` |
| 10 | Long history >24 turns + alternating normalization | PASS | HTTP 200, truncated/normalized cleanly (`ACKNOWLEDGED`), `6010ms` |
| 11 | SSE streaming (`POST /api/ai/chat/stream`) | PASS | HTTP 200 `text/event-stream`, streamed `delta` + `done` events |
| 12 | Auth, Prompt (>16KB) & Context (>130KB) guardrails | PASS | `401` unauth, `400 PROMPT_TOO_LONG`, `413 CONTEXT_TOO_LARGE` |
| 13 | Error classification (`API_KEY_INVALID`, `429`, `503`, `504`) | PASS | Verified exact codes & `retryable` flags via `mapProviderError` |
| 14 | GitHub Import & Unified Diff Parser | PASS | Imported `sindresorhus/is-plain-obj` (9 files); parsed `src/login.ts` diff |
| 15 | Parallel Scan + Secret Masking + OSV CVE + SHA Cache + AI Fix | PASS | Flagged SQLi, masked AWS key, Performance, Quality, `GHSA-29mw-wpgm-hmr9` (`lodash@4.17.15`), `cacheHits=2` on re-scan, generated line `4-4` fix diff, persisted scan history |
| 16 | Zip-slip (`../../evil.sh`) rejection & `node_modules/` filter | PASS | Verified `fflate` extraction rejects traversal paths & ignores dependencies |
| 17 | Multi-provider status & orchestration (`/api/ai/providers*`) | PASS | Gemini `connected`; Groq/OpenRouter/Cloudflare reported `not_configured` honestly |
| 18 | Build & TypeScript Verification (`npm run build` + `tsc --noEmit`) | PASS | `dist/` (`2.69s`) + `api/index.js` (`265.5kb`) + zero TS errors |

---

## 4. Production Deployment Status (`https://prismai001.vercel.app`)

Inspecting `https://prismai001.vercel.app/api/health` returned:
```json
{"ok":true,"service":"prism-ai-auth","runtime":"vercel-serverless","origin":"https://prismai001.vercel.app","storage":{"mode":"ephemeral-serverless","persistent":false},"authSecretConfigured":true,"emailDeliveryConfigured":false}
```
Notice the absence of the `"ai"` block and `/api/ai/health` / `/api/code/*` routes on the remote Vercel deployment—confirming `https://prismai001.vercel.app` is still running the pre-upgrade serverless bundle until these updated files (`dist/` and `api/index.js`) are pushed and deployed to Vercel.

### Required Production Deployment & Optional Multi-Provider Env Vars
1. Push updated repository files (including compiled `api/index.js` or trigger Vercel build `npm run build`).
2. Verify `GEMINI_API_KEY` is active in Vercel Environment Variables.
3. Optional providers (leave unset if unused; UI displays honest `Not configured` state):
   - `GROQ_API_KEY`
   - `OPENROUTER_API_KEY`
   - `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
   - `GITHUB_IMPORT_TOKEN` (optional, raises GitHub import rate limits / supports private repos).
