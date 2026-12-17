# PRISM AI — Testing Plan & Acceptance Criteria

> **Final Sign-off Authority:** Priyatham (P4, SUPER ADMIN)  
> **Rule:** Never mark any test as passed unless it has actually been executed against the current build.

---

## 1. Automated Verification Commands

| Check | Command | Purpose |
|---|---|---|
| TypeScript Check | `npm run lint` (`tsc --noEmit`) | Verifies type safety across client, server, and shared contracts |
| Production Bundle | `npm run build` | Builds Vite frontend (`dist/`) + esbuild serverless bundle (`api/index.js`) |
| Firestore Rules Lint | `npx eslint firestore.rules` | Audits security rules with `@firebase/eslint-plugin-security-rules` |
| Dedicated Unit/E2E Runner | `TBD` | Vitest / Playwright suite not yet configured in `package.json` |

---

## 2. Module Acceptance Checklists

### P1 — Sujith (Intro & Auth UI)
- [ ] WebGL intro loads smoothly on desktop & mobile (`reduced-motion` fallback renders crisp static reveal).
- [ ] Raindrop morphs into prism, 7-color dispersion beams + `PRISMAI` wordmark + Git commands complete cleanly.
- [ ] **Get Started** navigates to `#/auth` and back/forward browser history stays consistent.
- [ ] **Continue with Google**, **Continue with Email** (login/signup/verify/forgot/reset), and **Skip sign in** trigger real backend actions and show clear error states on failure.

### P2 — Avinash (Main App UI)
- [ ] Main workspace renders immediately after sign-in (`PrismAppShell` + `AiWorkspaceView`).
- [ ] Model selector (`PRISM Fast` / `PRISM Deep`), workspace mode pills, file attachment chip bar, and Voice modal function across desktop and mobile drawer widths.
- [ ] Process step badges and collapsible thinking drawer (`ProcessStepsPanel`) display live streaming progress.
- [ ] Dashboard, Projects CRUD, searchable History, Saved Items, and Settings theme/profile updates render loading, empty, and error banners properly with zero console errors.

### P3 — Vikas (AI Engine)
- [ ] `POST /api/ai/chat/stream` streams real Gemini `gemini-3.5-flash-lite` `step` and `delta` events with low latency.
- [ ] Deep mode emits real model `thought` chunks when available (`ThinkingLevel.MEDIUM`).
- [ ] Client abort cleanly cancels generation without crashing the server.
- [ ] Missing/invalid `GEMINI_API_KEY` or rate-limit responses return structured `422`/`429` JSON errors (never fake completions).
- [ ] Problem-statement AI tool tests (`TBD` once requirements are provided).

### P4 — Priyatham (Backend, Auth, Database & Security)
- [ ] Unauthenticated requests to `/api/workspace/*`, `/api/projects`, `/api/conversations`, `/api/saved`, `/api/settings`, `/api/ai/*` return `401`.
- [ ] Cross-origin forged requests to mutating endpoints return `403`.
- [ ] Forged Firebase ID tokens sent to `POST /api/auth/firebase` return `401`.
- [ ] CRUD operations persist cleanly in Cloud SQL PostgreSQL (`users`, `projects`, `conversations`, `messages`, `saved_items`) and isolate data strictly per user.
- [ ] Production bundle (`dist/` + `api/index.js`) starts/exports cleanly with no exposed secrets in client assets.
