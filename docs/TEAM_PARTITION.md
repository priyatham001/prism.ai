# PRISM AI — Team Partition & Responsibilities

> **Four-Person Team Structure | Coordinated Under P4 SUPER ADMIN Authority**

---

## Team Overview

| Code | Developer | Branch | Primary Scope | Authority Level |
|---|---|---|---|---|
| **P1** | **Sujith** | `team/sujith` | Intro Animation & Authentication Frontend | Module Contributor |
| **P2** | **Avinash** | `team/avinash` | Main Frontend & Application Interface | Module Contributor |
| **P3** | **Vikas** | `team/vikas` | AI Engine, Tools & Backend Processing | Module Contributor |
| **P4** | **Priyatham** | `main` | **SUPER ADMIN**, Architecture, Backend, Database, Auth Integration, PR Review, Deployment | **SUPER ADMIN / Final Authority** |

> Priyatham is the **SUPER ADMIN** and final decision-maker across architecture, shared contracts, branch integration, and production releases.

---

## P1 — Sujith: Introduction & Authentication Frontend

### Assigned Responsibilities
- PRISM AI 3D introduction experience (`PrismIntroPage`).
- Cinematic volumetric monsoon clouds and 96-drop rain shader pipeline.
- C²-smooth camera zoom into the hero raindrop and morphing into a 3D transparent prism.
- Seven-color spectral beam dispersion and optical letter pull into `PRISMAI`.
- Terminal Git-command reveal and **Get Started** CTA navigation into `#/auth`.
- Authentication screens: Login, Sign Up, Email Verification view, Forgot Password, Reset Password.
- OAuth trigger buttons (Google via Firebase popup, GitHub, Apple, Microsoft), Email/Password forms, and **Skip sign in** entry button.
- Responsive mobile/desktop auth card layout and reduced-motion/WebGL fallback handling.

### Deliverables & Current State
- **Already Implemented in Repo:** `src/components/PrismIntroPage.tsx`, `src/prism/*`, `src/components/auth/*`, `src/auth/*`.
- **Remaining / Coordinate with P4:** Document auth screen API dependencies, verify mobile & accessibility polish, and avoid editing backend `server/authStore.ts` or `server/createAuthApp.ts` directly.

### Boundaries
- Must **not** modify database schemas (`src/db/*`), backend auth logic, `server/createAuthApp.ts`, or `src/App.tsx` independently without Priyatham's approval.

---

## P2 — Avinash: Main Frontend & Application Interface

### Assigned Responsibilities
- Main application shell (`PrismAppShell`) with collapsible sidebar, conversation grouping, chat search, dark/light theme switcher, and mobile drawer.
- ChatGPT-style conversational AI workspace (`AiWorkspaceView`) with file attachments, speed mode selector (`PRISM Fast` / `PRISM Deep`), mode pills, live streaming Markdown rendering (`MarkdownMessage`), Claude-like step/thought inspection drawer (`ProcessStepsPanel`), and voice interaction modal (`VoiceModeModal`).
- Dashboard overview (`DashboardView`), Projects manager (`ProjectsView`), History & Saved library (`HistoryView`), and Settings & User Profile (`SettingsView`).
- Loading, empty, success, and error UI states across desktop, tablet, and mobile viewports.
- Problem-statement-specific frontend views/tools once `TBD` requirements are confirmed by P4.

### Deliverables & Current State
- **Already Implemented in Repo:** `src/modules/app/`, `src/modules/dashboard/`, `src/modules/workspace/`, `src/modules/projects/`, `src/modules/history/`, `src/modules/settings/`.
- **Remaining / Coordinate with P4:** `src/modules/tools/` (`TBD` pending problem statement) and ongoing UI polish using strict API contracts via `src/services/workspaceService.ts`.

### Boundaries
- Must consume backend data exclusively through agreed contracts (`src/services/workspaceService.ts` + `src/types/contracts.ts`). Must **not** replace backend services or invent unapproved endpoints.

---

## P3 — Vikas: AI Engine & Backend Processing

### Assigned Responsibilities
- AI engine architecture using `@google/genai` (`server/aiService.ts`).
- Configured Google Gemini model integration (`gemini-3.5-flash-lite` currently wired).
- Prompt engineering, workspace modes (`general`, `code`, `writing`, `analyze`), voice-concise mode, project context injection, and text attachment formatting.
- Token-by-token streaming + process-step events (`step`, `thought`, `delta`) and `ThinkingLevel.MEDIUM` deep reasoning handling.
- Provider error mapping (401/403 API key errors, 429 rate limits, empty response guards) and abort signal cleanup.
- Problem-statement-specific AI tools (`PrismToolSlot` contract — `TBD` until problem statement is added).
- Automated AI unit/integration tests and AI setup documentation (`TBD` — no AI test runner file exists yet).

### Deliverables & Current State
- **Already Implemented in Repo:** `server/aiService.ts`.
- **Missing / Planned:** Automated AI test suite, any additional problem-statement tool processors (`TBD`).

### Boundaries
- Must **never** return fake/mock AI completions presented as real AI output.
- Must coordinate auth middleware, database persistence hooks, `src/types/contracts.ts`, and Express route wiring (`server/createAuthApp.ts`) with Priyatham.

---

## P4 — Priyatham: SUPER ADMIN, Architecture, Backend & Integration

### Assigned Responsibilities
- Overall system architecture, module boundaries, and shared contracts (`src/types/contracts.ts`).
- Express server & serverless entry (`server.ts`, `server/vercelEntry.ts`, `server/createAuthApp.ts`).
- Authentication backend & token verification (`server/authStore.ts`, `server/oauthProviders.ts`, `server/emailDelivery.ts`, `src/lib/firebase-admin.ts`, `src/middleware/auth.ts`).
- Database schema, provisioning, and repository layer (`src/db/schema.ts`, `src/db/index.ts`, `src/db/drizzle.config.ts`, `src/db/workspaceRepository.ts`, Cloud SQL PostgreSQL).
- Security enforcement (CSRF origin checks, rate limiting, secret isolation, ESLint security rules).
- GitHub branch control (`main` protection), PR reviews, conflict resolution, end-to-end testing, production build, and deployment.

### Authority
- Only **Priyatham (P4)** approves Pull Requests, modifies shared integration glue cleanly, and merges verified work into `main`.
