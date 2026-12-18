# PRISM AI — Phase 5: Self-Developed Deterministic Dependency Intelligence Agent Report

> **Author:** Sujith (Team CodeCatalysts)  
> **Project:** PRISM AI (`C:\Users\sujit\.gemini\antigravity\scratch\prism.ai`)  
> **Phase Scope:** Phase 5 Deterministic Dependency Intelligence Agent (Zero external or local LLM inference)  
> **Engine Version:** `2026.12-dep-v5`

---

## 1. Dependency Agent Architecture

The Phase 5 Dependency Intelligence Agent (`server/agents/dependency/`) is a self-developed deterministic manifest parser, lockfile resolver, version range evaluator, dependency graph builder, and advisory matching engine built directly on top of Phase 1 `server/intelligence/` without altering existing specialist agents or introducing heavyweight dependencies.

---

## 2. Files Created

- `server/agents/dependency/types.ts` — Strongly typed contracts for inventory entries (`DependencyInventoryItem`), manifests (`ParsedManifestResult`), lockfiles (`ParsedLockfileResult`), advisory feeds (`AdvisoryProvider`, `NormalizedAdvisory`, `AdvisoryLookupResult`), findings (`DependencyFinding`), dependency graph summaries (`DependencyGraphSummary`), and scan reports (`DependencyScanReport`).
- `server/agents/dependency/rules.ts` — Versioned declarative catalog (`DEPENDENCY_ENGINE_VERSION = '2026.12-dep-v5'`) containing 9 typed dependency rules (`DEP-VULN-001`, `DEP-TRANSITIVE-001`, `DEP-VERSION-001`, `DEP-LOCK-001`, `DEP-CONFLICT-001`, `DEP-UNRESOLVED-001`, `DEP-DUPLICATE-001`, `DEP-CONFIG-001`, `DEP-ADVISORY-001`).
- `server/agents/dependency/versionAnalyzer.ts` — Zero-dependency deterministic Semver & PEP 440 parsers, comparators (`compareSemver`, `comparePep440`), npm & PEP 440 range evaluators (`satisfiesNpmRange`, `satisfiesPep440Spec`, `doNpmRangesOverlap`), OSV range interval matcher (`isVersionWithinAdvisoryRanges`), and conservative upgrade-compatibility evaluator (`assessUpgradeCompatibility`).
- `server/agents/dependency/manifestParser.ts` — Line-mapped parsers for `package.json`, `requirements*.txt`, and `pyproject.toml` (PEP 621 arrays + Poetry sections) plus insecure configuration detection.
- `server/agents/dependency/lockfileAnalyzer.ts` — Deterministic parsers for `package-lock.json` (lockfileVersion 1–3), `npm-shrinkwrap.json` (v1–3), and classic `yarn.lock` (v1), plus explicit unsupported reporting for `pnpm-lock.yaml`, Yarn Berry YAML (`__metadata:`), `poetry.lock`, `Pipfile.lock`, `bun.lockb`, and unsupported lockfile versions (`>= 4`).
- `server/agents/dependency/dependencyGraphAnalyzer.ts` — Bounded dependency graph builder (`MAX_GRAPH_DEPTH = 32`, `MAX_GRAPH_NODES = 10000`), direct-to-transitive parent chain extraction, cycle detection, duplicate version detection, manifest/lockfile mismatch detection, and Phase 1 `ImportGraph` undeclared-import cross-referencing.
- `server/agents/dependency/advisoryAnalyzer.ts` — Separated advisory retrieval (`AdvisoryProvider`, `createOsvLiveAdvisoryProvider`, `createSnapshotAdvisoryProvider`) and deterministic range matching engine (`matchAdvisoriesAgainstInventory`) with freshness validation and offline fallback.
- `server/agents/dependency/index.ts` — Entrypoints (`analyzeDependencies`, `analyzeDependenciesWithIntelligence`), secret redaction (`redactSecretsInText`), cooperative cancellation (`AbortSignal`), deduplication, and metrics aggregation.
- `tests/dependencyAgent.test.ts` — Automated fixture suite testing all 30 scenarios in Section 15 plus the authenticated HTTP API.
- `PRISM_AI_TEAM_DOCUMENTATION/Sujith/Implementation_Reports/PHASE_5_DEPENDENCY_AGENT_REPORT.md` — This implementation report.

---

## 3. Files Modified

- `server/intelligence/types.ts` & `server/intelligence/repositoryScanner.ts` — Added opt-in, backward-compatible `includeLockfiles?: boolean` option (default `false`, preserving 100% of Phase 1–4 default scanning exclusions) so Dependency Agent can inspect lockfiles through Phase 1's safe path-contained scanner without duplicating traversal logic.
- `server/createAuthApp.ts` — Registered authenticated `POST /api/code/dependency/analyze` endpoint (`requireSameOrigin`, `requireAuth`, `checkRateLimit(\`code_dependency:\${user.id}\`)`, `AbortSignal`).
- `api/index.js` — Rebuilt bundled Vercel serverless artifact (`npm run build`).
- `PRISM_AI_TEAM_DOCUMENTATION/Sujith/Progress_Reports/Sujith_Progress.md` — Recorded Phase 5 implementation and verification summary.

