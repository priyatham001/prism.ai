# PRISM AI — Shared API Contracts

> **Coordinated by:** Priyatham (P4, SUPER ADMIN)  
> **Source of Truth Types:** `src/types/contracts.ts`  
> **Backend Router:** `server/createAuthApp.ts`

All `/api/*` endpoints always return `application/json` (except `/api/ai/chat/stream` which returns `text/event-stream` on HTTP `200`, or JSON on HTTP `4xx`/`5xx`). Mutating routes enforce `requireSameOrigin` CSRF origin validation and `requireAuth` (except login/signup/guest/firebase exchange/reset).

---

## 1. Health & Diagnostics

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` (alias `/api`) | Public | Returns service health, runtime (`node-express` / `vercel-serverless`), storage mode, and secret/email readiness flags (no secret values exposed). |

---

## 2. Authentication Contracts (`P1` Frontend ↔ `P4` Backend)

| Method | Path | Auth | Request Body / Params | Response (`2xx`) |
|---|---|---|---|---|
| `GET` | `/api/auth/providers` | Public | — | `{ providers: Record<OAuthProviderId, ProviderStatusInfo>, emailDeliveryConfigured: boolean, storage }` |
| `GET` | `/api/auth/me` | Optional | Cookie or `Authorization: Bearer <token>` | `{ authenticated: boolean, user: AuthUser \| null }` |
| `GET` | `/api/app/session` | Required | Cookie or `Authorization: Bearer <token>` | `{ authenticated: true, user: AuthUser }` |
| `POST` | `/api/auth/firebase` | Public + Origin | `{ idToken: string }` | `{ ok: true, user: AuthUser, sessionToken: string }` + sets `HttpOnly` session cookie |
| `GET` | `/api/auth/oauth/:provider/url` | Public | `:provider` in `google\|github\|apple\|microsoft` | `{ url: string }` or `422 { code: "PROVIDER_NOT_CONFIGURED", requiredEnvVars, callbackUrl, docsUrl }` |
| `GET`/`POST` | `/auth/callback/:provider` | Public | OAuth `code`, `state` (+ Apple `form_post` `user`) | HTML popup script posting `OAUTH_AUTH_SUCCESS` or `OAUTH_AUTH_ERROR` + sets session cookie |
| `POST` | `/api/auth/signup` | Public + Origin | `{ name, email, password, confirmPassword }` | `201 { ok: true, requiresVerification, email, emailDelivered, emailProviderConfigured, user?, sessionToken? }` |
| `POST` | `/api/auth/verify-email` | Public + Origin | `{ token: string }` | `{ ok: true, user: AuthUser, sessionToken: string }` |
| `POST` | `/api/auth/resend-verification` | Public + Origin | `{ email: string }` | `{ ok: true, emailDelivered, emailProviderConfigured, message }` |
| `POST` | `/api/auth/login` | Public + Origin | `{ email: string, password: string }` | `{ ok: true, user: AuthUser, sessionToken: string }` |
| `POST` | `/api/auth/forgot-password` | Public + Origin | `{ email: string }` | `{ ok: true, emailDelivered, emailProviderConfigured, message }` |
| `POST` | `/api/auth/reset-password` | Public + Origin | `{ token, password, confirmPassword }` | `{ ok: true, message: string }` |
| `POST` | `/api/auth/guest` | Public + Origin | `{}` (invoked by **Skip sign in**) | `201 { ok: true, user: AuthUser, sessionToken: string }` |
| `POST` | `/api/auth/logout` | Public + Origin | `{}` | `{ ok: true }` (clears session cookie & server session) |

---

## 3. Workspace & Dashboard Contracts (`P2` Frontend ↔ `P4` Backend)

All workspace endpoints require `requireAuth` (signed session cookie/token **or** valid Firebase Auth Bearer ID token).

| Method | Path | Body / Query | Response (`2xx`) |
|---|---|---|---|
| `GET` | `/api/workspace/summary` | — | `{ ok: true, summary: DashboardSummary }` |
| `GET` | `/api/projects` | — | `{ ok: true, projects: PrismProject[] }` |
| `POST` | `/api/projects` | `{ name: string (1..80), description?: string, notes?: string }` | `201 { ok: true, project: PrismProject }` |
| `PATCH` | `/api/projects/:id` | `{ name?: string, description?: string, notes?: string }` | `{ ok: true, project: PrismProject }` |
| `DELETE` | `/api/projects/:id` | — | `{ ok: true }` |
| `GET` | `/api/conversations` | `?q=<search>` | `{ ok: true, conversations: AiConversation[] }` |
| `GET` | `/api/conversations/:id` | — | `{ ok: true, conversation: AiConversation }` |
| `DELETE` | `/api/conversations/:id` | — | `{ ok: true }` |
| `DELETE` | `/api/history` | — | `{ ok: true, deletedCount: number }` |
| `GET` | `/api/saved` | — | `{ ok: true, items: SavedItem[] }` |
| `POST` | `/api/saved` | `{ title, content, conversationId?, projectId? }` | `201 { ok: true, item: SavedItem }` |
| `DELETE` | `/api/saved/:id` | — | `{ ok: true }` |
| `GET` | `/api/settings` | — | `{ ok: true, preferences: UserPreferences, aiStatus: AiEngineStatus }` |
| `PATCH` | `/api/settings` | `{ theme?: "dark"\|"light", defaultProjectId?: string\|null, name?: string }` | `{ ok: true, preferences: UserPreferences, user: AuthUser }` |

---

## 4. AI Engine Contracts (`P2` Workspace ↔ `P4` Gateway ↔ `P3` AI Service)

### Standard JSON Chat — `POST /api/ai/chat`
- **Request:**
  ```json
  {
    "prompt": "string (1..16000)",
    "mode": "general | code | writing | analyze",
    "speed": "fast | deep",
    "conversationId": "string | null",
    "projectId": "string | null",
    "attachments": [{ "name": "string", "mimeType": "string", "size": 123, "content": "string (<=100KB)" }]
  }
  ```
- **Response (`200`):** `{ ok: true, conversation: AiConversation, userMessage: AiMessage, assistantMessage: AiMessage }`

### Streaming SSE Chat — `POST /api/ai/chat/stream`
- **Request:** Same as `/api/ai/chat`, plus optional `"voiceMode": boolean`.
- **SSE Events (`data: <json>\n\n`):**
  1. `{ "type": "step", "step": AiProcessStep }` — Live pipeline stage (`prepare`, `reason`, `generate`).
  2. `{ "type": "thought", "text": "..." }` — Streamed internal reasoning when `speed === "deep"`.
  3. `{ "type": "delta", "text": "..." }` — Incremental Markdown answer token.
  4. `{ "type": "done", "aborted": boolean, "durationMs": number, "conversation"?, "userMessage"?, "assistantMessage"? }` — Completion & persisted database records.
  5. `{ "type": "error", "error": string, "code"?: string, "status"?: number }` — Upstream or validation error.

### Problem Statement Tool Extension Contract (`TBD`)
Defined in `src/types/contracts.ts` as `PrismToolSlot`:
- Exact routes (`/api/tools/*`) and request/response schemas are `TBD` pending confirmation of the PRISM AI problem statement.

---

## 5. Error Format Standard

Every non-streaming API error returns:
```json
{
  "error": "Human-readable error message",
  "code": "OPTIONAL_MACHINE_CODE"
}
```
Standard HTTP codes used: `400` (validation), `401` (unauthenticated/expired), `403` (CSRF origin / unverified email), `404` (resource missing or not owned by user), `409` (duplicate account), `413` (payload too large), `422` (missing API key/OAuth env config), `429` (rate limited), `500` (unexpected server/DB failure).
