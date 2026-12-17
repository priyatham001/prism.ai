# PRISM AI — External Provider Health & Environment Verification Report

> **Author:** Sujith (P1 — completing P3 Multi-Agent AI Engine verification)  
> **Project:** Hackoverflow 2K26 | PS-004 | Team CodeCatalysts  
> **Date:** December 17, 2026  
> **Status:** All checks below were executed live after final code edits against `.env` (gitignored, zero secret values recorded).

---

## 1. Environment Configuration & Secret Isolation Verification

| Variable | Presence Status | Notes / Verification Result |
|---|---|---|
| `GEMINI_API_KEY` | **Configured** | Loaded cleanly by `tsx --env-file=.env` / `dotenv`; validated via live `@google/genai` calls. |
| `GROQ_API_KEY` | **Configured** | Loaded via backend `ENV_GROQ` path (`keySource: 'env'`, `enabled: true`); validated via live Groq SDK calls. |
| `RESEND_API_KEY` | **Configured** | Validated safely (read-only) via `GET https://api.resend.com/domains` (`HTTP 200`). |
| `AUTH_SECRET` | **Configured** | `isAuthSecretConfigured() === true`; `isGroqEncryptionSecretConfigured() === true` (AES-256-GCM cipher derives cleanly from `AUTH_SECRET`). |
| `GROQ_SETTINGS_SECRET` | Unset (optional) | Falls back cleanly to `AUTH_SECRET` for AES-256-GCM Groq settings encryption in production; missing both fails closed. |
| `EMAIL_FROM` | **Unset (Gap)** | `isEmailDeliveryConfigured()` returns `false` until a verified sender address is set (`EMAIL_FROM`), and Resend `domains` list is currently `[]`. |
| `OPENROUTER_API_KEY` | Unset (optional) | Reported cleanly as `not_configured` on `/api/ai/providers`; optional secondary fallback only. |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | Unset (optional) | Reported cleanly as `not_configured` on `/api/ai/providers`; optional secondary fallback only. |
| `GITHUB_IMPORT_TOKEN` | Unset (optional) | Public repo imports work unauthenticated; private repo imports & PR comment publishing require a token (`GITHUB_IMPORT_TOKEN` or user PAT). |
| `GITHUB_WEBHOOK_SECRET` | Unset (optional) | `/api/code/github/webhook` fails closed (`HTTP 503`) until configured (`>=16` chars). |

**Bundle & Git Isolation Checks:**
- `git check-ignore -v .env` -> `.gitignore:7:.env*` (confirmed `.env` is ignored and untracked).
- Client production bundle scan (`dist/`) confirmed `0` matches for `GEMINI_API_KEY`, `GROQ_API_KEY`, `RESEND_API_KEY`, `AUTH_SECRET`, and `gsk_` server tokens.

---

## 2. Live Provider Health Results

### A. Google Gemini (`GEMINI_API_KEY`)
- **`checkAiHealth({ force: true })`:** **PASS** — `state: 'connected'`, model `gemini-3.5-flash-lite`, `latencyMs: 651ms`.
- **Model Catalog Discovery (`GET /v1beta/models`):** `52` `generateContent`-capable models accessible on the configured key.
- **Structured & Generation Verification (`generateStructuredGeminiCall`):**
  - `gemini-3.5-flash-lite` (`PRISM_AI_MODEL` / Flash default): **PASS** (`511ms`, `18` input / `12` output tokens, valid JSON `{"ok": true, "provider": "gemini"}`).
  - `gemini-3-flash-preview` (`PRISM_GEMINI_REASONING_DEFAULT` primary): **PASS** (`3145ms` on bare check, `1515ms` with `thinkingLevel: 'low'`, and `1514ms`–`6170ms` during structured multi-agent runs with `responseJsonSchema`).
  - Previously tested alternatives: `gemini-3.8-flash` hit transient HTTP 503 availability issues and `gemini-2.5-flash` returned HTTP 404 (`MODEL_UNAVAILABLE`), so `PRISM_GEMINI_REASONING_DEFAULT` was updated to `'gemini-3-flash-preview'` with immediate timeout/503 fallback to `'gemini-3.5-flash-lite'`.

### B. Groq Cloud (`GROQ_API_KEY`)
- **Model Catalog Discovery (`GET /openai/v1/models`):** `11` models active on the configured key, including:
  - `openai/gpt-oss-120b` (**Available**)
  - `openai/gpt-oss-20b` (**Available**)
  - `qwen/qwen3.8-27b` (**Available**)
  - Legacy Super Admin catalog IDs (`llama-3.3-70b-versatile`, `llama-3.1-8b-instant`, `mixtral-8x7b-32768`, `gemma2-9b-it`) returned **HTTP 404** on this key.
- **`testGroqConnection()`:** **PASS** (`399ms`, `141` tokens) — automatically fell back from `llama-3.3-70b-versatile` (404) to `openai/gpt-oss-120b`.
- **Structured Code Quality Call (`buildCodeQualityGroqFallbackOrder`):** **PASS** (`openai/gpt-oss-120b`, `1073ms`, `92` input / `99` output tokens, valid JSON). `openai/gpt-oss-20b` and `qwen/qwen3.8-27b` were added to `GROQ_MODELS` (`server/config/groq.ts`) and `buildCodeQualityGroqFallbackOrder()` so fallbacks stay within active Groq models, and `askGroq()` (`server/groqService.ts`) now strips `response_format` on HTTP `400` (`json_validate_failed`) errors and logs accurate non-rate-limit fallback reasons.

### C. Resend Email Delivery (`RESEND_API_KEY`)
- **Safe Non-Delivery Check (`GET https://api.resend.com/domains`):** **PASS** — `HTTP 200`, `domains: []`.
- **Delivery Readiness Status (`isEmailDeliveryConfigured()`):** `false` because `EMAIL_FROM` is currently unset in `.env` and no custom verified domain is registered in Resend. No emails were sent during verification.
