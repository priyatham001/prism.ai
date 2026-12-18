# PRISM AI — Floating Assistant Reliability & One-Click Complete Code Repair Report

> **Author:** Sujith (Team CodeCatalysts)
> **Task:** Critical Fix — Multi-Message Floating Assistant Reliability + True One-Click `FIX ALL ERRORS` Workflow
> **Verification Environment:** Localhost (`http://localhost:3000/#/app`) + Production health/runtime inspection (`https://prismai001.vercel.app/api/health`)

---

## 1. Root Causes Identified

### A. Floating PRISM AI Assistant Multi-Turn & Production Reliability (`Part 1`)
1. **Ephemeral Serverless Conversation Overwrite (`src/modules/app/PrismAppShell.tsx`):**
   - After Message #1 completed in `AiWorkspaceView.tsx`, `onWorkspaceMutated()` triggered `refreshSummaryAndLists()`, which called `fetchConversations()` (`GET /api/conversations`) and ran `setConversations(convs)`.
   - On Vercel `ephemeral-serverless` deployments (`storage.persistent === false`), subsequent requests hitting cold/alternate Lambda instances returned an empty or stale conversation list, wiping the newly created conversation from React state and causing Message #2+ to lose context or revert to the empty screen.
2. **Hard `404 CONVERSATION_NOT_FOUND` on Cross-Instance Follow-Ups (`server/createAuthApp.ts`):**
   - When Message #2 submitted a `conversationId` that was not present on another SQL/serverless worker, `/api/ai/chat` and `/api/ai/chat/stream` returned HTTP `404 CONVERSATION_NOT_FOUND` even when valid `clientHistory` (`req.body.history`) was included in the request body.
3. **Vercel 60-Second Execution Budget vs. 90-Second Stream Timeout (`server/aiService.ts`, `server/aiProviderChain.ts`, `server/createAuthApp.ts`):**
   - `vercel.json` enforces `maxDuration: 60` on `api/index.js`, whereas backend Gemini retry/stream budgets (`28s` + `90s` chain) allowed Gemini stalls to push past 60s before failover to Groq (`openai/gpt-oss-120b` / `llama-3.3-70b-versatile`) could complete cleanly.
4. **Stream Reader & Composer Focus Lifecycle (`src/services/workspaceService.ts`, `src/modules/workspace/AiWorkspaceView.tsx`):**
   - Reader cancellation wasn't explicitly bound to the `AbortController`, and synchronous `textareaRef.current?.focus()` in `finally` ran before React cleared `disabled={isViewingStreaming}`. Also `activeConvIdRef.current` now updates immediately when a new conversation ID returns before `onWorkspaceMutated()` executes.

### B. Automated Repair Eligibility Exclusions (`Part 2` — Why 25 / 37 Findings Were `Manual`)
1. **Blanket Snippet/Evidence Check (`src/modules/studio/repairUtils.ts`):**
   - `classifyFindingForRepair()` previously rejected any finding lacking non-empty `finding.snippet` or `finding.evidence`, even when `targetFile` existed in the active workspace and `startLine` (`1..lines.length`) was valid. This excluded valid AI-generated Performance, Quality, and Coordinator findings whose source lines are directly readable from `targetFile.content`.
