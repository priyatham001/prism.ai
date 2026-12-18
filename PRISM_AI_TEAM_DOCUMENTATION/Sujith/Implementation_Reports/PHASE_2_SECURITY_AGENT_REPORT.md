# PRISM AI — Phase 2: Self-Developed Deterministic Security Agent Report

> **Author:** Sujith (Team CodeCatalysts)  
> **Project:** PRISM AI (`C:\Users\sujit\.gemini\antigravity\scratch\prism.ai`)  
> **Phase Scope:** Phase 2 Deterministic Security Agent (No external or local LLM inference)  
> **Engine Version:** `2026.12-sec-v2`

---

## 1. Security Architecture

The Phase 2 Security Agent (`server/agents/security/`) is a completely self-developed deterministic static and data-flow security engine built directly on top of the Phase 1 Repository Intelligence Engine (`server/intelligence/`).

- **Zero External/Local LLM Inference:** Zero imports or calls to Gemini, Groq, OpenAI, Anthropic, Ollama, or any LLM provider (`externalLlmUsed: false` on every `SecurityScanReport`).
- **Phase 1 Reuse (No Duplicate Scanner or Parser):**
  - Reuses `analyzeWorkspaceFiles`, `analyzeRepositoryDirectory`, `ScannedFileEntry`, `ParsedFileInfo`, `ImportGraph`, and `SymbolIndex`.
  - Extends `server/intelligence/astParser.ts` solely with `parseRawAstProgram()` so `@babel/parser` plugin selection is shared cleanly between Phase 1 intelligence extraction and Phase 2 AST/taint inspection.
  - Reuses `redactSecretsInText()` from `server/teamUtils.ts` inside secret masking and evidence generation.

---

## 2. Files Created & Modified

### Created
- `server/agents/security/types.ts` — Strongly typed definitions for `SecurityFinding`, `SecurityRuleDefinition`, `SourceSinkTrace`, `TaintStep`, `SecurityScanMetrics`, and `SecurityScanReport`.
- `server/agents/security/rules.ts` — Versioned declarative catalog (`SECURITY_RULES`) containing 13 typed security rules covering 11 vulnerability categories.
- `server/agents/security/secretScanner.ts` — Context-aware scanner (`scanEntryForSecrets`) with placeholder filtering, documentation/fixture path exclusions by default, and automatic evidence redaction (`maskSecretForEvidence`).
- `server/agents/security/taintAnalyzer.ts` — Intra-file and cross-file deterministic AST taint analyzer (`runTaintAndAstSecurityAnalysis`) with source/sanitizer/sink tracking, function transfer summaries, React/DOM/Node/Express rules, Python fallback structural taint rules, and explicit reporting of `unresolved_flow` calls.
- `server/agents/security/index.ts` — Agent orchestrator (`analyzeSecurity`, `analyzeSecurityWithIntelligence`) handling severity prioritization, rule deduplication, `AbortSignal` cooperative cancellation, and metrics computation.
- `tests/securityAgent.test.ts` — Real-fixture automated test suite verifying all 21 required security test cases plus the authenticated HTTP API endpoint.
- `PRISM_AI_TEAM_DOCUMENTATION/Sujith/Implementation_Reports/PHASE_2_SECURITY_AGENT_REPORT.md` — This completion report.

### Modified
- `server/intelligence/astParser.ts` & `server/intelligence/index.ts` — Exposed `parseRawAstProgram` so Phase 2 reuses Phase 1's exact Babel parser configuration without duplication.
- `server/createAuthApp.ts` — Exposed `POST /api/code/security/analyze` (`requireSameOrigin`, `requireAuth`, `checkRateLimit`, abort handling).
- `api/index.js` — Updated bundled Vercel output via `npm run build`.
- `PRISM_AI_TEAM_DOCUMENTATION/Sujith/Progress_Reports/Sujith_Progress.md` — Updated team progress tracking.

---

## 3. Versioned Security Rules Implemented

| Rule ID | Category | Severity | Detection Method | Auto-Fix Flag |
|---|---|---|---|---|
| `SEC-SECRET-001` | `secrets` | `critical` | `context_secret_scan` | `true` |
| `SEC-SECRET-002` | `secrets` | `high` | `context_secret_scan` | `true` |
| `SEC-SQLI-001` | `sql_injection` | `critical` | `ast_taint_flow` | `true` |
| `SEC-SQLI-002` | `sql_injection` | `high` | `ast_pattern` | `true` |
| `SEC-XSS-001` | `xss` | `high` / `critical` | `ast_taint_flow` / `ast_pattern` | `true` |
| `SEC-CMD-001` | `command_injection` | `critical` | `ast_taint_flow` / `ast_pattern` | `true` |
| `SEC-PATH-001` | `path_traversal` | `high` | `ast_taint_flow` | `true` |
| `SEC-DESER-001` | `unsafe_deserialization` | `critical` | `ast_pattern` | `true` |
| `SEC-CRYPTO-001` | `weak_cryptography` | `medium` / `high` | `ast_pattern` | `true` |
| `SEC-TLS-001` | `insecure_tls` | `high` | `ast_pattern` | `true` |
| `SEC-EXEC-001` | `code_execution` | `high` | `ast_pattern` | `true` |
| `SEC-UPLOAD-001` | `insecure_upload` | `high` | `ast_pattern` | `false` |
| `SEC-AUTH-001` | `missing_authentication` | `high` | `ast_pattern` | `false` |

