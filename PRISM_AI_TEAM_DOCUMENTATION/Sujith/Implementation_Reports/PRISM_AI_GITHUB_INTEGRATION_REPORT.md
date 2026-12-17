# PRISM AI — GitHub Pull Request Integration Report

> **Author:** Sujith (P1)  
> **Date:** December 17, 2026

---

## 1. End-to-End Pull Request Workflow

```text
GitHub Pull Request (URL / owner/repo #PR)  ──OR──  Verified GitHub Webhook (POST /api/code/github/webhook)
   │
   ▼
importGitHubRepository() in server/codeAnalysisEngine.ts
   ├── Fetches PR metadata + paginated PR files (`per_page=100`, up to 3 pages / 300 files)
   ├── Parses unified `patch` hunks via `extractChangedLinesFromPatch()` to capture exact `changedLines[]`
   ├── Filters out `node_modules/`, `dist/`, `.git/`, lockfiles, binary payloads, and files > 90 KB
   └── Prioritizes changed PR files up to MAX_GITHUB_FILES (60) / MAX_GITHUB_TOTAL_BYTES (1.5 MB)
   │
   ▼
analyzeCodeProject()
   ├── Stage A: Static Security + Perf + Quality + OSV.dev dependencies
   ├── Stage B: Security AI Agent (Gemini) + Performance AI Agent (Gemini) + Quality AI Agent (Groq)
   └── Stage C: AI Coordinator (Gemini: verifies paths, maps `isChangedLine` against `changedLines`, deduplicates)
   │
   ▼
PRISM Code Studio UI (src/modules/studio/CodeEditorPane.tsx)
   └── Displays findings with `Diff Line` badges, confidence %, evidence, and suggested fixes
   │
   ▼
Explicit Human Approval Gate ──► POST /api/code/github/pr/publish (publishGitHubPrReview)
   ├── Requires `humanApproved: true` (returns HTTP 400 otherwise)
   ├── Fetches existing PR comments and skips any matching `<!-- prism-ai:finding:<id> -->` or `path:line`
   ├── Verifies inline comment line numbers belong to the PR's changed diff hunks (out-of-diff items move to summary)
   └── Posts strictly `event: "COMMENT"` (never auto-approves, merges, or closes PRs)
```

---

## 2. Implemented Endpoints & Functions

| Component | Location | Security & Reliability Controls |
|---|---|---|
| **PR Import + Diff Line Extraction** | `importGitHubRepository()`, `extractChangedLinesFromPatch()` (`server/codeAnalysisEngine.ts`) | Host-restricted strictly to `github.com`, `18s` abort timeout, paginated file fetch (up to 3 pages), path traversal (`..`) rejection, zero code execution. |
| **Unified Diff Parser** | `parseUnifiedDiffToFiles()` (`server/codeAnalysisEngine.ts`) | Tracks exact added/modified line numbers (`changedLines`) per hunk alongside reconstructed file content. |
| **Human-Approved PR Comment Publisher** | `publishGitHubPrReview()` (`server/codeAnalysisEngine.ts`), `POST /api/code/github/pr/publish` (`server/createAuthApp.ts`) | Protected by `requireSameOrigin`, `requireAuth`, rate limit (`10 req / 5 min`), `humanApproved === true` check, duplicate comment suppression, diff-line validation, 25-comment cap per submission, `401`/`403` permission checks, and strict `event: 'COMMENT'` mode. |
| **Webhook Receiver** | `verifyGitHubWebhookSignature()` (`server/codeAnalysisEngine.ts`), `POST /api/code/github/webhook` (`server/createAuthApp.ts`) | Parses raw JSON body (`256kb` limit), enforces `GITHUB_WEBHOOK_SECRET` (`>=16` chars, `503` if unset), verifies `X-Hub-Signature-256` with `crypto.timingSafeEqual` (`401` if invalid), analyzes `pull_request` (`opened`/`synchronize`/`reopened`) without ever auto-publishing or merging. |
| **Studio UI Publish Drawer** | `src/modules/studio/CodeEditorPane.tsx`, `publishGitHubPrReview()` (`src/services/workspaceService.ts`) | Visible when a GitHub PR is imported; allows toggling individual findings via checkboxes, providing an optional non-persisted PAT, and explicitly confirming publication. |

---

## 3. Verification Summary

- **Live Read-Only GitHub API Check:** Verified live unauthenticated public repository import (`importGitHubRepository({ repository: 'https://github.com/priyatham001/prism.ai' })`), fetching `60` source files cleanly (`package.json`, `server/aiProviderChain.ts`, `server/aiProviderRegistry.ts`, `server/aiProviders.ts`, `server/aiService.ts`, etc.).
- **HTTP Guard Verification (Real Server):** Confirmed `POST /api/code/github/pr/publish` rejects missing `humanApproved: true` with `HTTP 400`, and `/api/code/github/webhook` returns `HTTP 503` when `GITHUB_WEBHOOK_SECRET` is unset.
- **Automated PR Review Publish & Webhook Suite (Mocked `fetchImpl` for PR Write Calls):** Verified `extractChangedLinesFromPatch`, `parseUnifiedDiffToFiles`, `verifyGitHubWebhookSignature`, duplicate comment skipping (`1` skipped, `1` published), `event: 'COMMENT'`, and invalid-HMAC rejection (`multiAgentReview.test.ts` Tests 6 & 8 — **PASS**).
- **Remaining Credential Requirement:** Live PR write-comment publishing against an external GitHub PR was mocked rather than posted remotely because `GITHUB_IMPORT_TOKEN` (with `pull_requests: write`) and `GITHUB_WEBHOOK_SECRET` are not configured in `.env`.
