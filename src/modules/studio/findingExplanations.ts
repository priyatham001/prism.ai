import type {
  CodeFinding,
  CodeFixSuggestion,
  CodeProjectFile,
  DependencyAdvisory,
  RepairVerificationOutcome,
} from '../../types/contracts';
import { classifyFindingForRepair, findWorkspaceFile } from './repairUtils';

export interface StructuredFindingExplanation {
  title: string;
  whatIsWrong: string;
  whyItMatters: string;
  locationLabel: string;
  language: string;
  problematicCode: string;
  problematicCodeStartLine: number;
  whyCodeProblematic: string;
  recommendedSolution: string;
  fixedCode: string | null;
  hasGeneratedPatch: boolean;
  whyFixWorks: string;
  whatChanged: string[];
  severity: CodeFinding['severity'];
  severityLabel: 'Critical' | 'High' | 'Moderate' | 'Medium' | 'Low';
  confidencePct: number | null;
  contextBefore: Array<{ lineNumber: number; text: string }>;
  contextAfter: Array<{ lineNumber: number; text: string }>;
  // 8-Section Security & Dependency Advisory Metadata
  isSecurityOrDependency: boolean;
  advisoryId: string | null;
  advisorySource: string | null;
  advisoryUrl: string | null;
  cveIds: string[];
  cweIds: string[];
  cvssScore: number | null;
  cvssVersion: string | null;
  cvssVector: string | null;
  packageName: string | null;
  installedVersion: string | null;
  declaredConstraint: string | null;
  affectedRange: string | null;
  fixedVersion: string | null;
  dependencyPath: string | null;
  lockfilePath: string | null;
  exploitScenario: string;
  securityImpacts: string[];
  whyDevelopersCare: string;
  compatibilityNotes: string;
  verificationMethod: string;
  isAutomationSafe: boolean;
  repairEligibilityLabel: string;
}

export interface UnifiedDiffRow {
  kind: 'context' | 'removed' | 'added';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface SplitDiffRow {
  left: { kind: 'context' | 'removed' | 'empty'; line: number | null; text: string };
  right: { kind: 'context' | 'added' | 'empty'; line: number | null; text: string };
}

function inferLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py') || lower.endsWith('.pyw')) return 'python';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  return 'text';
}

