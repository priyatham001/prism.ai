# PRISM AI — Groq API Integration Report

## 1. Executive Summary
Groq AI has been integrated across PRISM AI's backend and unified AI Studio workspace as a high-speed AI provider with a 4-model automatic fallback chain, server-side encrypted Super Admin configuration, SSE streaming telemetry, prompt archive integration, and per-member rate limiting.

## 2. Environment & Secret Security
- Created `.env` with placeholder configuration `GROQ_API_KEY=your_groq_api_key_here`.
- `.env*` (excluding `.env.example`) is ignored in `.gitignore` so `.env` is never committed to GitHub.
- `groq-sdk` (`^1.6.0`) is installed in `package.json`.
- API keys are never exposed in frontend code or HTTP responses. Admin-entered keys in Settings are encrypted server-side using AES-256-GCM (`server/groqService.ts`), persisted in Cloud SQL (`groq_settings`) with file/KV fallback, and returned to clients only as masked hints (e.g., `gsk_...abcd`).
- Verified `dist/` client bundle build contains zero Groq API keys or `.env` placeholder values.

## 3. Configuration & 4-Model Automatic Fallback Chain
Implemented in `server/config/groq.ts` and `server/groqService.ts`:
1. `llama-3.3-70b-versatile` — **Primary** (Balanced intelligence & speed)
2. `llama-3.1-8b-instant` — **Fallback 1** (Fastest ultra-low latency)
3. `mixtral-8x7b-32768` — **Fallback 2** (32K context mixture-of-experts)
4. `gemma2-9b-it` — **Fallback 3** (Compact reasoning fallback)

When a model hits a rate limit (`429`), timeout, or transient upstream failure (and before streaming tokens have already started), PRISM AI logs `"Groq rate limit reached, switching to fallback model..."`, emits an SSE `status` notification to the UI, and retries cleanly on the next model in `buildGroqFallbackOrder()`. Authentication errors (`401`/`403`) fail fast without cycling models and direct users to Priyatham's Settings configuration.

## 4. Backend API Endpoints & Rate Limiting
Registered via `registerGroqRoutes` in `server/groqRoutes.ts` (mounted in `server/createAuthApp.ts`):
- `GET /api/groq/settings` — Returns sanitized settings (`enabled`, `defaultModel`, `temperature`, `maxTokens`, `configured`, `keySource`, `maskedKey`, `rateLimitPerMin`, `availableModels`, `canEdit`). Never returns raw keys.
- `PATCH /api/groq/settings` — Super Admin (`Priyatham`) only (`403 FORBIDDEN_SUPER_ADMIN_ONLY` otherwise). Updates enabled state, default model, temperature (`0.0–1.0`), max tokens (`64–8192`), or encrypted API key, and writes an audit log entry.
- `POST /api/groq/test` — Super Admin only (`403` otherwise). Executes `testGroqConnection()` and returns `{ ok, model, modelLabel, reply, latencyMs, tokensUsed }`.
- `POST /api/groq/chat` — Supports both SSE streaming (`stream: true` / `Accept: text/event-stream`) and JSON completion, persists messages to conversation history (including `tokensUsed`), archives verbatim redacted prompts to the member's `Prompts/` archive, and enforces a **per-member rate limit of 30 requests/minute** (`429 GROQ_RATE_LIMIT_EXCEEDED`).
- When no valid key is configured, requests return `422` with `"Groq API Key not configured. Ask Priyatham to add key in Settings."`

## 5. Unified AI Studio UI & Super Admin Settings
- **Right-Side AI Panel (`src/modules/workspace/AiWorkspaceView.tsx`)**:
  - Embedded provider selector (`Gemini`, `Groq`, `OpenRouter`, `Cloudflare`, `All Providers`) directly inside the unified AI Studio chat composer.
  - Real-time SSE streaming support for Groq with status updates during model fallback, per-message model badge, latency badge (`Answered in X.Xs`), and token usage badge (`X tokens`).
  - Friendly actionable error banner when Groq is unconfigured or disabled.
- **Settings (`src/modules/settings/SettingsView.tsx`)**:
  - **Super Admin (Priyatham)**: Toggle Groq enabled/disabled, enter/replace/clear encrypted `GROQ_API_KEY`, choose default model from the 4 supported models, adjust temperature slider & max tokens, and run **Test Groq Connection**.
  - **Team Members / Guests**: Read-only status panel without exposing key editing or raw secrets.

## 6. Verified Checks & Current Environment Note
- `tsc --noEmit`, `compile_applet`, and `npm run build` all succeeded with zero errors.
- Live HTTP checks against `:3000` confirmed `GET /api/groq/settings` (`configured: false`, `keySource: 'none'`, `4` models, `30 req/min`), `422` missing-key message on `POST /api/groq/chat`, and `403` on non-admin `PATCH /api/groq/settings`.
- Simulated 429 rate-limit cascade test on `askGroq()` and `streamGroq()` confirmed sequential fallback across `llama-3.3-70b-versatile → llama-3.1-8b-instant → mixtral-8x7b-32768 → gemma2-9b-it` with status emission `"Groq rate limit reached, switching to fallback model..."`.
- Per-member quota test confirmed requests `1–30` pass rate limiting while request `#31` returns `429` independently per member.
- **Note on Live Upstream Groq API**: Because `.env` currently contains the placeholder `GROQ_API_KEY=your_groq_api_key_here`, live requests against `https://api.groq.com` were not executed and will become active immediately once Super Admin Priyatham adds a real `gsk_...` key in `.env` or Settings.
