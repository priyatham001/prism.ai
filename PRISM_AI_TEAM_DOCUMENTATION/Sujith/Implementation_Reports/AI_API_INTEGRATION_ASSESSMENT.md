# PRISM AI — AI API Integration Assessment

> **Author:** Sujith (P1)  
> **Assessment Date:** December 17, 2026  
> **Scope:** Read-only assessment of existing AI API integrations, multi-agent code review pipeline readiness, security posture, and integration roadmap for Vikas (P3).  
> **Status:** Assessment Complete — **No source code modified; no new AI pipeline integrations implemented or tested yet.**

---

## 1. Executive Summary

PRISM AI already has a **secure, server-side-only AI execution layer** with solid reliability engineering for conversational chat (Google Gemini via `@google/genai`, Groq via `groq-sdk`, plus OpenRouter and Cloudflare Workers AI via `fetch`) and a **deterministic static code-analysis engine** (`server/codeAnalysisEngine.ts`) backed by `OSV.dev` dependency scanning.

However, **the multi-agent code review pipeline is not yet AI-powered**:
- The **Security**, **Performance**, and **Quality** agents in `server/codeAnalysisEngine.ts` currently execute **only regex, entropy, and line-lookahead heuristics** (`scanSingleFileAgents`). None of the three agents invoke Gemini, Groq, or OpenAI.
- The only LLM calls in the code review flow are an optional post-scan 2-sentence summary (`aiSummary` + `aiPriorities` from top 18 finding titles via `gemini-3.5-flash-lite`) and single-finding fix generation (`POST /api/code/fix` via `gemini-3.5-flash-lite`).
- There is **no multi-agent AI Coordinator** consolidating independent AI agent findings, pruning false positives, or reasoning across files.
- **OpenAI API** is not integrated, **Groq** is not connected to code review or fix generation, and **Gemini token usage (`usageMetadata`)** is neither captured nor persisted.

---

## 2. Existing Architecture

### 2.1 High-Level Request & Execution Flow

All AI provider calls execute strictly on the Node.js / Express backend (`server/createAuthApp.ts`, served locally via `server.ts` and on Vercel via `server/vercelEntry.ts` → `api/index.js` with `maxDuration: 60` in `vercel.json`):