function cleanPlainEnglishText(text: string | undefined): string {
  return (text || '')
    .replace(/^\[(REP-[A-Z0-9-]+)\]\s*/i, '')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

const RULE_CWE_DEFAULTS: Array<[RegExp, string[]]> = [
  [/SEC-SECRET/i, ['CWE-798']],
  [/SEC-SQLI/i, ['CWE-89']],
  [/SEC-XSS/i, ['CWE-79']],
  [/SEC-CMD/i, ['CWE-78']],
  [/SEC-PATH/i, ['CWE-22']],
  [/SEC-DESER/i, ['CWE-502']],
  [/SEC-CRYPTO/i, ['CWE-327', 'CWE-328']],
  [/SEC-TLS/i, ['CWE-295']],
  [/SEC-EXEC/i, ['CWE-95']],
  [/SEC-UPLOAD/i, ['CWE-434']],
  [/SEC-AUTH/i, ['CWE-287']],
];

function extractMatches(text: string, regex: RegExp): string[] {
  const out: string[] = [];
  const matches = text.match(regex) || [];
  for (const m of matches) {
    const upper = m.toUpperCase();
    if (!out.includes(upper)) out.push(upper);
  }
  return out;
}

function deriveRuleKnowledge(
  finding: CodeFinding,
  matchedAdvisory?: DependencyAdvisory,
): {
  whatIsWrong: string;
  whyItMatters: string;
  whyCodeProblematic: string;
  whyFixWorks: string;
  exploitScenario: string;
  securityImpacts: string[];
  whyDevelopersCare: string;
  verificationMethod: string;
} {
  const rule = (finding.ruleId || '').toUpperCase();
  const rawDesc = cleanPlainEnglishText(finding.explanation || finding.description);
  const rawImpact = cleanPlainEnglishText(finding.impact);
  const combinedText = `${finding.title} ${finding.description} ${finding.explanation || ''} ${matchedAdvisory?.summary || ''}`.toLowerCase();

  if (rule.includes('SECRET')) {
    return {
      whatIsWrong: rawDesc || 'A hardcoded credential, token, or API secret appears directly in source code.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'Anyone with read access to the repository, build artifacts, or client bundle can extract and misuse this secret.',
      whyCodeProblematic:
        'Embedding secret literals in code binds sensitive credentials to version control history instead of runtime environment configuration.',
      whyFixWorks:
        'Reading the credential from process.env removes the literal secret from source code while enabling secure rotation per deployment.',
      exploitScenario:
        'An attacker cloning the repository, inspecting commit history, or reading bundled client assets extracts the plaintext secret and authenticates directly against the target API or datastore.',
      securityImpacts: ['Information Disclosure', 'Unauthorized Access'],
      whyDevelopersCare:
        'Exposed credentials stay in Git history even after deletion, risking service compromise, quota abuse, and customer data breaches.',
      verificationMethod:
        'PRISM AI re-scans the repaired file with Phase 2 Secret Detection rules and checks that no hardcoded secret literal remains and environment variable lookup is used.',
    };
  }

  if (rule.includes('SQLI')) {
    return {
      whatIsWrong: rawDesc || 'Dynamic input is concatenated or interpolated directly into a SQL query string.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'An attacker can alter query structure via crafted input to read unauthorized records, bypass login checks, or corrupt tables.',
      whyCodeProblematic:
        'Database engines parse concatenated strings as executable SQL grammar instead of keeping user data strictly isolated from SQL keywords.',
      whyFixWorks:
        'Parameterized query placeholders bind user values out-of-band so the SQL engine compiles the statement structure separately from literal arguments.',
      exploitScenario:
        'Supplying crafted SQL syntax (for example boolean tautologies or UNION clauses) in request parameters changes the executed SQL query semantics and returns or modifies unintended rows.',
      securityImpacts: ['Unauthorized Access', 'Information Disclosure', 'Data Manipulation'],
      whyDevelopersCare:
        'A single unparameterized endpoint can expose entire relational tables, credentials, or audit logs to unauthenticated users.',
      verificationMethod:
        'PRISM AI re-parses the repaired AST in the isolated workspace to confirm string concatenation is eliminated from the SQL sink and parameter bindings are passed safely.',
    };
  }

  if (rule.includes('TLS')) {
    return {
      whatIsWrong: rawDesc || 'TLS certificate validation is explicitly disabled (e.g. rejectUnauthorized: false).',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'Accepting untrusted or self-signed certificates defeats HTTPS authenticity checks and exposes traffic to interception.',
      whyCodeProblematic:
        'Setting rejectUnauthorized: false instructs the TLS client to accept arbitrary attacker-presented certificates without verifying trust chains or hostnames.',
      whyFixWorks:
        'Setting rejectUnauthorized: true enforces full X.509 certificate chain and hostname verification against trusted root authorities.',
      exploitScenario:
        'A network adversary performing a machine-in-the-middle (MitM) attack presents a forged certificate for the target host; because validation is disabled, the client completes the handshake and leaks credentials or tokens.',
      securityImpacts: ['Information Disclosure', 'Data Manipulation'],
      whyDevelopersCare:
        'Disabling TLS verification silently turns encrypted HTTPS requests into interceptable connections in staging and production environments.',
      verificationMethod:
        'PRISM AI re-runs TLS configuration analysis on the repaired AST to verify insecure verification overrides are removed.',
    };
  }

  if (rule.includes('CRYPTO')) {
    return {
      whatIsWrong: rawDesc || 'A weak or broken cryptographic primitive (such as MD5, SHA-1, or insecure randomness) is in use.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'Broken hash functions allow practical collision generation and fast offline cracking of digests or tokens.',
      whyCodeProblematic:
        'Legacy algorithms like MD5/SHA-1 lack modern collision resistance and preimage strength for integrity or token generation workflows.',
      whyFixWorks:
        'Upgrading to SHA-256 (or SHA-512) raises collision work complexity to modern cryptographic security levels.',
      exploitScenario:
        'An attacker computes colliding inputs or brute-forces weak digests offline at massive GPU throughput to forge signatures or recover sensitive inputs.',
      securityImpacts: ['Information Disclosure', 'Data Manipulation'],
      whyDevelopersCare:
        'Compliance standards and modern security audits reject MD5/SHA-1 in integrity checks, signatures, and token derivations.',
      verificationMethod:
        'PRISM AI re-scans the repaired file to confirm weak cryptographic algorithm identifiers are replaced with strong equivalents without syntax regressions.',
    };
  }

  if (rule.includes('XSS')) {
    return {
      whatIsWrong: rawDesc || 'Untrusted content is rendered into an HTML or DOM execution sink without escaping.',
      whyItMatters:
        'Attackers can execute arbitrary JavaScript inside victim browser sessions, hijack cookies/tokens, or perform actions as the user.',
      whyCodeProblematic:
        'Direct assignment to innerHTML / dangerouslySetInnerHTML / document.write parses dynamic values as active HTML and script markup.',
      whyFixWorks:
        'Using textContent or sanitized template rendering treats dynamic values strictly as inert text nodes rather than executable markup.',
      exploitScenario:
        'An attacker supplies HTML event handlers or script tags inside input data (such as a profile field or URL query); when rendered via innerHTML, the script runs inside another user’s origin.',
      securityImpacts: ['Unauthorized Access', 'Information Disclosure', 'Data Manipulation'],
      whyDevelopersCare:
        'Cross-site scripting undermines every same-origin control and enables silent session hijacking even over HTTPS.',
      verificationMethod:
        'PRISM AI re-runs XSS sink detection on the repaired AST to confirm the unsafe HTML sink is removed or replaced with a text-safe API.',
    };
  }

  if (rule.includes('CMD') || rule.includes('EXEC')) {
    return {
      whatIsWrong: rawDesc || 'Dynamic or untrusted data reaches a shell command execution or dynamic evaluation API.',
      whyItMatters:
        'Command or code injection allows attackers to run arbitrary OS commands or JavaScript inside the server runtime.',
      whyCodeProblematic:
        'Invoking shell interpolation or eval-family APIs evaluates metacharacters and dynamic code paths under the application process privileges.',
      whyFixWorks:
        'Using argument-array APIs (execFile without shell: true) and allowlists prevents shell metacharacter interpretation.',
      exploitScenario:
        'An attacker embeds shell separators (such as `;`, `|`, or subshells) or valid JavaScript expressions into controlled fields, executing unauthorized OS processes or server code.',
      securityImpacts: ['Remote Code Execution', 'Privilege Escalation', 'Unauthorized Access'],
      whyDevelopersCare:
        'Command and eval injection frequently lead directly to full host compromise and secret exfiltration.',
      verificationMethod:
        'PRISM AI re-scans execution sinks in the repaired workspace to confirm dynamic shell/eval patterns are eliminated.',
    };
  }

  if (rule.includes('PATH') || rule.includes('TRAV')) {
    return {
      whatIsWrong: rawDesc || 'A file path parameter is resolved without canonical root-directory containment checks.',
      whyItMatters:
        'Attackers can traverse parent directories (`../`) to read or overwrite sensitive configuration and system files.',
      whyCodeProblematic:
        'Joining or normalizing relative segments without confirming `path.relative(root, resolved)` stays inside `root` permits escaping the intended folder.',
      whyFixWorks:
        'Resolving canonical paths against an explicit base directory and rejecting any target outside that directory prefix prevents directory escape.',
      exploitScenario:
        'A user supplies `../../.env` or URL-encoded parent segments as a file identifier; the filesystem API resolves outside the public directory and returns or mutates unintended files.',
      securityImpacts: ['Information Disclosure', 'Unauthorized Access', 'Data Manipulation'],
      whyDevelopersCare:
        'Path traversal breaks filesystem isolation and can leak credentials or corrupt persistent application data.',
      verificationMethod:
        'PRISM AI checks whether canonical path resolution and root containment guards exist before filesystem access without introducing new security findings.',
    };
  }

  if (rule.includes('DESER')) {
    return {
      whatIsWrong: rawDesc || 'Untrusted serialized payloads are decoded using an unsafe deserializer or unvalidated parser.',
      whyItMatters:
        'Unsafe deserialization can trigger prototype pollution, logic bypasses, or gadget-chain code execution.',
      whyCodeProblematic:
        'Evaluating or loading untrusted payloads with permissive deserializers executes embedded constructors or mutates internal object prototypes.',
      whyFixWorks:
        'Switching to strict schema-validated JSON parsing prevents arbitrary object instantiation and unexpected property injection.',
      exploitScenario:
        'An attacker sends a crafted serialized payload containing special object keys or executable tags that trigger side effects during decoding.',
      securityImpacts: ['Remote Code Execution', 'Data Manipulation', 'Denial of Service'],
      whyDevelopersCare:
        'Insecure deserializers execute before application validation runs, making manual review and safe parsing critical.',
      verificationMethod:
        'PRISM AI re-analyzes deserialization patterns in the repaired workspace to verify unsafe loaders are eliminated.',
    };
  }

  if (rule.includes('UPLOAD')) {
    return {
      whatIsWrong: rawDesc || 'File upload handling lacks strict size bounds, destination validation, or MIME/extension checks.',
      whyItMatters:
        'Unbounded or unvalidated uploads can fill server disk capacity or upload executable content into served directories.',
      whyCodeProblematic:
        'Accepting multipart streams without enforced size limits, cleanup guarantees, or safe filenames leaves disk and parser resources exposed.',
      whyFixWorks:
        'Adding explicit file size limits, MIME/extension allowlists, and non-public storage destinations prevents abuse.',
      exploitScenario:
        'Attackers upload oversized streams, incomplete multipart requests, or disguised script files to exhaust storage or serve active payloads.',
      securityImpacts: ['Denial of Service', 'Resource Exhaustion', 'Unauthorized Access'],
      whyDevelopersCare:
        'Upload endpoints face unauthenticated internet traffic and can quickly take down availability or expose the host.',
      verificationMethod:
        'PRISM AI inspects multipart/upload configuration after remediation to ensure bounds and safe storage checks are enforced.',
    };
  }

  if (rule.includes('AUTH')) {
    return {
      whatIsWrong: rawDesc || 'Authentication or authorization checks contain permissive fallback logic or weak verification.',
      whyItMatters:
        'Missing or bypassable auth gates allow unauthenticated or low-privilege callers to access protected routes or user data.',
      whyCodeProblematic:
        'Returning true on fallback conditions or skipping signature/role validation undermines access control enforcement.',
      whyFixWorks:
        'Enforcing explicit fail-closed session/role checks on every protected code path blocks unauthorized access.',
      exploitScenario:
        'An unauthenticated user or another tenant replays missing/malformed tokens or guesses identifiers to invoke privileged endpoints.',
      securityImpacts: ['Unauthorized Access', 'Privilege Escalation'],
      whyDevelopersCare:
        'Broken access control consistently ranks among the highest-impact web vulnerabilities.',
      verificationMethod:
        'PRISM AI re-runs authorization rule checks on the repaired workspace and flags changes requiring manual security review.',
    };
  }

  if (
    rule.startsWith('DEP-') ||
    rule.startsWith('GHSA-') ||
    rule.startsWith('CVE-') ||
    finding.agent === 'dependencies'
  ) {
    const isMulterCleanup =
      combinedText.includes('multer') &&
      (combinedText.includes('cleanup') ||
        combinedText.includes('aborted') ||
        combinedText.includes('disk') ||
        combinedText.includes('orphaned') ||
        rule.includes('3PPH'));
    const isLockfileMismatch = rule.includes('LOCKFILE') || combinedText.includes('lockfile');
    const isConflict = rule.includes('CONFLICT') || combinedText.includes('conflict');

    const impacts: string[] = [];
    if (combinedText.includes('denial of service') || combinedText.includes('dos') || isMulterCleanup || combinedText.includes('exhaust')) {
      impacts.push('Denial of Service', 'Resource Exhaustion');
    }
    if (combinedText.includes('remote code') || combinedText.includes('rce') || combinedText.includes('arbitrary code')) {
      impacts.push('Remote Code Execution');
    }
    if (combinedText.includes('unauthorized') || combinedText.includes('bypass') || combinedText.includes('auth')) {
      impacts.push('Unauthorized Access');
    }
    if (combinedText.includes('disclosure') || combinedText.includes('leak') || combinedText.includes('exposure')) {
      impacts.push('Information Disclosure');
    }
    if (combinedText.includes('prototype pollution') || combinedText.includes('manipulat') || combinedText.includes('tamper')) {
      impacts.push('Data Manipulation');
    }
    if (isLockfileMismatch || isConflict) {
      impacts.push('Supply Chain & Build Integrity Risk');
    }
    if (impacts.length === 0) {
      impacts.push('Known Advisory Exposure in Dependency Graph');
    }

    const exploitScenario = isMulterCleanup
      ? 'An unauthenticated or malicious client initiates multipart/form-data file uploads using disk storage and triggers repeated aborted HTTP uploads mid-stream. Because incomplete cleanup fails to remove temporary files, orphaned upload artifacts accumulate on disk until storage is exhausted, triggering Denial of Service.'
      : isLockfileMismatch
        ? 'Dependency manifests and lockfiles resolve to different versions across developer machines or CI pipelines, risking silent installation of unpatched transitive versions.'
        : isConflict
          ? 'Conflicting version constraints prevent deterministic resolution across workspaces, risking runtime API mismatches or unsafe version downgrades.'
          : rawImpact ||
            'Attackers exploit the documented vulnerability in the installed dependency version through application entry points (HTTP requests, file parsers, or transitive calls) that pass untrusted input into the affected package.';

    return {
      whatIsWrong:
        rawDesc ||
        (isMulterCleanup
          ? 'The installed version of multer does not reliably clean up temporary disk-storage files when multipart HTTP uploads are aborted mid-transfer.'
          : 'A project dependency version or constraint matches a known security advisory or dependency integrity risk.'),
      whyItMatters:
        rawImpact ||
        (isMulterCleanup
          ? 'Repeated aborted multipart uploads leave orphaned files on disk, exhausting storage and causing Denial of Service.'
          : 'Shipping vulnerable or mismatched dependency versions exposes runtime execution to known CVEs/GHSAs documented by maintainers.'),
      whyCodeProblematic:
        isLockfileMismatch || isConflict
          ? 'The current manifest declaration does not align deterministically with the resolved lockfile or safe constraint.'
          : `The dependency constraint allows installing vulnerable versions (${finding.affectedRange || 'affected range documented in advisory'}) instead of enforcing the patched release${finding.fixedVersion ? ` (${finding.fixedVersion})` : ''}.`,
      whyFixWorks:
        finding.fixedVersion
          ? `Upgrading the manifest constraint to ${finding.fixedVersion} (followed by regenerating the lockfile) pulls in the upstream fix and exits the vulnerable version range.`
          : 'Aligning dependency version ranges and refreshing the lockfile restores deterministic, patched resolution.',
      exploitScenario,
      securityImpacts: impacts,
      whyDevelopersCare:
        isMulterCleanup
          ? 'File upload endpoints exposed to the network can exhaust ephemeral container or host disk quotas quickly without requiring authentication or large payloads per request.'
          : 'Automated scanners routinely target publicly disclosed advisories; keeping transitive and direct dependencies on patched versions protects uptime and data integrity.',
      verificationMethod:
        'PRISM AI updates only compatible manifest constraints deterministically, then re-runs Phase 5 Dependency & Advisory analysis (and lockfile/range checks) to confirm the installed/declared version satisfies the fixed range without breaking compatibility.',
    };
  }

  if (rule.includes('PERF') || rule.includes('ASYNC') || rule.includes('NEST') || rule.includes('COMPLEX')) {
    return {
      whatIsWrong:
        rawDesc || 'Operations perform redundant work, block sequentially, or nest loops tightly in hot execution paths.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'Latency grows rapidly with input size or independent I/O waits sequentially instead of running concurrently, degrading throughput.',
      whyCodeProblematic:
        'Independent awaited promises run one after another or nested iteration repeats invariant allocations inside loops.',
      whyFixWorks:
        'Running independent async calls concurrently with Promise.all(...) or removing redundant work inside loops reduces total runtime overhead.',
      exploitScenario: 'Performance bottleneck degrading response latency under concurrent or large-input workloads.',
      securityImpacts: [],
      whyDevelopersCare:
        'Avoidable algorithmic or sequential I/O latency increases infrastructure cost and degrades end-user responsiveness.',
      verificationMethod:
        'PRISM AI re-runs Performance Agent checks on the repaired AST to verify the inefficient pattern is removed and syntax stays valid.',
    };
  }

  if (rule.includes('VAR')) {
    return {
      whatIsWrong: rawDesc || 'A variable is declared with `var` instead of block-scoped `const` or `let`.',
      whyItMatters:
        '`var` hoists bindings to the entire enclosing function scope, causing accidental overwrites inside loops or conditional blocks.',
      whyCodeProblematic:
        'Function-scoped declaration makes variable lifetime wider than the block where it is introduced, creating subtle closure and shadowing bugs.',
      whyFixWorks:
        'Switching to `const` (when never reassigned) or `let` (when reassigned) enforces lexical block scoping without changing valid behavior.',
      exploitScenario: 'Code quality and scoping defect — not directly a remote security exploit.',
      securityImpacts: [],
      whyDevelopersCare: 'Lexical block scoping eliminates accidental shadowing bugs and clarifies whether bindings mutate.',
      verificationMethod:
        'PRISM AI re-analyzes assignment scopes and verifies the `var` finding disappears without new errors.',
    };
  }

  if (rule.includes('ERR') || rule.includes('CATCH')) {
    return {
      whatIsWrong: rawDesc || 'An error caught in a `try/catch` block is ignored or discarded silently.',
      whyItMatters:
        'Silent failures mask runtime exceptions, corrupt downstream state, and make production debugging difficult.',
      whyCodeProblematic:
        'An empty catch body (or unreferenced error binding) consumes failures without logging, reporting, or propagating context.',
      whyFixWorks:
        'Logging or explicitly handling/re-throwing the caught error keeps operational failures visible.',
      exploitScenario: 'Reliability defect causing silent error masking.',
      securityImpacts: [],
      whyDevelopersCare: 'Swallowed exceptions hide root causes during incidents and lead to inconsistent state.',
      verificationMethod:
        'PRISM AI re-runs Code Quality exception-handling analysis on the updated file.',
    };
  }

  if (rule.includes('DEBUG') || rule.includes('DEAD')) {
    return {
      whatIsWrong: rawDesc || 'Debug breakpoints, noisy console logs, or unreachable code statements remain in the module.',
      whyItMatters:
        '`debugger` pauses attached runtime sessions, verbose logs clutter stdout, and unreachable statements mislead future readers.',
      whyCodeProblematic:
        'The flagged statement either interrupts normal execution flow or executes after an unconditional terminating statement.',
      whyFixWorks:
        'Removing the dead/debug statement eliminates dead weight and unintended runtime pauses while preserving all reachable logic.',
      exploitScenario: 'Code hygiene and runtime stability defect.',
      securityImpacts: [],
      whyDevelopersCare: 'Clean control flow and removal of leftover debug artifacts keep builds clean and predictable.',
      verificationMethod:
        'PRISM AI re-scans dead/debug statements in the repaired file to confirm removal.',
    };
  }

  return {
    whatIsWrong: rawDesc || finding.title,
    whyItMatters:
      rawImpact && !rawImpact.startsWith('Verified scanned repository')
        ? rawImpact
        : 'Left unresolved, this defect increases reliability risk, maintenance cost, or unexpected runtime behavior.',
    whyCodeProblematic:
      'The highlighted code violates the static analysis preconditions verified across your scanned source tree.',
    whyFixWorks:
      'Applying the targeted minimal correction satisfies rule postconditions while preserving surrounding module behavior.',
    exploitScenario:
      'Impact depends on how callers reach the flagged module; inspect affected inputs and error handling.',
    securityImpacts: [],
    whyDevelopersCare: 'Addressing verified static analysis findings keeps behavior predictable and maintainable.',
    verificationMethod: 'PRISM AI re-runs the responsible deterministic analyzer after repair.',
  };
}

function buildCompatibilityNotes(
  finding: CodeFinding,
  files: CodeProjectFile[],
  matchedAdvisory?: DependencyAdvisory,
): string {
  const isDep =
    finding.agent === 'dependencies' ||
    /^(DEP-|GHSA-|CVE-)/i.test(finding.ruleId || '') ||
    Boolean(finding.packageName || matchedAdvisory?.packageName);
  if (!isDep) {
    return 'Targeted AST/source patch preserves existing imports, exports, and function signatures.';
  }

  const installed = finding.installedVersion || matchedAdvisory?.version;
  const fixed = finding.fixedVersion || matchedAdvisory?.fixedVersion;
  const hasLockfile = files.some((f) =>
    /(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|requirements\.txt)$/i.test(f.path),
  );
  const lockfileNote = hasLockfile
    ? 'A lockfile is present in the workspace: regenerate/refresh the lockfile after updating package.json so transitive resolution stays consistent.'
    : 'No lockfile was detected in the imported snapshot; verify transitive compatibility with `npm install --package-lock-only` or full test runs after updating.';

  if (installed && fixed) {
    const curMajor = Number.parseInt(installed.replace(/^[^0-9]*/, '').split('.')[0] || '', 10);
    const fixMajor = Number.parseInt(fixed.replace(/^[^0-9]*/, '').split('.')[0] || '', 10);
    if (Number.isFinite(curMajor) && Number.isFinite(fixMajor) && fixMajor > curMajor) {
      return `Major version upgrade (${installed} -> ${fixed}) crosses a breaking SemVer boundary (${curMajor}.x -> ${fixMajor}.x) and requires manual review + test verification. ${lockfileNote}`;
    }
    return `Minor/patch upgrade within the ${curMajor}.x SemVer line (${installed} -> ${fixed}) avoids breaking major API changes. ${lockfileNote}`;
  }
  return `Review downstream peer dependencies before upgrading. ${lockfileNote}`;
}

export function buildStructuredFindingExplanation(
  finding: CodeFinding,
  files: CodeProjectFile[],
  readyFix?: CodeFixSuggestion | null,
  advisories?: DependencyAdvisory[],
): StructuredFindingExplanation {
  const file = findWorkspaceFile(files, finding.filePath);
  const language = file?.language || inferLanguageFromPath(finding.filePath);
  const startLine = Math.max(1, finding.startLine || 1);
  const endLine = Math.max(startLine, finding.endLine || startLine);

  const lines = file ? file.content.replace(/\r\n/g, '\n').split('\n') : [];
  let problematicCode = (finding.evidence || finding.snippet || '').trim();
  const contextBefore: Array<{ lineNumber: number; text: string }> = [];
  const contextAfter: Array<{ lineNumber: number; text: string }> = [];

  if (lines.length > 0 && startLine <= lines.length) {
    const sliceEnd = Math.min(lines.length, endLine);
    const sliceText = lines.slice(startLine - 1, sliceEnd).join('\n');
    if (sliceText.trim().length > 0) {
      problematicCode = sliceText;
    }
    if (startLine > 1) {
      contextBefore.push({ lineNumber: startLine - 1, text: lines[startLine - 2] });
    }
    if (sliceEnd < lines.length) {
      contextAfter.push({ lineNumber: sliceEnd + 1, text: lines[sliceEnd] });
    }
  }

  const colSuffix =
    typeof finding.startColumn === 'number' && finding.startColumn > 0
      ? ` (col ${finding.startColumn})`
      : '';
  const lineRange = endLine > startLine ? `${startLine}-${endLine}` : `${startLine}`;
  const locationLabel = `${finding.filePath}:${lineRange}${colSuffix}`;

  const matchedAdvisory = advisories?.find(
    (adv) =>
      (finding.advisoryId && adv.advisoryId === finding.advisoryId) ||
      (finding.packageName &&
        adv.packageName === finding.packageName &&
        (!finding.installedVersion || adv.version === finding.installedVersion)) ||
      (adv.advisoryId && finding.title.includes(adv.advisoryId)),
  );

  const ruleKnowledge = deriveRuleKnowledge(finding, matchedAdvisory);
  const whatChanged: string[] =
    readyFix?.whatChanged && readyFix.whatChanged.length > 0
      ? readyFix.whatChanged
      : readyFix
        ? buildChangeSummaryLines(readyFix.originalSnippet, readyFix.fixedSnippet, readyFix.startLine)
        : [];

  const confidencePct =
    typeof finding.confidenceScore === 'number' && Number.isFinite(finding.confidenceScore)
      ? Math.round(
          finding.confidenceScore > 1
            ? Math.min(100, Math.max(0, finding.confidenceScore))
            : Math.min(100, Math.max(0, finding.confidenceScore * 100)),
        )
      : finding.confidence === 'high'
        ? 90
        : finding.confidence === 'medium'
          ? 72
          : finding.confidence === 'low'
            ? 45
            : null;

  const isSecurityOrDependency =
    finding.agent === 'security' ||
    finding.agent === 'dependencies' ||
    /^(SEC-|DEP-|GHSA-|CVE-)/i.test(finding.ruleId || '') ||
    Boolean(finding.advisoryId || matchedAdvisory);

  const rawTextBlob = `${finding.ruleId} ${finding.title} ${finding.description} ${finding.explanation || ''} ${matchedAdvisory?.summary || ''}`;
  const advisoryId =
    finding.advisoryId ||
    matchedAdvisory?.advisoryId ||
    (extractMatches(rawTextBlob, /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/gi)[0] ?? null);

  const cveIds =
    finding.cveIds && finding.cveIds.length > 0
      ? finding.cveIds
      : matchedAdvisory?.cveIds && matchedAdvisory.cveIds.length > 0
        ? matchedAdvisory.cveIds
        : extractMatches(rawTextBlob, /CVE-\d{4}-\d{4,}/gi);

  let cweIds =
    finding.cweIds && finding.cweIds.length > 0
      ? finding.cweIds
      : matchedAdvisory?.cweIds && matchedAdvisory.cweIds.length > 0
        ? matchedAdvisory.cweIds
        : extractMatches(rawTextBlob, /CWE-\d+/gi);
  if (cweIds.length === 0) {
    for (const [pattern, mappedCwes] of RULE_CWE_DEFAULTS) {
      if (pattern.test(finding.ruleId || '')) {
        cweIds = mappedCwes;
        break;
      }
    }
  }

  const cvssScore =
    typeof finding.cvssScore === 'number'
      ? finding.cvssScore
      : typeof matchedAdvisory?.cvssScore === 'number'
        ? matchedAdvisory.cvssScore
        : null;
  const cvssVersion = finding.cvssVersion || matchedAdvisory?.cvssVersion || (cvssScore !== null ? '3.1' : null);
  const cvssVector = finding.cvssVector || matchedAdvisory?.cvssVector || null;

  const advisoryUrl =
    finding.advisoryUrl ||
    matchedAdvisory?.advisoryUrl ||
    (advisoryId && advisoryId.startsWith('GHSA-')
      ? `https://github.com/advisories/${advisoryId}`
      : advisoryId && /^CVE-/i.test(advisoryId)
        ? `https://osv.dev/vulnerability/${advisoryId}`
        : null);
  const advisorySource = finding.advisorySource || (matchedAdvisory ? matchedAdvisory.ecosystem : null);

  const packageName = finding.packageName || matchedAdvisory?.packageName || null;
  const installedVersion = finding.installedVersion || matchedAdvisory?.version || null;
  const declaredConstraint = finding.declaredConstraint || null;
  const affectedRange = finding.affectedRange || matchedAdvisory?.affectedRange || null;
  const fixedVersion = finding.fixedVersion || matchedAdvisory?.fixedVersion || null;
  const dependencyPath =
    Array.isArray(finding.dependencyPath) && finding.dependencyPath.length > 0
      ? finding.dependencyPath.join(' -> ')
      : null;
  const lockfilePath = finding.lockfilePath || null;

  const effectiveSeverity = matchedAdvisory?.severity || finding.severity;
  const severityLabel: StructuredFindingExplanation['severityLabel'] =
    effectiveSeverity === 'critical'
      ? 'Critical'
      : effectiveSeverity === 'high'
        ? 'High'
        : effectiveSeverity === 'medium'
          ? isSecurityOrDependency && (advisoryId || cvssScore !== null)
            ? 'Moderate'
            : 'Medium'
          : 'Low';

  const repairClass = classifyFindingForRepair(finding, files, advisories);
  const isAutomationSafe = repairClass.eligibility === 'auto_fixable';
  const repairEligibilityLabel = isAutomationSafe
    ? 'Safe for deterministic automated repair (human approval still required)'
    : `Manual review required — ${repairClass.reason}`;

  return {
    title: finding.title,
    whatIsWrong: ruleKnowledge.whatIsWrong,
    whyItMatters: ruleKnowledge.whyItMatters,
    locationLabel,
    language,
    problematicCode: problematicCode || '(source snippet unavailable)',
    problematicCodeStartLine: startLine,
    whyCodeProblematic: ruleKnowledge.whyCodeProblematic,
    recommendedSolution: finding.recommendation,
    fixedCode: readyFix ? readyFix.fixedSnippet : null,
    hasGeneratedPatch: Boolean(readyFix),
    whyFixWorks: readyFix?.whyFixWorks || ruleKnowledge.whyFixWorks,
    whatChanged,
    severity: effectiveSeverity,
    severityLabel,
    confidencePct,
    contextBefore,
    contextAfter,
    isSecurityOrDependency,
    advisoryId,
    advisorySource,
    advisoryUrl,
    cveIds,
    cweIds,
    cvssScore,
    cvssVersion,
    cvssVector,
    packageName,
    installedVersion,
    declaredConstraint,
    affectedRange,
    fixedVersion,
    dependencyPath,
    lockfilePath,
    exploitScenario: ruleKnowledge.exploitScenario,
    securityImpacts: ruleKnowledge.securityImpacts,
    whyDevelopersCare: ruleKnowledge.whyDevelopersCare,
    compatibilityNotes: buildCompatibilityNotes(finding, files, matchedAdvisory),
    verificationMethod: ruleKnowledge.verificationMethod,
    isAutomationSafe,
    repairEligibilityLabel,
  };
}

export function buildChangeSummaryLines(
  originalSnippet: string,
  fixedSnippet: string,
  startLine: number,
): string[] {
  const diff = computeLineDiff(originalSnippet, fixedSnippet, startLine);
  const summary: string[] = [];
  for (const row of diff) {
    if (row.kind === 'removed') {
      summary.push(`Line ${row.oldLine}: removed \`${row.text.trim().slice(0, 80)}\``);
    } else if (row.kind === 'added') {
      summary.push(`Line ${row.newLine}: added \`${row.text.trim().slice(0, 80)}\``);
    }
    if (summary.length >= 6) break;
  }
  return summary;
}

/**
 * Computes a minimal LCS line-by-line diff preserving unchanged neutral lines
 * and exact before/after line numbers on both gutters.
 */
export function computeLineDiff(
  originalSnippet: string,
  fixedSnippet: string,
  startLine = 1,
): UnifiedDiffRow[] {
  const a = originalSnippet.replace(/\r\n/g, '\n').split('\n');
  const b = fixedSnippet.replace(/\r\n/g, '\n').split('\n');

  // Guard LCS matrix size on unexpectedly huge snippets
  if (a.length * b.length > 25_000) {
    return [
      ...a.map((text, idx) => ({
        kind: 'removed' as const,
        oldLine: startLine + idx,
        newLine: null,
        text,
      })),
      ...b.map((text, idx) => ({
        kind: 'added' as const,
        oldLine: null,
        newLine: startLine + idx,
        text,
      })),
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] =
        a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const rows: UnifiedDiffRow[] = [];
  let i = 0;
  let j = 0;
  let oldLn = startLine;
  let newLn = startLine;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      rows.push({ kind: 'context', oldLine: oldLn, newLine: newLn, text: a[i] });
      i += 1;
      j += 1;
      oldLn += 1;
      newLn += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ kind: 'removed', oldLine: oldLn, newLine: null, text: a[i] });
      i += 1;
      oldLn += 1;
    } else {
      rows.push({ kind: 'added', oldLine: null, newLine: newLn, text: b[j] });
      j += 1;
      newLn += 1;
    }
  }
  while (i < m) {
    rows.push({ kind: 'removed', oldLine: oldLn, newLine: null, text: a[i] });
    i += 1;
    oldLn += 1;
  }
  while (j < n) {
    rows.push({ kind: 'added', oldLine: null, newLine: newLn, text: b[j] });
    j += 1;
    newLn += 1;
  }

  return rows;
}