---

## 4. Supported Ecosystems

- **`npm` (Node.js / JavaScript / TypeScript):** Full direct + transitive resolution, import reference linking, version conflict detection, duplicate detection, and advisory matching.
- **`pypi` (Python):** Direct manifest parsing (`requirements*.txt`, `pyproject.toml`), exact pin resolution (`==version`), PEP 440 range evaluation, and PyPI advisory matching.

---

## 5. Supported Manifests and Lockfiles

| Format | Status | Notes / Known Limitations |
|---|---|---|
| `package.json` | **Supported** | Extracts `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`, `engines`, `overrides`/`resolutions`, and exact line positions; invalid JSON safely emits corrupt-manifest error. |
| `requirements.txt` / `requirements-*.txt` | **Supported** | Extracts PEP 440 specifiers, exact `==` pins, flags unpinned specs and insecure `http://` index URLs. |
| `pyproject.toml` | **Supported** | Deterministic state-machine parser for `[project].dependencies`, `[project.optional-dependencies]`, `[tool.poetry.dependencies]`, and `[tool.poetry.group.*.dependencies]`; detects unclosed TOML arrays. Custom dynamic setuptools scripts are unsupported. |
| `package-lock.json` (`v1`, `v2`, `v3`) | **Supported** | Resolves `packages` map (`v2`/`v3`) and recursive `dependencies` tree (`v1`); explicitly marks `lockfileVersion >= 4` or missing trees as unsupported. |
| `npm-shrinkwrap.json` (`v1`–`v3`) | **Supported** | Shares the deterministic npm lockfile parser. |
| `yarn.lock` (`v1` classic) | **Supported** | Parses classic `yarn.lock` headers, resolved versions, integrity, and transitive dependency maps. Yarn Berry YAML (`__metadata:`) is marked unsupported rather than partially parsed. |
| `pnpm-lock.yaml`, `bun.lockb`, `poetry.lock`, `Pipfile.lock` | **Explicitly Unsupported** | Logged honestly in `unsupportedFiles[]` and `DEP-ADVISORY-001` without fabricating dependency trees. |

---

## 6. Dependency Inventory Capabilities

Extracts per package: `packageName`, `ecosystem`, `declaredConstraint`, `resolvedVersion`, `dependencyType` (`dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`, `requirements`, `transitive`), `isDirect`, `isDev`, `isOptional`, `parentDependency`, `dependencyPath` (`direct -> ... -> target`), `manifestPath`, `lockfilePath`, `packageManager`, `importReferences` (linked from Phase 1 `ImportGraph` external edges), `resolutionStatus` (`resolved`, `unresolved`, `mismatched`, `invalid_constraint`), and exact `manifestLine`. Undeclared manifest packages are never marked resolved.

---

## 7. Vulnerability Advisory Data Sources

- **Pluggable `AdvisoryProvider` Architecture:** Separates data retrieval from deterministic matching.
- **`osv.dev/v1` Live Adapter (`createOsvLiveAdvisoryProvider`):** Queries `https://api.osv.dev/v1/querybatch` + full `https://api.osv.dev/v1/vulns/{id}` records with a bounded timeout (`4500ms`), in-memory public cache (no tokens stored), and safe offline degradation (`status: 'unavailable'`).
- **Snapshot Provider (`createSnapshotAdvisoryProvider`):** Evaluates structured local snapshots with `retrievedAt` and `maxAgeMs` freshness enforcement (`status: 'available'` vs `'stale'`).

---

## 8. Version Matching Algorithms

Implemented zero-dependency deterministic Semver and PEP 440 engines in `server/agents/dependency/versionAnalyzer.ts`:
- Supports npm `^`, `~`, `>=`, `<=`, `>`, `<`, `=`, hyphen ranges (`A - B`), X-ranges (`1.x`, `1.2.*`), `||` unions, prerelease precedence checks, and deterministic boundary-sampling conflict detection (`doNpmRangesOverlap`).
- Supports PEP 440 epochs, release tuples, `a`/`b`/`rc`/`.post`/`.dev` tags, compatible release `~=`, and wildcard `.*` matching.
- Evaluates multi-range OSV `introduced` -> `fixed` / `lastAffected` boundaries per ecosystem without misclassifying fixed versions or old non-vulnerable versions.

---

## 9. Dependency Graph Capabilities

- Constructs bounded directed dependency graphs (`MAX_GRAPH_DEPTH = 32`, `MAX_GRAPH_NODES = 10000`) linking direct manifest dependencies to lockfile children.
- Computes verified shortest dependency chains (`dependencyPath`) for transitive advisories, identifies circular lockfile chains without infinite loops, detects duplicate resolved versions across hoisted subtrees (`DEP-DUPLICATE-001`), detects manifest/lockfile version contradictions (`DEP-VERSION-001`), and cross-references Phase 1 `ImportGraph` to detect undeclared external npm imports (`DEP-UNRESOLVED-001`).

