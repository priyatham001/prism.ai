# PRISM AI — Repair Consistency, GitHub Quality Agent Fix & Error Explanation Overhaul Report

> **Author:** Sujith (P1) — Team CodeCatalysts
> **Date:** December 18, 2026
> **Scope:** Repair batch consistency fix (3 planned / 3 applied), GitHub-import Code Quality Agent root-cause fix + diagnostics, and Code Fixing & Error Explanation UI/Engine overhaul (Phases 1–10).

---

## 1. Root Causes Discovered

### A. 3-Planned vs. 2-Applied Deterministic Repair Inconsistency
- **Root Cause:** In [`PrismAppShell.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/app/PrismAppShell.tsx), `handleRepairAllFindings` previously paired Phase 7 `fixSuggestions` back to coordinator candidates using a permissive `fx.startLine <= cEnd + 1 && fx.endLine >= candidate.startLine - 1` neighbor check. On `service.ts` (`QUAL-VAR-001` on line 4 adjacent to `PERF-ASYNC-001` on lines 5–6), `QUAL-VAR-001` matched the `REP-PERF-ASYNC-ALL` patch on lines 5–6. That produced duplicate patches on lines 5–6 inside `FixAllPreviewModal`, triggered `detectPatchConflicts`, dropped the 3rd fix to `2 / 3 applied`, and caused Phase 8 Independent Verification to fail.
- **Additional Gap:** Single-finding repair (`handleRequestFix`) bypassed deterministic Phase 7 planning and went straight to legacy AI repair, and batch UI outcome titles/banners/panels needed unified reconciliation (`reconcileBatchVerificationOutcome` + `BatchRepairSummaryCounts`).

### B. Code Quality Agent Failures & Blind Spots on GitHub-Imported Repositories
1. **Strict Single-Profile Babel Parsing Failures:** [`parseRawAstProgram`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/intelligence/astParser.ts) attempted only one fixed plugin set (`decorators-legacy` + `importAttributes`). Real GitHub repositories using Stage-3 decorators (`decorators`, `decoratorAutoAccessors`), legacy `assert { type: 'json' }` (`deprecatedImportAssert`), Flow annotations in `.js`, or TypeScript syntax inside `.js` threw syntax errors and returned `program: null`, causing the Code Quality Agent (`astEntries`) to silently drop the file with **0 findings** (while Security still ran raw-line scanners).
2. **No Fallback for Truly Malformed JS/TS Files:** When `parseRawAstProgram` returned `program: null`, [`analyzeCodeQualityWithIntelligence`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/index.ts) skipped the file completely without emitting line-level fallback checks or structured diagnostics.
3. **Cross-File / AST Exception Blast Radius & Recursion Risk:** [`runAstQualityAnalysis`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/astQualityAnalyzer.ts) and [`analyzeDuplicationAndModuleGraph`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/duplicationAndGraphAnalyzer.ts) lacked per-file `try/catch` isolation and AST depth/cycle guards (`WeakSet`), allowing one unusual file to crash the entire Code Quality pass.
4. **Payload Limit & Diagnostic Gaps:** `codeStudioJsonParser` in [`server/createAuthApp.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/createAuthApp.ts) was capped at `4mb` while [`githubService.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/githubService.ts) allows `5 MB` imports (expanding beyond `4mb` once JSON-encoded), `report.agentStatuses` stripped `error`, [`codeAnalysisEngine.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/codeAnalysisEngine.ts) omitted `.mts`/`.cts`/`.pyw` in `isSupportedCodePath`, and GitHub sync updates in `PrismAppShell.tsx` hardcoded `language: 'text'` for newly added files.

### C. Code Explanation & Before/After Diff Limitations
- Previously, the finding detail panel lacked a plain-English beginner breakdown of all 11 clarity fields, rendered raw unhighlighted evidence `<pre>` blocks without line numbers, dumped all deleted lines above all added lines without LCS context in `LineDiffViewer`, and labeled `'prism-deterministic'` as `'AI'` in the agent strip.

---

## 2. Files Modified & Created

### Backend
- [`server/intelligence/astParser.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/intelligence/astParser.ts): Progressive multi-profile Babel parser fallback (`decorators-legacy`, Stage-3 `decorators` + `decoratorAutoAccessors` + `deprecatedImportAssert`, `.d.ts`, `flow`, TS-in-JS).
- [`server/agents/quality/types.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/types.ts): Added `QualityDiagnostics` and `importSource` option.
- [`server/agents/quality/astQualityAnalyzer.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/astQualityAnalyzer.ts): Added `analyzeMalformedSourceFallback`, per-file error isolation, and `fileErrors` reporting.
- [`server/agents/quality/duplicationAndGraphAnalyzer.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/duplicationAndGraphAnalyzer.ts): Added `WeakSet` + depth bounds in `serializeNormalizedAst` and per-file error isolation.
- [`server/agents/quality/index.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/quality/index.ts): Normalized path lookups, tracked per-stage diagnostics (`discoveredFiles`, `eligibleSourceFiles`, `supportedLanguageCounts`, `filesParsedAst`, `filesFallbackAnalyzed`, `filesSkipped`, `skippedReasons`, `syntaxErrorsCount`, `executionStatus`, `findingsGenerated`, `failureReason`), and wired malformed-file fallback analysis.
- [`server/agents/coordinator/types.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/coordinator/types.ts), [`normalizerAndDeduplicator.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/coordinator/normalizerAndDeduplicator.ts), [`scoringAndHotspots.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/coordinator/scoringAndHotspots.ts), [`index.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/coordinator/index.ts): Propagated `importSource`, `qualityDiagnostics`, `startColumn`/`endColumn`, and secret-free server error logging.
- [`server/agents/repair/index.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/agents/repair/index.ts): Added deterministic `whyFixWorks` and `whatChanged` summaries on `toLegacyCodeFixSuggestions`.
- [`server/createAuthApp.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/createAuthApp.ts): Increased `codeStudioJsonParser` limit to `12mb`, forwarded `importSource`, preserved `error` in `report.agentStatuses`, and exposed `qualityDiagnostics`.
- [`server/codeAnalysisEngine.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/server/codeAnalysisEngine.ts): Added `.mts`, `.cts`, and `.pyw` to `isSupportedCodePath` and narrowed `'prism-deterministic'` typing.