export function buildSplitDiffRows(unifiedRows: UnifiedDiffRow[]): SplitDiffRow[] {
  const out: SplitDiffRow[] = [];
  let idx = 0;
  while (idx < unifiedRows.length) {
    const cur = unifiedRows[idx];
    if (cur.kind === 'context') {
      out.push({
        left: { kind: 'context', line: cur.oldLine, text: cur.text },
        right: { kind: 'context', line: cur.newLine, text: cur.text },
      });
      idx += 1;
      continue;
    }

    const removedBlock: UnifiedDiffRow[] = [];
    const addedBlock: UnifiedDiffRow[] = [];
    while (idx < unifiedRows.length && unifiedRows[idx].kind === 'removed') {
      removedBlock.push(unifiedRows[idx]);
      idx += 1;
    }
    while (idx < unifiedRows.length && unifiedRows[idx].kind === 'added') {
      addedBlock.push(unifiedRows[idx]);
      idx += 1;
    }

    const maxLen = Math.max(removedBlock.length, addedBlock.length);
    for (let k = 0; k < maxLen; k += 1) {
      const r = removedBlock[k];
      const a = addedBlock[k];
      out.push({
        left: r
          ? { kind: 'removed', line: r.oldLine, text: r.text }
          : { kind: 'empty', line: null, text: '' },
        right: a
          ? { kind: 'added', line: a.newLine, text: a.text }
          : { kind: 'empty', line: null, text: '' },
      });
    }
  }
  return out;
}

export function formatDetailedRepairStatusLabel(
  outcome: RepairVerificationOutcome,
  eligibility?: 'auto_fixable' | 'manual_review',
  eligibilityReason?: string,
): string {
  switch (outcome) {
    case 'verified_fixed':
      return 'Fixed and verified';
    case 'applied_not_verified':
      return 'Fixed, but verification incomplete';
    case 'failed':
      return 'Repair failed';
    case 'manual_review_required':
      if (
        eligibility === 'manual_review' &&
        eligibilityReason &&
        /unsupported|no deterministic|outside supported|not auto-repairable/i.test(eligibilityReason)
      ) {
        return 'Not eligible for automatic repair';
      }
      return 'Manual intervention required';
    case 'conflict':
      return 'Patch conflict — manual resolution';
    default:
      return eligibility === 'manual_review'
        ? eligibilityReason && /unsupported|no deterministic/i.test(eligibilityReason)
          ? 'Not eligible for automatic repair'
          : 'Manual intervention required'
        : 'Awaiting repair';
  }
}
