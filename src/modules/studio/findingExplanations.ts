import type {
  CodeFinding,
  CodeFixSuggestion,
  CodeProjectFile,
  RepairVerificationOutcome,
} from '../../types/contracts';
import { findWorkspaceFile } from './repairUtils';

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
  confidencePct: number | null;
  contextBefore: Array<{ lineNumber: number; text: string }>;
  contextAfter: Array<{ lineNumber: number; text: string }>;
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

function deriveRuleKnowledge(finding: CodeFinding): {
  whatIsWrong: string;
  whyItMatters: string;
  whyCodeProblematic: string;
  whyFixWorks: string;
} {
  const rule = (finding.ruleId || '').toUpperCase();
  const rawDesc = cleanPlainEnglishText(finding.explanation || finding.description);
  const rawImpact = cleanPlainEnglishText(finding.impact);

  if (rule.includes('SECRET')) {
    return {
      whatIsWrong: rawDesc || 'A hardcoded credential, token, or API secret appears directly in source code.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'Anyone with read access to the repository, build artifacts, or browser bundle can extract and misuse this secret.',
      whyCodeProblematic:
        'Embedding secret literals in code binds sensitive credentials to version control history instead of runtime configuration.',
      whyFixWorks:
        'Reading the credential from `process.env` removes the literal secret from source code while allowing secure rotation per environment.',
    };
  }

  if (rule.includes('SQLI')) {
    return {
      whatIsWrong: rawDesc || 'Dynamic user input is concatenated or interpolated directly into a SQL query string.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'An attacker can manipulate query structure via input strings to read unauthorized rows, bypass auth, or mutate database state.',
      whyCodeProblematic:
        'SQL engines parse the concatenated string as executable SQL syntax rather than treating user input strictly as data.',
      whyFixWorks:
        'Parameterized placeholders bind user values out-of-band so the database query planner treats input strictly as literal data, blocking injection.',
    };
  }

  if (rule.includes('TLS') || rule.includes('CRYPTO')) {
    return {
      whatIsWrong: rawDesc || 'Weak cryptographic primitive or disabled TLS certificate verification was detected.',
      whyItMatters:
        rawImpact && !rawImpact.startsWith('Verified ')
          ? rawImpact
          : 'Disabled certificate validation permits man-in-the-middle interception; weak hashes make collisions or brute-force cracking easier.',
      whyCodeProblematic:
        'Bypassing strict TLS verification or using outdated algorithms breaks transport confidentiality and integrity guarantees.',
      whyFixWorks:
        'Enforcing `rejectUnauthorized: true` (or modern cryptographic primitives) restores certificate chain verification and security guarantees.',
    };
  }

  if (rule.includes('XSS') || rule.includes('CMDI') || rule.includes('TRAV') || rule.includes('EVAL')) {
    return {
      whatIsWrong: rawDesc || 'Untrusted input flows into an unsafe execution, HTML injection, or filesystem sink.',
      whyItMatters:
        'Attackers can trigger arbitrary code execution, client-side script execution (XSS), or unauthorized file reads/writes outside the base directory.',
      whyCodeProblematic:
        'Input reaches a privileged sink without verified neutralization, safe DOM text APIs, or canonical root-path containment checks.',
      whyFixWorks:
        'Replacing unsafe sinks with bounded safe APIs (`textContent`, validated commands, or canonical path containment) blocks attacker payload escape.',
    };
  }

  if (rule.includes('PERF') || rule.includes('ASYNC') || rule.includes('NEST') || rule.includes('COMPLEX')) {
    return {
      whatIsWrong:
        rawDesc || 'Operations perform redundant work, block sequentially, or nest loops tightly in hot execution paths.',
      whyItMatters:
        'Latency grows rapidly with input size or network calls wait one after another instead of running concurrently, degrading throughput.',
      whyCodeProblematic:
        'Independent awaited promises run in series or inner work repeats O(n^2) times / allocates unnecessary work inside each iteration.',
      whyFixWorks:
        'Running independent async operations concurrently with `Promise.all(...)` or hoisting invariant work outside the loop reduces total execution time.',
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
        'Logging or explicitly propagating the caught error ensures failures remain visible to developers and monitoring tools.',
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
    };
  }

  if (rule.startsWith('DEP-') || rule.startsWith('GHSA-') || rule.startsWith('CVE-') || finding.agent === 'dependencies') {
    return {
      whatIsWrong: rawDesc || 'A project dependency constraint or resolved package version has a known advisory or configuration risk.',
      whyItMatters:
        'Vulnerable or mismatched packages expose the application build and runtime to documented third-party exploits or non-reproducible installs.',
      whyCodeProblematic:
        'The manifest pin/constraint permits installing an affected version range instead of a verified patched release.',
      whyFixWorks:
        'Updating the manifest constraint to the verified patched minimum version resolves the advisory while preserving SemVer compatibility.',
    };
  }

  return {
    whatIsWrong: rawDesc || finding.title,
    whyItMatters:
      rawImpact && !rawImpact.startsWith('Verified scanned repository')
        ? rawImpact
        : 'Left unresolved, this defect increases reliability risk, maintenance cost, or unexpected runtime behavior.',
    whyCodeProblematic:
      'The highlighted expression violates the rule preconditions checked across your scanned source tree.',
    whyFixWorks:
      'Applying the targeted minimal correction satisfies the rule postcondition while preserving surrounding module behavior.',
  };
}

export function buildStructuredFindingExplanation(
  finding: CodeFinding,
  files: CodeProjectFile[],
  readyFix?: CodeFixSuggestion | null,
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
  const lineRange = endLine > startLine ? `${startLine}–${endLine}` : `${startLine}`;
  const locationLabel = `${finding.filePath}:${lineRange}${colSuffix}`;

  const ruleKnowledge = deriveRuleKnowledge(finding);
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
    severity: finding.severity,
    confidencePct,
    contextBefore,
    contextAfter,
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