---

## 10. Implemented Rules

| Rule ID | Category | Default Severity | Repair Eligible (`repairRisk`) |
|---|---|---|---|
| `DEP-VULN-001` | `vulnerability` (direct) | Advisory-derived | Conditional via `assessUpgradeCompatibility` (`low` / `medium` / `false`) |
| `DEP-TRANSITIVE-001` | `vulnerability` (transitive) | Advisory-derived | `false` (`manual_only`) |
| `DEP-VERSION-001` | `version_mismatch` | `high` | `false` (`manual_only`) |
| `DEP-LOCK-001` | `missing_lockfile` | `medium` | `false` (`manual_only`) |
| `DEP-CONFLICT-001` | `version_conflict` / `invalid_constraint` | `medium` / `high` | `false` (`manual_only`) |
| `DEP-UNRESOLVED-001` | `unresolved_dependency` | `medium` | `false` (`manual_only`) |
| `DEP-DUPLICATE-001` | `duplicate_version` | `low` / `medium` | `false` (`manual_only`) |
| `DEP-CONFIG-001` | `configuration_risk` | `low` / `high` | `false` (`manual_only`) |
| `DEP-ADVISORY-001` | `advisory_coverage` / `unsupported_format` | `informational` / `low` | `false` (`manual_only`) |

---

## 11. False-Positive Controls & Advisory Limitations

- Old package versions without an advisory range match never trigger fabricated vulnerability findings.
- Unresolved packages (declared without a verified resolved version in lockfile) never produce false-positive CVEs.
- Fixed versions matching or exceeding OSV `fixed` upper bounds are excluded strictly via `< fixed`.
- Dev-dependency findings retain explicit `[devDependency]` attribution and cap `critical` urgency down to `high` with operational context notes.
- Offline (`unavailable`) or outdated (`stale`) advisory feeds explicitly emit `DEP-ADVISORY-001` and mark degraded confidence rather than pretending packages are clean.
- Transitive vulnerabilities always carry their verified `dependencyPath` chain when lockfile edges exist.
- Static version matching confirms package version vulnerability membership, not runtime reachability inside application execution paths.

---

## 12. Repair Compatibility

Every finding emits explicit `repairEligible`, `repairRisk`, `suggestedTransformation`, and `manualReviewRequired` metadata without modifying manifests or lockfiles:
- Only direct dependencies with a verified lower non-major / non-0.x breaking `fixedVersion` are marked `repairEligible: true` (`low` risk if inside declared semver range; `medium` + manual review if manifest bound adjustment is required).
- Major semver upgrades, transitive vulnerabilities, lockfile mismatches, and conflicts are set to `repairEligible: false` (`high` or `manual_only`, `manualReviewRequired: true`).

---

## 13. Verification Results (Executed Post-Implementation)

| Check | Status | Observed Result |
|---|---|---|
| TypeScript (`npm run lint`) | **PASS** | `tsc --noEmit` exited `0`. |
| Firestore Rules (`npx eslint firestore.rules`) | **PASS** | Exited `0`. |
| Phase 5 Dependency Agent + Regression Suites (`npx tsx --test`) | **PASS** | **65 / 65 tests passing across 11 suites** (`tests/dependencyAgent.test.ts` [7 test groups covering scenarios 1–30], `tests/qualityAgent.test.ts`, `tests/performanceAgent.test.ts`, `tests/securityAgent.test.ts`, `tests/repositoryIntelligence.test.ts`, `server/review/multiAgentReview.test.ts`, `tests/repairWorkflow.test.ts`, `tests/githubImport.test.ts`). |
| Production Build (`npm run build`) | **PASS** | `vite build` (2,134 modules -> `dist/`) + `esbuild` (`api/index.js` `1.1mb`). |
| External LLM Dependency Check | **CONFIRMED NONE** | Zero imports or calls to Gemini, Groq, OpenAI, Anthropic, Ollama, `aiService`, `groqService`, or `aiProviderChain` across `server/agents/dependency/*.ts`; `externalLlmUsed: false`. |
| Firebase & Google Login Preservation | **CONFIRMED** | Zero edits to `firebase-applet-config.json`, `src/firebase/*`, `src/auth/*`, or `src/lib/firebase-admin.ts`. |

---

## 14. Known Limitations & Phase 6 Readiness

- Yarn Berry v2+, `pnpm-lock.yaml`, `poetry.lock`, `Pipfile.lock`, and `bun.lockb` are explicitly flagged unsupported and will require dedicated lockfile parsers if those ecosystems become primary targets.
- Python vulnerability scanning without `poetry.lock`/`requirements` exact `==` pins cannot verify dynamically resolved transitive PyPI versions locally.
- **Phase 6 Readiness:** Phase 1 Repository Intelligence and Phases 2–5 deterministic specialist agents (`security`, `performance`, `quality`, `dependency`) now expose unified, strongly typed deterministic findings and report contracts ready for Phase 6 (Deterministic Multi-Agent Coordinator).
