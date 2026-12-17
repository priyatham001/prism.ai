# PRISM AI — Member Documentation & Complete Prompt Archive Report

## 1. Executive Summary
PRISM AI has been extended with a full team collaboration, documentation management, and automatic prompt-archiving platform backed by Cloud SQL (PostgreSQL via Drizzle ORM) with file/KV fallback persistence and disk mirroring under `PRISM_AI_TEAM_DOCUMENTATION/`.

## 2. Canonical Team Members & Folder Hierarchy
All 4 team members have dedicated folders initialized on server boot under `PRISM_AI_TEAM_DOCUMENTATION/`:

| Member Key | Display Name | Code | Role | Subfolders (`7` per member = `28` total) |
| :--- | :--- | :--- | :--- | :--- |
| `priyatham` | Priyatham | P4 | `super_admin` | `Documentation`, `Prompts`, `Tasks`, `Progress_Reports`, `Implementation_Reports`, `Submissions`, `Meeting_Notes` |
| `sujith` | Sujith | P1 | `member` | `Documentation`, `Prompts`, `Tasks`, `Progress_Reports`, `Implementation_Reports`, `Submissions`, `Meeting_Notes` |
| `avinash` | Avinash | P2 | `member` | `Documentation`, `Prompts`, `Tasks`, `Progress_Reports`, `Implementation_Reports`, `Submissions`, `Meeting_Notes` |
| `vikas` | Vikas | P3 | `member` | `Documentation`, `Prompts`, `Tasks`, `Progress_Reports`, `Implementation_Reports`, `Submissions`, `Meeting_Notes` |

- Priyatham's Super Admin identity is pre-bound to `nani68629@gmail.com` (verified email or explicit UID binding).
- Priyatham can bind/update email addresses and UIDs for Sujith (`P1`), Avinash (`P2`), and Vikas (`P3`) via **Team Documentation → Member Bindings** (`PATCH /api/team/members/:memberKey`).

## 3. Role-Based Access Control (RBAC)
Enforced server-side in `server/teamRoutes.ts` and `server/teamService.ts`:
- **Guests / Unassigned Users**: Receive `403 FORBIDDEN_TEAM_MEMBER_REQUIRED` on `/api/team/docs*`, `/api/team/tasks*`, `/api/team/prompts*`, and `/api/team/audit`. `/api/team/me` returns `{ isTeamMember: false }`.
- **Priyatham (`super_admin`)**: Full read/write/review/approval/binding access across all 4 member folders, complete prompt archive, audit logs, and Groq Admin Settings.
- **Team Members (`P1`–`P3`)**:
  - Full CRUD inside their own member folder (`memberKey === identity.memberKey`) and their own tasks/prompts.
  - Cross-member private documents and cross-member prompts return `403`.
  - Cross-member documents marked `sharedWithTeam: true` are readable read-only (`GET` succeeds; `PATCH`/`DELETE` returns `403`).
  - Approval/review decisions (`POST /api/team/docs/:id/review`) and member bindings (`PATCH /api/team/members/:memberKey`) are restricted exclusively to `super_admin` (`403` for non-admin members).

## 4. Document Management, Uploads, Versioning & Approvals
- **Supported Formats**: Markdown (`.md`), Plain Text (`.txt`), PDF (`.pdf` verified with `%PDF` header), and Word (`.docx` verified with ZIP `PK` magic bytes) up to `4 MB`. Spoofed extensions failing magic-byte validation return `400`.
- **Version History & Revert**: Every edit records a version snapshot in `team_document_versions`; authors and Super Admin can revert to any previous version (`POST /api/team/docs/:id/revert/:versionId`), appending a new restoration revision.
- **Approval Queue**: Authors can submit documents (`pending_review`); Super Admin Priyatham can approve (`approved`) or request changes (`changes_requested`) with review notes.
- **Honest Provenance (`origin`)**: Only real existing repository documentation files are indexed on sync tagged `origin: 'imported'`. No fabricated prompt records or synthetic progress reports are ever seeded.

## 5. Complete Automatic Prompt Archive & Secret Redaction
Implemented in `server/teamService.ts`, `server/teamUtils.ts`, `server/createAuthApp.ts`, and `server/groqRoutes.ts`:
- Every real prompt submitted by an authenticated team member through `/api/ai/chat`, `/api/ai/chat/stream`, `/api/ai/providers/orchestrate`, voice mode, and `/api/groq/chat` is archived automatically into `team_prompt_archives` and mirrored as Markdown inside `PRISM_AI_TEAM_DOCUMENTATION/<Member>/Prompts/`.
- Secret patterns (`gsk_...`, `AIza...`, `sk-...`, bearer tokens, and `password=...` / `apiKey=...` assignments) are scrubbed via `redactSecretsInText()` before persistence while keeping verbatim non-secret prompt wording intact and counting redacted secrets (`secretsRedactedCount`).
- Records execution status (`Processing`, `Completed`, `Failed`, `Cancelled`), provider, model, fallback switch (`switchedFromModel`), latency (`durationMs`), token usage (`tokensUsed`), project link, and task link.
- Supports filtering by member, provider, execution status, origin, date range, and full-text search, plus CSV and JSON export (`GET /api/team/prompts/export`).

## 6. Task Completion → Auto-Generated Implementation Report
- When any member task transitions to `status: 'completed'` (`PATCH /api/team/tasks/:id`), `generateTaskImplementationReport()` automatically creates a structured implementation report inside the task owner's `Implementation_Reports/` subfolder tagged `"AI-Generated - Awaiting Verification"`.

## 7. Key Files Created / Updated
- **Database Schema & Repository**: `src/db/schema.ts`, `src/db/teamRepository.ts`
- **Backend Core**: `server/teamUtils.ts`, `server/teamDocsStore.ts`, `server/teamService.ts`, `server/teamRoutes.ts`, `server/createAuthApp.ts`
- **Frontend UI & Contracts**: `src/types/contracts.ts`, `src/services/workspaceService.ts`, `src/modules/team/TeamDocsView.tsx`, `src/modules/team/PromptArchiveView.tsx`, `src/modules/app/PrismAppShell.tsx`

## 8. Verified Checks
- `tsc --noEmit`, `compile_applet`, and `npm run build` all succeeded with zero errors.
- Verified on disk that `PRISM_AI_TEAM_DOCUMENTATION/` contains all 4 member folders × 7 subfolders (`28` total directories).
- Verified via live HTTP + in-process `createAuthApp()` end-to-end suite against Cloud SQL:
  - Guest isolation (`403` on `/api/team/docs`), Super Admin role binding (`nani68629@gmail.com`), non-admin binding denial (`403`).
  - Verified repo doc import (`origin: 'imported'`).
  - Cross-member privacy (`403` on private doc & cross-member prompt queries), shared read-only enforcement (`200` read / `403` edit), full version history + revert, approval queue (`pending_review` → `approved`), magic-byte upload validation (`400` on spoofed `.pdf`), authenticated binary download, task completion auto-report (`AI-Generated - Awaiting Verification`), and prompt secret redaction (`secretsRedactedCount: 3`).
