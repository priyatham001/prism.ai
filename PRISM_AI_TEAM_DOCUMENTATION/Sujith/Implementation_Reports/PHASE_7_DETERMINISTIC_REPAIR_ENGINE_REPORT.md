# PRISM AI — Phase 7: Self-Developed Deterministic Repair Engine Report

> **Author:** Sujith (Team CodeCatalysts)  
> **Project:** PRISM AI (`C:\Users\sujit\.gemini\antigravity\scratch\prism.ai`)  
> **Phase Scope:** Phase 7 Deterministic Repair Engine (Zero external or local LLM inference)  
> **Engine Version:** `2026.12-repair-v7`

---

## 1. Architecture Audit & Existing Workflow Integration

Before implementing Phase 7, the existing PRISM AI codebase was audited across all repair layers:
- **Reused Deterministic Infrastructure:** Reused Phase 1 AST parser (`parseRawAstProgram`, `detectLanguage`, `normalizePosixPath`), Phase 5 semver/PEP-440 compatibility verification (`assessUpgradeCompatibility`), Phase 6 coordinator outputs (`CoordinatedDeterministicReport`, `UnifiedCoordinatorFinding`), `redactSecretsInText()` (`server/teamUtils.ts`), and the existing frontend separate repair workspace (`originalCodeFiles` vs `codeFiles` in `src/modules/app/PrismAppShell.tsx`), conflict/digest helpers (`src/modules/studio/repairUtils.ts`), diff viewer (`LineDiffViewer`), explicit batch approval modal (`FixAllPreviewModal.tsx`), and ZIP archive exporter.
- **Preserved Legacy Systems:** Existing `/api/code/fix`, `/api/code/repair/verify`, Gemini/Groq configurations, Assistant chat, Firebase Auth, Google Login, and Guest mode remain untouched and passing.
- **Coordinated Deduplication Improvement Discovered:** Prevented `server/agents/coordinator/normalizerAndDeduplicator.ts` from merging distinct packages (`lodash` vs `react`) or distinct advisory IDs residing on the same line of minified single-line JSON manifests.

---

## 2. Files Created & Modified

### Created
- `server/agents/repair/types.ts` — Strong contracts for `RepairCandidate`, `RepairPlan`, `RepairPlanBatch`, `RepairConflictDetail`, `RepairPatchOperation`, `PatchValidationReport`, `RepairResult`, `RepairWorkspaceState`, and explicit lifecycle statuses.
- `server/agents/repair/repairRules.ts` — Versioned registry (`REPAIR_ENGINE_VERSION = '2026.12-repair-v7'`) of 12 deterministic repair strategies (`REP-SEC-TLS`, `REP-SEC-CRYPTO`, `REP-SEC-SQLI`, `REP-SEC-SECRET`, `REP-QUAL-VAR`, `REP-QUAL-DEAD`, `REP-QUAL-DEBUG`, `REP-QUAL-TYPE`, `REP-PERF-STRING-CLONE`, `REP-PERF-ARRAY-SPREAD`, `REP-PERF-ASYNC-ALL`, `REP-DEP-MANIFEST`).
- `server/agents/repair/repairRegistry.ts` — Deterministic rule-to-strategy router (`findStrategiesForRule`, `buildDeterministicOperationsForFinding`).
- `server/agents/repair/repairEligibility.ts` — Six-way deterministic eligibility classifier (`auto_repair_eligible`, `manual_review_required`, `unsupported_repair`, `blocked_by_dependency`, `blocked_by_conflict`, `insufficient_evidence`).
- `server/agents/repair/astRepairEngine.ts` — Pure-JS `@babel/parser` AST node matcher and exact byte-offset splice patcher preserving surrounding code and comments.
- `server/agents/repair/dependencyRepairEngine.ts` — Manifest version patcher for `package.json` and `requirements*.txt` enforcing `assessUpgradeCompatibility` (no major breaking upgrades).
- `server/agents/repair/patchValidator.ts` — Pre-application (`validatePreApplication`) and post-application (`validatePostApplication`) validators cleanly separating syntax re-parse (`syntaxValid`) from strategy postconditions (`postconditionPassed`).
- `server/agents/repair/repairPlanner.ts` — Deterministic plan generator (`planDeterministicRepairs`) computing SHA-256 baseline/target hashes, deduplicating identical edits, detecting overlapping byte conflicts without arbitrary picking, and fixing deterministic execution ordering.
- `server/agents/repair/repairExecutor.ts` — User-isolated separate repair workspace (`applyDeterministicRepairPlan`, `revertDeterministicRepair`, `getRepairWorkspaceStatus`, `writeIsolatedRepairFilesToDisk`) with explicit approval gating, transactional rollback on failure, hash-verified reverts, and symlink/traversal confinement.
- `server/agents/repair/index.ts` — Public facade and `toLegacyCodeFixSuggestions()` adapter converting deterministic plans into frontend `CodeFixSuggestion` diffs cleanly.
- `server/agents/repair/repairAgent.test.ts` — Fixture-driven test suite covering eligibility, AST/dependency/SQLi/async/spread patching, conflicts, workspace isolation, hash/postcondition checks, symlink/disk containment, revert safety, and authenticated endpoints.
- `PRISM_AI_TEAM_DOCUMENTATION/Sujith/Implementation_Reports/PHASE_7_DETERMINISTIC_REPAIR_ENGINE_REPORT.md` — This implementation report.