### Frontend
- [`src/types/contracts.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/types/contracts.ts): Added `'prism-deterministic'` provider type, `startColumn`/`endColumn`, `qualityDiagnostics`, and `whyFixWorks`/`whatChanged`.
- [`src/modules/studio/findingExplanations.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/findingExplanations.ts) *(new)*: Deterministic 11-element explanation builder (`buildStructuredFindingExplanation`), honest 5-state label mapper (`formatDetailedRepairStatusLabel`), and LCS diff builders (`computeLineDiff`, `buildSplitDiffRows`).
- [`src/modules/studio/repairUtils.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/repairUtils.ts): Added `matchPlannedFixesToCandidates`, `selectApprovedDeterministicPlans`, `BatchRepairSummaryCounts`, `reconcileBatchVerificationOutcome`, and `\r\n` preservation.
- [`src/modules/studio/codeSyntax.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/codeSyntax.tsx): Upgraded `LineDiffViewer` and `FixDiffPreviewCard` with syntax highlighting (`tokenizeCodeLine`), dual line gutters, neutral context lines, Copy Fixed Code, View Full Diff, and `whyFixWorks`.
- [`src/modules/studio/FindingsRepairPanel.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/FindingsRepairPanel.tsx): Rendered all 11 clarity fields, syntax-highlighted BEFORE Problematic Code card, honest outcome labels, action toolbar (`Fix This Issue`, `Apply Approved Fix`, `Review Proposed Fix`, `Verify Fix`, `View Full Diff`), and accurate `Det` agent mode badge.
- [`src/modules/studio/CodeEditorPane.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/CodeEditorPane.tsx), [`FixAllPreviewModal.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/FixAllPreviewModal.tsx), [`IndependentVerificationPanel.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/studio/IndependentVerificationPanel.tsx): Wired `repairCounts`, `onViewFullDiff`, and language-aware split diffs.
- [`src/modules/app/PrismAppShell.tsx`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/modules/app/PrismAppShell.tsx) & [`src/services/workspaceService.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/src/services/workspaceService.ts): Fixed template literal syntax, wired strict candidate/plan matching, single-finding deterministic repair-first + Phase 8 verification, inferred synced GitHub file languages, and unified batch reconciliation.

### Regression Tests
- [`tests/repairWorkflow.test.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/tests/repairWorkflow.test.ts): Added 3-planned/3-applied Phase 7+8 regression test, partial-verification non-green guard, 11-element explanation assertions, LCS diff tests, and detailed status label checks.
- [`tests/githubImport.test.ts`](file:///C:/Users/sujit/.gemini/antigravity/scratch/prism.ai/tests/githubImport.test.ts): Added 13-scenario GitHub-imported Code Quality Agent suite (JS, TS + Stage-3 decorators, TSX, Python/mixed, nested paths, empty files, malformed fallback, binaries, unsupported files, 250-file cap, HTTP 500 partial blob failure, Coordinator/secret-redaction check, local-vs-GitHub equivalence).

---

## 3. Verification Evidence & Preserved Boundaries

All validation checks executed cleanly after the final edit:
- `npm run lint` (`tsc --noEmit`): 0 errors.
- `npx eslint firestore.rules`: 0 errors.
- Full test suite across all 12 test files (`npx tsx --test`): 86/86 tests passing across 17 suites (0 failures, 0 skipped).
- `npm run build`: Vite client bundle (`dist/`) + Vercel server bundle (`api/index.js`) built cleanly.
- Live headless Chrome E2E verification (`http://localhost:3000/#/app`):
  - Controlled TypeScript upload produced `FIX ALL ERRORS (3)` with `What is wrong?`, `Why does it matter?`, `Where is the problem?`, `BEFORE — Problematic Code`, `Why this code is problematic:`, `Recommended Solution`, and `Why does this fix work?` rendered.
  - Single-finding `Fix This Issue` generated a `REP-` deterministic patch with `Copy Fixed Code`.
  - Batch `FIX ALL ERRORS` modal showed `3 / 3` approved and zero conflicts; applying approved fixes produced `Phase 8 Independent Verification: VERIFIED`, `Batch: 3 Planned · 3 Approved · 3 Applied`, `Verified: 3/3`, `Resolved: 3 · Remaining: 0`, `Regressions: 0`, `Syntax: 2/2`.
  - Mobile `375x812` layout had `scrollWidth: 375 === innerWidth: 375`, zero console errors, zero page exceptions, and browser-session `/api/code/coordinator/analyze/stream` returned HTTP 200 with real `quality` findings.
- Firebase Authentication, Google Login, Guest Mode, Gemini/Groq provider config, `.env`, and team documentation under `Priyatham/`, `Avinash/`, and `Vikas/` remain untouched.