2. **Exact File Path Sensitivity:**
   - Unnormalized string equality (`f.path === finding.filePath`) dropped findings with leading `./`, `/`, or `\` path differences.
3. **Blanket Exclusion of All Dependency Vulnerabilities:**
   - Every `dependencies` / `GHSA-*` / `CVE-*` / `DEP-*` finding was classified as `manual_review`, even when OSV.dev returned an explicit non-breaking `fixedVersion` on a workspace manifest (`package.json` or `requirements.txt`).
4. **Blanket Exclusion of `QUAL-DUP-005` Duplicate Blocks:**
   - Single-file repeated blocks (`QUAL-DUP-005`) were forced to `manual_review` instead of allowing AI-assisted helper extraction with syntax validation.
5. **Sequential Generation & Modal Selection Initialization Race (`PrismAppShell.tsx`, `FixAllPreviewModal.tsx`):**
   - `handleRepairAllFindings()` previously processed candidates sequentially one-by-one and hit lower `/api/code/fix` rate limits (`60 / 5min`).
   - `FixAllPreviewModal` initially rendered with `selectedMap = {}` on mount frame before `useEffect` ran, causing a brief disabled `Apply All Approved Fixes (0)` flash.

---

## 2. Files Modified

| File | Summary of Changes |
|---|---|
| `server/aiService.ts` | Calibrated `IS_VERCEL_SERVERLESS` timeouts (`20s` total / `11s` fast attempt) inside Vercel's `60s` `maxDuration`; added single pre-output `MODEL_UNAVAILABLE` failover to `getGeminiReasoningModel()` inside `streamPrismReply`. |
| `server/aiProviderChain.ts` | Calibrated `IS_VERCEL_SERVERLESS` chain budget (`48s` total, `18s` per-provider timeout) cleanly under Vercel's `60s` function ceiling. |
| `server/createAuthApp.ts` | Preserved multi-turn `/api/ai/chat` and `/api/ai/chat/stream` execution using `clientHistory` when `conversationId` is missing on cold/alternate workers; capped Vercel streaming remaining budget at `48s`; raised `/api/code/fix` and `/api/code/repair/verify` rate limits to `250 / 5min`; forwarded `recommendation` to `/api/code/repair/verify`. |
| `server/codeAnalysisEngine.ts` | Added `tryBuildDeterministicDependencyFix()` for OSV advisories with explicit verified `fixedVersion` on `package.json` and `requirements.txt` (never inventing versions); added deterministic manifest verification inside `verifyAppliedCodeRepair()`. |
| `src/services/workspaceService.ts` | Added explicit `reader.cancel()` abort listener in `streamAiChatMessage` cleanup lifecycle. |
| `src/modules/workspace/AiWorkspaceView.tsx` | Synchronized `activeConvIdRef.current` immediately upon receiving `conversation.id` prior to background workspace refresh; moved `textareaRef.current?.focus()` into `requestAnimationFrame` in `finally`. |
| `src/modules/studio/repairUtils.ts` | Added `normalizeWorkspacePath()` and `findWorkspaceFile()`; expanded `classifyFindingForRepair()` to accept single-file findings with valid file+line range (`1..lines.length`), single-file `QUAL-DUP-005`, and verified OSV manifest upgrades while retaining `QUAL-SIZE-006`, unfixed dependencies, out-of-bounds lines, minified lines, and `false_positive` items as `manual_review`. Normalized path matching across conflict detection and patch application. |
| `src/modules/app/PrismAppShell.tsx` | Merged server conversations safely with active React state (`deletedConversationIdsRef` + message-length/timestamp merge) so ephemeral lambdas never wipe active chats; upgraded `handleRepairAllFindings()` (`CONCURRENCY = 3`) and `handleApplyBatchFixes()` (`CONCURRENCY = 4`) with per-finding isolation so individual errors do not abort remaining repairs; passed `dependencyAdvisories` into classification. |
| `src/modules/studio/FindingsRepairPanel.tsx` | Upgraded batch CTA to **`FIX ALL ERRORS ({metrics.eligibleCount})`**, added `Total` to the 8-card Repair Summary Strip (`Total`, `Eligible`, `Generated`, `Approved`, `Applied`, `Verified`, `Failed`, `Manual`), and propagated `dependencyAdvisories`. |
| `src/modules/studio/FixAllPreviewModal.tsx` | Removed initial 1-frame empty selection state (`isItemSelected`) so validated patches start selected deterministically. |
| `tests/repairWorkflow.test.ts` | Updated classification tests for `QUAL-DUP-005`, missing-snippet bounded lines, out-of-bounds exclusions, and added end-to-end deterministic OSV manifest upgrade + verification coverage. |

---

## 3. Verification Results (Executed Post-Edit)

| Component / Check | Status | Evidence |
|---|---|---|
| Gemini API | PASS | `GET /api/ai/providers?refresh=1` -> `gemini: connected (gemini-3.5-flash-lite)`; 11 consecutive Chrome turns completed cleanly. |
| Groq API | PASS | `GET /api/ai/providers?refresh=1` -> `groq: ready (openai/gpt-oss-120b)`; live `/api/ai/chat/stream` with `preferredProvider: 'groq'` and unknown `conversationId` + `clientHistory` returned HTTP 200 SSE `done`. |
| Resend API | PASS (Key Validated, Sender Env Needed) | Safe read-only `GET https://api.resend.com/domains` returned HTTP `200` with configured `RESEND_API_KEY`; `EMAIL_FROM` is unset (`isEmailDeliveryConfigured() === false`), no test emails sent. |
| Floating Assistant (10+ Consecutive Messages) | PASS (Real Chrome E2E) | `test_complete_e2e.mjs` sent 10 consecutive messages alternating Enter and Send button (`Turn 1`..`Turn 10`), verified minimize/reopen, close/reopen, and an 11th message with zero stuck loading states or uncaught runtime errors. |
| Multi-Agent Review + `FIX ALL ERRORS` Workflow | PASS (Real Chrome E2E) | Uploaded multi-file ZIP (`package.json`, `src/db.ts`, `src/ui.tsx`, `src/dup.ts`, `src/large_module.ts`), ran multi-agent scan, clicked **`FIX ALL ERRORS (5)`**, previewed consolidated modal (`4 / 5` approved patches, `1` overlap conflict cleanly flagged, `2` genuine manual reviews, `0` failures), clicked `Apply All Approved Fixes (4)`, verified Repaired Workspace + preserved Original Snapshot + downloaded `.zip` and `.md` reports. |
| Mobile Responsive (`390x844`) | PASS (Real Chrome E2E) | `scrollWidth - innerWidth <= 4px` verified with 0 uncaught console/runtime errors. |
| TypeScript (`npm run lint`) | PASS | `tsc --noEmit` exited `0` (verified post-edit). |
| Security Rules (`npx eslint firestore.rules`) | PASS | Exited `0` (verified post-edit). |
| Production Build (`npm run build`) | PASS | `vite build` + `esbuild server/vercelEntry.ts` -> `dist/` & `api/index.js` built cleanly (verified post-edit). |
| Automated Test Suites | PASS | `30 / 30` tests across 6 suites (`server/review/multiAgentReview.test.ts`, `tests/repairWorkflow.test.ts`, `tests/githubImport.test.ts`). |

---

## 4. Required User Deployment / Environment Configuration

- **`EMAIL_FROM`**: Set a verified Resend sender address in `.env` and Vercel Environment Variables (e.g., `PRISM AI <noreply@yourdomain.com>`) so `isEmailDeliveryConfigured()` becomes `true` and verification/recovery emails can be dispatched.
- **`GROQ_API_KEY` & `GEMINI_API_KEY`**: Verify both are present in Vercel Production Environment Variables if automated multi-provider fallback is expected on `https://prismai001.vercel.app`.
- **Optional Persistence**: Current production `/api/health` on Vercel reports `storage.mode = "ephemeral-serverless"` (`persistent: false`). Client-merged history + `clientHistory` fallback keep active browser conversations working seamlessly across serverless invocations, while configuring `DATABASE_URL` (Cloud SQL PostgreSQL) enables durable cross-device storage.
- **No changes were committed or pushed to GitHub.** Original `stash@{0}` backup remains intact.