```text
Frontend (src/modules/studio/CodeEditorPane.tsx, src/modules/workspace/AiWorkspaceView.tsx)
  │  (Cookie `prism_session` + Bearer token + Same-Origin CSRF)
  ▼
Frontend API Client (src/services/workspaceService.ts)
  │  Calls ONLY internal `/api/*` endpoints (no external AI SDKs in `src/`)
  ▼
Express App (server/createAuthApp.ts + server/groqRoutes.ts)
  ├── /api/ai/health               → server/aiService.ts (checkAiHealth)
  ├── /api/ai/chat & /chat/stream  → server/aiService.ts (generatePrismReply / streamPrismReply)
  ├── /api/ai/providers            → server/aiProviders.ts (getAllAiProviderStatuses)
  ├── /api/ai/providers/orchestrate→ server/aiProviders.ts (orchestrateAiProviders)
  ├── /api/groq/settings|test|chat → server/groqService.ts + server/config/groq.ts
  └── /api/code/analyze & /fix     → server/codeAnalysisEngine.ts
```

### 2.2 Auth, CSRF & Persistence Boundaries

- **Authentication (`requireAuth` in `server/createAuthApp.ts`):** Every `/api/ai/*`, `/api/groq/*`, and `/api/code/*` route requires an authenticated session (`prism_session` HMAC cookie or Bearer token / verified Firebase ID token).
- **CSRF (`requireSameOrigin`):** All state-changing `POST` and `PATCH` AI endpoints validate request `Origin` against allowed origins.
- **Prompt Archiving (`server/teamService.ts` + `server/teamUtils.ts`):** Authenticated team member prompts submitted via `/api/ai/chat`, `/api/ai/chat/stream`, `/api/groq/chat`, and `/api/ai/providers/orchestrate` are redacted via `redactSecretsInText()` and archived in `team_prompt_archives`. (Note: `/api/code/analyze` and `/api/code/fix` do **not** archive to `team_prompt_archives`.)
- **Persistence:** Cloud SQL PostgreSQL (`src/db/schema.ts`) stores `conversations`, `messages` (including `model`, `durationMs`, `tokensUsed`, `thoughts`, `processStepsJson`), `groq_settings`, and `team_prompt_archives`. Code review scan history (`saveUserCodeReview`) currently persists only to `server/workspaceStore.ts` (disk/KV), not Cloud SQL.

---

## 3. Existing API Integrations

| Provider / Service | Files | SDK / Transport | Capabilities Implemented | Backend-Only? |
|---|---|---|---|---|
| **Google Gemini API** | `server/aiService.ts`, `server/codeAnalysisEngine.ts`, `server/teamService.ts` | `@google/genai` (`^2.4.0`) | Chat completion, SSE streaming (`step`/`thought`/`delta`), `ThinkingLevel.MEDIUM` deep mode, `ai.models.get` health check, code review post-scan summary, single-finding fix diff, task report drafting | Yes |
| **Groq API** | `server/config/groq.ts`, `server/groqService.ts`, `server/groqRoutes.ts`, `server/aiProviders.ts` | `groq-sdk` (`^1.6.0`) | Chat completion (`askGroq`), SSE streaming (`streamGroq`), 4-model fallback chain, Super Admin encrypted settings (`GET/PATCH /api/groq/settings`, `POST /api/groq/test`), token counting, member rate limit (`30 req/min`) | Yes |
| **OpenRouter API** | `server/aiProviders.ts` | Native `fetch` (`https://openrouter.ai/api/v1/chat/completions`) | Non-streaming chat completion inside `/api/ai/providers/orchestrate` (`openrouter` or `all` mode) | Yes |
| **Cloudflare Workers AI** | `server/aiProviders.ts` | Native `fetch` (`https://api.cloudflare.com/client/v4/accounts/.../ai/run/...`) | Non-streaming chat completion inside `/api/ai/providers/orchestrate` (`cloudflare` or `all` mode) | Yes |
| **OpenAI API** | *Not present* | *None* | Not integrated | N/A |
| **OSV.dev API** | `server/codeAnalysisEngine.ts` | Native `fetch` (`https://api.osv.dev/v1/querybatch`) | Real dependency CVE/advisory scanning for `package.json` (npm) and `requirements.txt` (PyPI), bounded to 60 packages and 5.5s timeout | Yes |
| **GitHub REST API** | `server/codeAnalysisEngine.ts` | Native `fetch` (`api.github.com` + `raw.githubusercontent.com`) | Public or token-authorized repo & PR file import (up to 60 files / 1.5 MB) | Yes |

### 3.1 Are Security, Performance, and Quality Agents Connected to AI APIs?

**No.** Inspection of `server/codeAnalysisEngine.ts` (`scanSingleFileAgents`, lines 600–853, and `analyzeCodeProject`, lines 1066–1246) confirms:

1. **Security Agent (`agent: 'security'`):** Runs 11 regex SAST rules (`SEC-SQLI-001` through `SEC-PROTO-011`) and 8 regex/Shannon-entropy secret patterns (`SEC-GITLEAKS-001` through `SEC-GITLEAKS-008`). **Zero LLM API calls.**
2. **Performance Agent (`agent: 'performance'`):** Runs 5 regex rules (`PERF-SYNC-IO-001` through `PERF-REDOS-005`) plus a 14-line brace-depth lookahead for `await` inside `for`/`while` loops (`PERF-AWAIT-LOOP-002`). **Zero LLM API calls.**
3. **Quality Agent (`agent: 'quality'`):** Runs 3 regex rules (`QUAL-CATCH-001`..`003`), a `TODO/FIXME/HACK` marker check (`QUAL-DEBT-004`), a 4-line exact-string duplicate window (`QUAL-DUP-005`), and a `>550` line file size warning (`QUAL-SIZE-006`). **Zero LLM API calls.**
4. **Dependencies Agent (`agent: 'dependencies'`):** Calls `https://api.osv.dev/v1/querybatch` (deterministic CVE lookup, no AI).

### 3.2 Does a Coordinator Consolidate Findings?

- **Deterministic Aggregation Only (`analyzeCodeProject` in `server/codeAnalysisEngine.ts`):** Runs the 3 static file scanners + OSV.dev concurrently via `Promise.all`, deduplicates by `${filePath}:${startLine}:${ruleId}`, sorts by severity (`critical > high > medium > low`) and `changed` status, caps at 200 findings, and optionally passes up to **18 finding titles** (without source code) to `gemini-3.5-flash-lite` for a 2-sentence `aiSummary` and `aiPriorities` array.
- **No AI Multi-Agent Coordinator:** There is no LLM coordinator that reviews actual code alongside specialist agent outputs to eliminate false positives, merge multi-line/cross-file root causes, or assign calibrated risk rankings.
- **Separate Chat Multi-Provider Orchestrator (`server/aiProviders.ts`):** `orchestrateAiProviders()` in `mode: 'all'` runs Gemini, Groq, OpenRouter, and Cloudflare in parallel for a single chat prompt and uses Gemini to synthesize `consolidatedText`. It is **not** connected to the Security/Performance/Quality code review pipeline.

---

## 4. Configured Model Names

| Provider | Role / Tier | Configured Model ID | Source Location |
|---|---|---|---|
| **Google Gemini** | Only configured model (chat, deep thinking, code summary, code fix, synthesis, reports) | `gemini-3.5-flash-lite` | `server/aiService.ts:104`, `src/db/schema.ts:168`, `src/modules/workspace/AiWorkspaceView.tsx:233` |
| **Groq** | Primary default | `llama-3.3-70b-versatile` | `server/config/groq.ts:18,43`, `server/aiProviders.ts:42` |
| **Groq** | Fallback 1 | `llama-3.1-8b-instant` | `server/config/groq.ts:24` |
| **Groq** | Fallback 2 | `mixtral-8x7b-32768` | `server/config/groq.ts:30` *(verify active status on Groq Cloud; legacy Mixtral IDs have been deprecated)* |
| **Groq** | Fallback 3 | `gemma2-9b-it` | `server/config/groq.ts:36` *(verify active status on Groq Cloud)* |
| **OpenRouter** | Single model | `meta-llama/llama-3.3-70b-instruct:free` | `server/aiProviders.ts:43` |
| **Cloudflare Workers AI** | Single model | `@cf/meta/llama-3.1-8b-instruct` | `server/aiProviders.ts:44` |
| **OpenAI** | — | *None configured* | — |

---

## 5. Failure Handling, Rate Limits & Token Usage Audit

| Subsystem | Timeout & Retry Policy | Rate Limiting | Token Tracking & Context Guardrails |
|---|---|---|---|
| **Gemini (`server/aiService.ts`)** | `MAX_RETRIES = 4` (5 attempts) bounded by `MAX_TOTAL_REQUEST_BUDGET_MS = 52_000`; `FAST_ATTEMPT_TIMEOUT_MS = 22_000`; `DEEP_ATTEMPT_TIMEOUT_MS = 32_000`; `STREAM_CHUNK_IDLE_TIMEOUT_MS = 24_000`; 8s SSE keepalive; exponential backoff + jitter + `Retry-After` / Google `retryDelay` parsing. Stream retries only before first emitted output (`!emittedAnyOutput`). | Per-user in-memory `checkRateLimit` in `server/createAuthApp.ts`: `30 req / 5 min` (`/api/ai/chat`), `45 req / 5 min` (`/api/ai/chat/stream`), `25 req / 5 min` (`/api/ai/providers/orchestrate`), `30 req / 5 min` (`/api/code/analyze` & `/api/code/fix`). | Char-based caps only (`16_000` prompt, `24` turns / `64_000` history chars, `165_000` total payload chars). **`response.usageMetadata` is ignored** — zero Gemini token counts are recorded or returned. |
| **Groq (`server/groqService.ts`)** | `GROQ_TIMEOUT_MS = 32_000`; SDK `maxRetries: 0`; sequential 4-model fallback on `429`/timeout/5xx (fails fast on `401`/`403`; fails cleanly if stream already emitted partial tokens). | Per-member in-memory `checkRateLimit`: `30 req / min` (`GROQ_RATE_LIMIT_PER_MIN = 30`). | `maxTokens` bounded `64..8192` (default `2048`). Extracts `usage.total_tokens` / `x_groq.usage.total_tokens` (with `chars/4` fallback) and persists `tokensUsed` to DB and prompt archive. |
| **OpenRouter & Cloudflare (`server/aiProviders.ts`)** | `PROVIDER_TIMEOUT_MS = 22_000` via `AbortController`. **Zero retries**, no fallback models. | Covered only by `/api/ai/providers/orchestrate` (`25 req / 5 min`). | Slices history (`10` turns × `6000` chars OpenRouter; `8` × `4000` chars Cloudflare); `max_tokens: 1400`. **Does not extract or persist `usage` tokens.** |
| **Code Review Engine (`server/codeAnalysisEngine.ts`)** | OSV.dev capped at `5_500ms` (graceful `unavailable`); `aiSummary` wrapped in `try/catch` (graceful omit); `generateCodeFixSuggestion` depends strictly on Gemini and throws `422`/`502`/`503` on missing key or malformed JSON. | `30 req / 5 min` per user on `/api/code/analyze` and `/api/code/fix`. | Bounds: `MAX_ANALYZE_FILES = 75`, `MAX_FILE_CHARS = 90_000`, `MAX_TOTAL_CHARS = 1_800_000`. Fix endpoint sends `±12` lines around finding. **No token usage tracking.** |

---

## 6. Missing Integrations & Technical Gaps

1. **No LLM-Backed Security, Performance, or Quality Agents:** Regex rules cannot detect semantic vulnerabilities (IDOR, broken authorization, SSRF across helper calls, race conditions, unsafe state transitions), architectural N+1 queries, or subtle code-quality issues.
2. **No Multi-Agent Coordinator:** Static findings and future AI agent findings are not synthesized, cross-verified, deduplicated by root cause, or filtered for false positives by a coordinator model.
3. **Single-Provider Lock-In in Code Studio:** `analyzeCodeProject()` and `generateCodeFixSuggestion()` call `generatePrismReply()` (Gemini) directly. If `GEMINI_API_KEY` is missing or quota-exhausted, code fixes fail and AI summaries are skipped even when Groq (or OpenRouter) is configured.
4. **No OpenAI Integration:** `openai` SDK / `OPENAI_API_KEY` is absent, leaving no optional high-reasoning tier for deep security/architecture audits or coordinator arbitration.
5. **Unstructured JSON Parsing Instead of Schema Enforcement:** `codeAnalysisEngine.ts` uses regex extraction (`aiRes.text.match(/\{[\s\S]*\}/)`) + `JSON.parse()` instead of `@google/genai` structured outputs (`responseMimeType: 'application/json'` + `responseSchema`), causing avoidable `INVALID_AI_RESPONSE` failures.
6. **Missing Token & Cost Telemetry on Gemini / Orchestrator:** `aiService.ts` discards `response.usageMetadata`, and `aiProviders.ts` does not sum token usage across providers—blocking cost-per-review monitoring and per-user token quotas.
7. **In-Memory Rate Limiter Not Distributed:** `checkRateLimit` in `server/authStore.ts` uses a process-local `Map`, which resets on Vercel cold starts and does not coordinate across concurrent serverless instances.
8. **Unused `aiPriorities` Field in Frontend & Non-SQL Review History:** `codeAnalysisEngine.ts` generates `aiPriorities` (consuming output tokens), but `CodeEditorPane.tsx` only renders `report.aiSummary`. Also, `saveUserCodeReview` does not persist into Cloud SQL (`src/db/schema.ts` lacks a `code_reviews` table).
9. **Potential Stale Groq Fallback Models:** `mixtral-8x7b-32768` and `gemma2-9b-it` in `server/config/groq.ts` should be verified against Groq's active production model catalog so fallback attempts do not waste latency on `404`/decommissioned model errors.

---

## 7. Security Assessment & Secret Scan Findings

### 7.1 Frontend & Git History Key Exposure Check

| Check | Scope Inspected | Result |
|---|---|---|
| **Frontend `src/` scan** | All files under `src/` (`services/`, `modules/`, `components/`, `auth/`, `firebase/`) | **Clean.** Zero `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `CLOUDFLARE_API_TOKEN`, or `OPENAI_API_KEY` values or AI provider SDKs exist in `src/`. Only `VITE_API_BASE_URL` is read via `import.meta.env`. `SettingsView.tsx` only displays masked server hints (`maskedKey`). |
| **Git history & `.env` scan** | `git log --all` across all commits, `.gitignore`, `.env.example`, `api/index.js` | **Clean for AI secrets.** `.env*` (except `.env.example`) is gitignored; zero commits touched `.env`; zero Gemini, Groq, OpenRouter, or OpenAI secret literals exist in Git history. Only regex detection patterns (`teamUtils.ts`, `codeAnalysisEngine.ts`) and placeholder strings exist. |
| **Firebase Web Config (`firebase-applet-config.json`)** | Committed client config (`projectId: modular-hangout-3t3g1`) | Contains public Firebase Web SDK `apiKey` (`[Firebase Web API key - configured in client settings]`), which is expected for Firebase Auth/Firestore client SDKs. **Action:** Ensure in Google Cloud Console that this Web key is strictly restricted to Firebase/Identity Toolkit/Firestore APIs and authorized HTTP referrers—**never** allow `generativelanguage.googleapis.com` on this key. |

### 7.2 Security & Privacy Risks Identified in Backend

1. **CRITICAL — Groq Key Encryption Fallback (`server/groqService.ts:126-147`):**
   - `getCipherSecretKey()` derives the AES-256-GCM key from `AUTH_SECRET || GROQ_SETTINGS_SECRET`, falling back to a local `.data/prism-groq-cipher.key` file, and finally to a **hardcoded static string** `'prism-groq-ephemeral-fallback'` if disk writes fail.
   - **Risk:** On Vercel (`/tmp` is ephemeral per cold start) or read-only filesystems, omitting `AUTH_SECRET` and `GROQ_SETTINGS_SECRET` either encrypts `groq_settings.encryptedApiKey` with a public hardcoded fallback key or loses the `/tmp` seed file on restart—making DB-stored keys decryptable by anyone knowing the source or permanently undecryptable.
   - **Mitigation:** Require `AUTH_SECRET` or `GROQ_SETTINGS_SECRET` in production before permitting admin key persistence.
2. **Outbound Code/Secret Leakage to External AI Providers:**
   - Currently `analyzeCodeProject` only sends finding titles (not raw source code) to Gemini, which is safe—but once AI Security/Performance/Quality agents send **source code** to Gemini/Groq/OpenAI, raw hardcoded secrets in scanned files could be transmitted to third-party LLM APIs.
   - **Mitigation:** Run `redactSecretsInText()` (`server/teamUtils.ts`) or `maskSecretLine()` on all code snippets/files **before** transmitting them to any external AI provider.
3. **Custom User-Supplied GitHub Tokens & Ephemeral Rate Limits:**
   - Ensure `token` in `/api/code/github/import` is never logged or cached, and move AI rate limiting to Vercel KV / Upstash Redis when `KV_REST_API_URL` is configured.
4. **Prompt Injection from Untrusted Repositories:**
   - Comments or strings inside imported third-party GitHub repos/PRs could contain prompt-injection payloads targeting the AI review agents.
   - **Mitigation:** Wrap analyzed code in clear data delimiters, use `systemInstruction` boundaries, and enforce strict JSON schema outputs so untrusted code cannot hijack review verdicts or suggest malicious code fixes.

---

## 8. Recommended Cost-Effective Models for Code Review

Selection prioritizes high signal-to-noise ratio per dollar, structured JSON reliability, and low latency under Vercel's 60s execution limit:

| Pipeline Stage | Primary Provider & Model | Fallback / Alternative | Paid Pricing / Tier Notes | Why This Fits |
|---|---|---|---|---|
| **Static Pre-Filter + Secret Redaction** | Local SAST/Perf/Quality + `OSV.dev` (No LLM) | — | `$0` | Instant (`<200ms`), deterministic, SHA-256 cached; eliminates obvious noise before LLM spend. |
| **Quality & Performance Agents** | **Groq:** `llama-3.3-70b-versatile` (or **Gemini:** `gemini-3.5-flash-lite`) | **Groq:** `llama-3.1-8b-instant` | Gemini 3.5 Flash-Lite: Free tier available; Paid `$0.30` in / `$2.50` out per 1M tokens (`$0.15`/`$1.25` Batch/Flex). Groq offers free rate-limited tier & low-cost fast inference. | High throughput and very low cost for code style, maintainability, complexity, and async/I/O anti-pattern detection. |
| **Security Agent & Fix Diff Generator** | **Gemini:** `gemini-3.8-flash` (or `gemini-4-hydrogen` for complex PRs) | **Gemini:** `gemini-3.5-flash-lite` or **Groq:** `llama-3.3-70b-versatile` | `gemini-3.8-flash`: Free tier available; Paid `$0.75` in / `$3.75` out per 1M tokens (through Dec 31, 2026; `$1.50`/`$7.50` from Jan 1, 2027). `gemini-4-hydrogen`: `$1.50` in / `$7.50` out, 1M context. | Much stronger multi-step reasoning and lower false-positive rate for auth, injection, SSRF, and minimal patch generation than Flash-Lite alone. |
| **Coordinator / Triage Consolidation** | **Gemini:** `gemini-3.8-flash` (with `responseSchema`) | **Gemini:** `gemini-3.5-flash-lite` | Same as above | Deduplicates cross-agent overlap, filters static false positives, and emits ranked remediation priorities. |
| **Optional Deep Escalation (User-Triggered)** | **OpenAI:** `gpt-4.1-mini` / `o4-mini` *or* **Gemini:** `gemini-4-argon` / `gemini-4-carbon` | — | `gemini-4-carbon`: `$4.00` in / `$20.00` out per 1M tokens (Paid only) | Reserve strictly for manual "Deep Audit" on high-risk security PRs—never run on every auto-scan. |

*(Verify Groq fallback models `mixtral-8x7b-32768` and `gemma2-9b-it` against Groq's live `/openai/v1/models` endpoint and replace any retired models before enabling Groq in the review pipeline.)*

---

## 9. Recommended Multi-Agent Architecture

Design goal: **Extend `server/codeAnalysisEngine.ts` and `server/aiProviders.ts` cleanly without rebuilding the app or breaking `src/types/contracts.ts`, Avinash's UI, or Priyatham's Admin/Settings.**

```text
1. Ingestion & Guardrails (Existing)
   GitHub / ZIP / Diff / Paste ──► File Filter (≤75 files, changed prioritized)
                                ──► redactSecretsInText() on outbound snippets

2. Stage A — Deterministic Baseline (Concurrent, ~50–500ms)
   ├── Static SAST + Secret Scanner (server/codeAnalysisEngine.ts)
   ├── Static Perf + Quality Rules   (server/codeAnalysisEngine.ts)
   └── OSV.dev Dependency Scan       (https://api.osv.dev/v1/querybatch)

3. Stage B — Parallel Specialist AI Agents (Concurrent via Promise.allSettled, 15s budget)
   │  (Runs on changed/high-risk files + top static candidates; skipped/cached via SHA-256)
   ├── Security AI Agent    → Gemini (`gemini-3.8-flash` or configurable) / OpenAI optional
   ├── Performance AI Agent → Groq (`llama-3.3-70b-versatile`) or Gemini Flash-Lite fallback
   └── Quality AI Agent     → Groq (`llama-3.3-70b-versatile`) or Gemini Flash-Lite fallback

4. Stage C — Coordinator Agent (Single Structured Call, 12s budget)
   └── Merges Stage A + Stage B findings:
       • Deduplicates overlapping root causes across agents
       • Downgrades/prunes deterministic false positives using surrounding code context
       • Produces `aiSummary`, `aiPriorities`, calibrated `confidence`, and token/cost telemetry

5. Graceful Degradation Guarantee
   └── If AI providers are unconfigured, rate-limited, or time out:
       • Stage A static + OSV findings still return HTTP 200 intact
       • `aiSummary` / AI-sourced findings reflect partial/unavailable status honestly
```

### Why This Fits PRISM AI
- **Compatible with existing `CodeReviewReport` contract:** Security, Performance, and Quality findings already share `agent: 'security' | 'performance' | 'quality' | 'dependencies'` and `tool: string`, so AI findings can identify themselves cleanly (e.g., `tool: 'PRISM AI Security Agent (gemini-3.8-flash)'`) without breaking `CodeEditorPane.tsx`.
- **Vercel 60s Serverless Safety:** Stage A (`<1s`) + Stage B in parallel (`~15s` cap) + Stage C (`~12s` cap) completes in `~28s` worst-case, safely below `vercel.json`'s `maxDuration: 60` and `workspaceService.ts` timeouts.

---

## 10. Environment Variable Requirements

### 10.1 Currently Used (Verified in Codebase)

| Variable | Status in `.env.example` | Where Used | Notes |
|---|---|---|---|
| `GEMINI_API_KEY` | Present (placeholder) | `server/aiService.ts` | Required for Gemini chat, code summary, and `/api/code/fix`. |
| `GROQ_API_KEY` | Present (empty) | `server/groqService.ts` | Optional env fallback if no Super Admin key is stored in Settings. |
| `OPENROUTER_API_KEY` | Present (empty) | `server/aiProviders.ts` | Optional for OpenRouter mode. |
| `CLOUDFLARE_API_TOKEN` | Present (empty) | `server/aiProviders.ts` | Optional for Cloudflare Workers AI. |
| `CLOUDFLARE_ACCOUNT_ID` | Present (empty) | `server/aiProviders.ts` | Optional for Cloudflare Workers AI. |
| `GITHUB_IMPORT_TOKEN` | Present (empty) | `server/codeAnalysisEngine.ts` | Optional GitHub PAT for private repos / higher API limits. |
| `AUTH_SECRET` | Present (empty) | `server/authStore.ts`, `server/groqService.ts` | **Must be set (32+ bytes)** in production; also encrypts stored Groq keys. |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_*`) | Present (empty) | `server/authStore.ts`, `server/groqService.ts`, `server/workspaceStore.ts` | Recommended on Vercel for durable storage & future distributed rate limiting. |
| `GROQ_SETTINGS_SECRET` | **Missing from `.env.example`** | `server/groqService.ts:127` | Used if `AUTH_SECRET` is absent; document in `.env.example`. |
| `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` | **Missing from `.env.example`** | `src/db/index.ts`, `src/db/drizzle.config.ts` | Required when Cloud SQL PostgreSQL is active; document in `.env.example`. |

### 10.2 Recommended Additions for Multi-Agent Pipeline

| Variable | Purpose | Required? |
|---|---|---|
| `PRISM_GEMINI_CHAT_MODEL` | Override chat/triage Gemini model (default `gemini-3.5-flash-lite`) | Optional |
| `PRISM_GEMINI_REVIEW_MODEL` | Model for Security/Coordinator/Fix (`gemini-3.8-flash` or `gemini-4-hydrogen`) | Optional |
| `OPENAI_API_KEY` | Enable optional OpenAI reasoning provider (`gpt-4.1-mini` / `o4-mini`) | Optional |
| `PRISM_OPENAI_MODEL` | Override OpenAI reasoning model ID | Optional |
| `PRISM_AI_REVIEW_ENABLED` | Feature flag (`true`/`false`) to enable LLM agents during `/api/code/analyze` | Optional |
| `PRISM_AI_REVIEW_TIMEOUT_MS` | Hard budget for Stage B + Stage C inside `analyzeCodeProject` (e.g. `28000`) | Optional |

---

## 11. Integration Requirements for Vikas (P3 — AI Engine)

To connect Security, Performance, Quality, and Coordinator AI agents cleanly without altering Avinash's UI components or Priyatham's auth/admin flows:

1. **Add Provider Routing & Token Telemetry to `server/aiService.ts`:**
   - Capture `response.usageMetadata` (`promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `totalTokenCount`) in `generatePrismReply()` and `streamPrismReply()`, and return `tokensUsed` (matching `AskGroqResult`).
   - Accept an optional `model` override parameter and optional `responseSchema` / `responseMimeType: 'application/json'` in `generatePrismReply()` so code review agents receive guaranteed valid JSON without regex scraping.
2. **Create Dedicated Code-Review Agent Modules (without breaking `server/aiService.ts` or `server/groqService.ts`):**
   - Implement three focused prompt/schema modules:
     - **Security Agent:** Auth/session checks, injection, SSRF, crypto, secret/PII exposure, unsafe deserialization.
     - **Performance Agent:** N+1 DB/API loops, blocking sync I/O, unbounded memory/payloads, missing pagination/caching, ReDoS.
     - **Quality Agent:** Error swallowing, race conditions, type-safety escapes, dead/duplicated logic, missing edge-case validation.
   - **Pre-redaction:** Always pass file contents through `redactSecretsInText()` (`server/teamUtils.ts`) before building LLM prompts.
3. **Implement Coordinator Consolidation in `server/codeAnalysisEngine.ts`:**
   - Run Stage A (static + OSV) first; pass prioritized changed files (bounded by character/token budget, e.g., top `N` changed files or diff hunks) to the 3 AI agents via `Promise.allSettled` with a shared `AbortController` timeout (`~15s`).
   - Route Quality & Performance agents to **Groq** (`askGroq`, when configured/enabled) with fallback to **Gemini** (`gemini-3.5-flash-lite`), and Security + Coordinator to **Gemini** (`gemini-3.8-flash` / `PRISM_GEMINI_REVIEW_MODEL`) with optional **OpenAI** escalation.
   - Run a Coordinator pass to merge Stage A + Stage B findings, calibrate severities, filter false positives, and populate `aiSummary` and `aiPriorities`.
4. **Add Provider Fallback to `generateCodeFixSuggestion()` (`/api/code/fix`):**
   - If Gemini is unconfigured or fails with a non-retryable quota error, fall back to `askGroq()` (when Groq is enabled & configured) before returning `503`/`422`.
5. **Add Optional OpenAI Adapter in `server/aiProviders.ts`:**
   - Add `'openai'` to `ExternalAiProviderId` (coordinate contract update in `src/types/contracts.ts` with **Priyatham (P4)**) using `OPENAI_API_KEY` server-side only, with identical timeout/error sanitization and no retries on `401`/`403`.
6. **Cache AI Review Outputs & Enforce Vercel Budget:**
   - Cache AI agent findings by `(agentPromptVersion, model, filePath, sha256)` alongside `fileAnalysisCache` so unmodified files do not re-bill tokens on re-scan.
   - Enforce a hard `28–35s` AI budget inside `analyzeCodeProject` so total `/api/code/analyze` latency stays comfortably under Vercel's `60s` limit and `workspaceService.ts`'s `45s` client timeout (note: `runCodeAnalysis` client timeout in `src/services/workspaceService.ts:308` is `45_000ms` — coordinate any increase with Priyatham/Avinash if needed).
7. **Update Groq Fallback Models (`server/config/groq.ts`):**
   - Coordinate with Priyatham (P4) to verify and replace any deprecated models (`mixtral-8x7b-32768`, `gemma2-9b-it`) against Groq's active model catalog.

---

## 12. Testing Checklist (Pending Implementation)

> **Note:** None of the items below have been executed yet because this deliverable is an assessment only. Do not mark any check as passed until implemented and verified against a running build.

### Security & Secret Isolation
- [ ] Verify `npm run build` (`dist/` and `api/index.js`) contains zero `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, or `CLOUDFLARE_API_TOKEN` strings.
- [ ] Verify `redactSecretsInText()` strips `AIza...`, `gsk_...`, `sk-...`, DB URLs, and PEM keys from scanned code snippets **before** sending payloads to Gemini, Groq, or OpenAI.
- [ ] Verify Groq encryption fails closed (or warns/blocks DB key storage) when neither `AUTH_SECRET` nor `GROQ_SETTINGS_SECRET` is configured in production.
- [ ] Verify `modular-hangout-3t3g1` Firebase client Web key in GCP Console is restricted to Firebase APIs only (cannot invoke Gemini API).

### Multi-Agent & Coordinator Behavior
- [ ] Verify Security, Performance, and Quality AI agents run concurrently via `Promise.allSettled` and return schema-valid `CodeFinding[]` entries with accurate `filePath`, `startLine`, `endLine`, and `tool` attribution.
- [ ] Verify Coordinator deduplicates overlapping static + AI findings and populates grounded `aiSummary` and `aiPriorities`.
- [ ] Verify **Graceful Degradation:** When `GEMINI_API_KEY`, `GROQ_API_KEY`, and `OPENAI_API_KEY` are unset or return `429`/`503`, `/api/code/analyze` still returns HTTP `200` with complete static SAST + OSV.dev findings.
- [ ] Verify `/api/code/fix` falls back cleanly to Groq (if enabled) when Gemini is unavailable, and returns structured `422`/`503` when all providers are unavailable (never mock diffs).

### Reliability, Rate Limits & Token Accounting
- [ ] Verify Gemini `usageMetadata.totalTokenCount` is extracted and logged/persisted for chat, streaming, code review, and code fixes.
- [ ] Verify end-to-end `/api/code/analyze` completes within `< 40s` under concurrent multi-agent execution (below `workspaceService.ts` `45s` client timeout and `vercel.json` `60s` serverless cap).
- [ ] Verify client abort (`AbortController`) cancels in-flight multi-agent LLM requests cleanly without unhandled promise rejections.
- [ ] Run `npm run lint` (`tsc --noEmit`) and `npm run build` with zero errors after implementation.