---

## 4. Data-Flow Capabilities, False-Positive Handling & Limitations

### Data-Flow & Taint Capabilities
- **Sources:** HTTP request inputs (`req.query`, `req.params`, `req.body`, `req.headers`, `req.cookies`, `request.args/form/json`, `ctx.query`), browser DOM inputs (`window.location`, `location.search/hash`, `URLSearchParams`), and `process.argv`.
- **Propagations:** Tracks nested expressions (`path.join(ROOT, req.query.file)`, template strings `` `SELECT ... ${req.query.id}` ``, binary string concatenations), local variable assignments, return values from resolved helper functions, and **cross-file function call transfers** using Phase 1 `ImportGraph` + `SymbolIndex`.
- **Sanitizers & Safe Patterns Distinguished:**
  - **SQL:** Parameterized queries with placeholders (`?`, `$1`, `@name`, `%s`) + bound parameter arguments; numeric coercions (`Number()`, `parseInt()`, `parseFloat()`, `escapeSql()`).
  - **XSS:** Normal JSX text interpolation (`{user}`), `DOMPurify.sanitize()`, `escapeHtml()`, `sanitizeHtml()`, `encodeURIComponent()`.
  - **Command Injection:** `execFile()` / `spawn()` without `{ shell: true }`.
  - **Path Traversal:** `path.basename()` and canonical prefix containment checks (`path.resolve`/`realpath` + `startsWith` or `isInsideRoot` within the enclosing function).
  - **Secrets:** Suppresses obvious placeholders (`your_api_key_here`, `changeme`, `dummy`, natural-language labels) and excludes docs/mock fixture directories unless opted in; always redacts matched credential strings in output (`prefix***[REDACTED]`).
- **Explicit Flow Classification:** Clearly separates `confirmed_flow` (traceable AST source-to-sink path), `potential_flow` (unbound dynamic sink pattern without an observable source), and `unresolved_flow` (tainted arguments passed to unparsed/external functions reported transparently in `unresolvedFlows[]` without fabricating edges).

### Honest Limitations
- Inter-procedural summaries cover single-hop and return-value transfers across ES imports/same-file helpers in TS/TSX/JS/JSX; deeply aliased higher-order callbacks, mutated heap objects (`obj.field = tainted`), and multi-file Python flows remain out of scope for Phase 2 (`partially_supported` Python rules inspect single-file structural patterns cleanly).
- Non-TS/JS languages (`go`, `rust`, `java`, `c`, `cpp`) currently have no AST parsers in Phase 1 and do not claim AST security analysis.
- Auth detection (`SEC-AUTH-001`) inspects route middleware arguments and handler session checks deterministically; router-level `app.use(requireAuth)` mounting outside the file requires Phase 3+ cross-route graph enrichment.

---

## 5. Verification Results (Executed Post-Edit)

| Check | Status | Observed Result |
|---|---|---|
| TypeScript (`npm run lint`) | **PASS** | `tsc --noEmit` exited `0`. |
| Firestore Rules (`npx eslint firestore.rules`) | **PASS** | Exited `0`. |
| Phase 2 Security Agent + Regression Suites (`npx tsx --test`) | **PASS** | **44 / 44 tests passing across 8 suites** (`tests/securityAgent.test.ts` [9 test groups covering all 21 required scenarios + HTTP API], `tests/repositoryIntelligence.test.ts`, `server/review/multiAgentReview.test.ts`, `tests/repairWorkflow.test.ts`, `tests/githubImport.test.ts`). |
| Production Build (`npm run build`) | **PASS** | `vite build` (2,134 modules -> `dist/`) + `esbuild` (`api/index.js` `834.8kb`). |
| External LLM Dependency Check | **CONFIRMED NONE** | `server/agents/security/*` contains zero imports from `@google/genai`, `groq-sdk`, `aiService`, `groqService`, or `aiProviderChain`; `externalLlmUsed: false`. |
| Firebase & Google Login Preservation | **CONFIRMED** | Zero edits to `firebase-applet-config.json`, `src/firebase/*`, `src/auth/*`, or `src/lib/firebase-admin.ts`. |

---

## 6. Phase 3 Readiness Assessment

Ready for **Phase 3 (Deterministic Performance Agent, Code Quality Agent, Dependency Agent, and Coordinator)**:
- `server/intelligence/` and `server/agents/security/` provide clean typed interfaces, versioned rule catalogs, source-to-sink trace structures, and strict deduplication conventions.
- Existing Gemini/Groq/frontend dashboard endpoints remain undisturbed until the remaining specialist agents and Coordinator are implemented and verified.