### Modified
- `server/agents/coordinator/normalizerAndDeduplicator.ts` — Preserved distinct dependency package/advisory findings on shared manifest lines.
- `server/createAuthApp.ts` — Added authenticated endpoints `POST /api/code/repair/deterministic/plan`, `POST /api/code/repair/deterministic/apply`, `POST /api/code/repair/deterministic/revert`, and `GET /api/code/repair/deterministic/status`.
- `src/services/workspaceService.ts` — Added typed clients (`planDeterministicRepairs`, `applyDeterministicRepairs`, `revertDeterministicRepairApi`, `fetchDeterministicRepairStatus`).
- `src/modules/app/PrismAppShell.tsx` — Integrated deterministic-first planning into `FIX ALL ERRORS` before falling back to any legacy AI fix path, reusing existing `fixLedger`, `FixAllPreviewModal`, `LineDiffViewer`, and isolated `originalCodeFiles`/`codeFiles` workspace without altering UI design.
- `api/index.js` — Rebuilt via `npm run build`.
- `PRISM_AI_TEAM_DOCUMENTATION/Sujith/Progress_Reports/Sujith_Progress.md` — Added Phase 7 completion record.

---

## 3. Supported Strategies & Unsupported Cases

| Strategy ID | Rules Covered | Transformation | Manual Review / Unsupported Cases |
|---|---|---|---|
| `REP-SEC-TLS` | `SEC-TLS-001` | Literal `rejectUnauthorized: false` -> `true` | Dynamic option expressions require manual review |
| `REP-SEC-CRYPTO` | `SEC-CRYPTO-001` | Literal `createHash('md5'|'sha1')` -> `'sha256'` | Password hashing or legacy binary HMAC contracts |
| `REP-SEC-SQLI` | `SEC-SQLI-001` | Direct `.query(\`...${x}\`)` -> parameterized `.query("...?", [x])` | Custom DB wrappers, `+` concatenation, dynamic table/column identifiers |
| `REP-SEC-SECRET` | `SEC-SECRET-001`, `SEC-SECRET-002` | Top/local `StringLiteral` secret -> `process.env.NAME ?? ''` | Object-literal secrets or key-rotation coordination |
| `REP-QUAL-VAR` | `QUAL-VAR-001` | Initialized non-loop `var`/`let` without reassignment -> `const`/`let` | `for` header bindings, multi-declarators |
| `REP-QUAL-DEAD` | `QUAL-DEAD-001` | Trailing unreachable non-hoisted block statements removed | Unused top-level functions (reflection risk) |
| `REP-QUAL-DEBUG` | `QUAL-DEBUG-001` | Standalone `debugger` or `console.log/debug()` removed | `TODO`/`FIXME` comments, non-statement expressions |
| `REP-QUAL-TYPE` | `QUAL-TYPE-001` | Explicit `: any` / `as any` (`TSAnyKeyword`) -> `unknown` | `@ts-ignore` directives and `as unknown as` double casts |
| `REP-PERF-STRING-CLONE` | `PERF-STRING-001` | `JSON.parse(JSON.stringify(x))` -> `structuredClone(x)` | Loop regex hoisting or string concatenation |
| `REP-PERF-ARRAY-SPREAD` | `PERF-ARRAY-001` | Loop `arr = [...arr, x]` -> `arr.push(x);` | Multi-element array expressions |
| `REP-PERF-ASYNC-ALL` | `PERF-ASYNC-001` | Consecutive independent awaits -> `Promise.all([...])` | Destructured bindings |
| `REP-DEP-MANIFEST` | `DEP-VULN-001` | Compatible non-major upgrade on `package.json` / `requirements*.txt` | Major semver bumps, `DEP-TRANSITIVE-001`, unsupported lockfiles |

---

## 4. Verification Results (Executed Post-Implementation)

| Check | Status | Observed Result |
|---|---|---|
| TypeScript (`npm run lint`) | **PASS** | `tsc --noEmit` exited `0`. |
| Firestore Rules (`npx eslint firestore.rules`) | **PASS** | Exited `0`. |
| Phase 7 + All Regression Suites (`npx tsx --test`) | **PASS** | **75 / 75 tests passing across 13 suites** (`server/agents/repair/repairAgent.test.ts` [4 test groups covering Scenarios 1–42], `tests/coordinatorAgent.test.ts`, `tests/dependencyAgent.test.ts`, `tests/qualityAgent.test.ts`, `tests/performanceAgent.test.ts`, `tests/securityAgent.test.ts`, `tests/repositoryIntelligence.test.ts`, `server/review/multiAgentReview.test.ts`, `tests/repairWorkflow.test.ts`, `tests/githubImport.test.ts`). |
| Production Build (`npm run build`) | **PASS** | `vite build` (2,134 modules -> `dist/`) + `esbuild` (`api/index.js` `1.2mb`). |
| External/Local LLM Audit | **CONFIRMED NONE** | Zero imports or calls to Gemini, Groq, OpenAI, Anthropic, Ollama, `aiService`, `groqService`, or `aiProviderChain` across `server/agents/repair/*.ts`; `externalLlmUsed: false`. |
| Firebase & Google Login Preservation | **CONFIRMED** | Zero modifications to `firebase-applet-config.json`, `src/firebase/*`, `src/auth/*`, or `src/lib/firebase-admin.ts`. |

> **Note:** End-to-end automated tests above execute against Express/HTTP + in-memory/temp-disk fixtures; no live browser click-through was executed in Phase 7.

---

## 5. Known Limitations & Phase 8 Readiness

- Lockfiles (`package-lock.json`, `yarn.lock`) are not automatically rewritten after a `package.json` manifest constraint upgrade (`manualReviewRequired: true` or user re-install noted).
- Deterministic SQL parameterization is restricted strictly to single `TemplateLiteral` arguments inside `.query`/`.execute` without structural keyword interpolation (`FROM`, `ORDER BY`).
- **Phase 8 Readiness:** Every `RepairResult` records `beforeHash`, `afterHash`, `findingIds`, `strategyId`, `appliedOperations`, `preconditions`, `postconditions`, `validation`, and `executionLog` required for Phase 8's independent verification agent to re-run full static/coordinator scans and confirm zero regressions.
