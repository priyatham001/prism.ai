import type {
  ImportedFileEntry,
  ReviewAgentId,
  ReviewSeverity,
} from '../src/types/contracts.ts';

export interface StaticCandidateFinding {
  agent: ReviewAgentId;
  ruleId: string;
  category: string;
  title: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  evidence: string;
  explanation: string;
  severity: ReviewSeverity;
  confidence: number;
  suggestedFix: string;
  proposedPatch?: string;
}

interface RegexRule {
  agent: ReviewAgentId;
  ruleId: string;
  category: string;
  title: string;
  severity: ReviewSeverity;
  confidence: number;
  pattern: RegExp;
  languages?: string[];
  excludeFiles?: RegExp;
  redactMatch?: boolean;
  explanation: string;
  suggestedFix: string;
}

const REGEX_RULES: RegexRule[] = [
  // ---------------------------- SECURITY AGENT ----------------------------
  {
    agent: 'security',
    ruleId: 'SEC-001',
    category: 'Exposed Credentials',
    title: 'Potential hardcoded API key, token, or private key literal',
    severity: 'critical',
    confidence: 0.94,
    pattern:
      /(?:AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|sk-[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/,
    redactMatch: true,
    explanation:
      'A secret token or private key pattern appears verbatim in source code, which risks credential leakage across repositories and client bundles.',
    suggestedFix:
      'Move secrets to server-side environment variables and revoke/rotate the exposed credential immediately.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-002',
    category: 'Credential Handling',
    title: 'Hardcoded password or secret assignment detected',
    severity: 'high',
    confidence: 0.82,
    pattern:
      /\b(?:password|passwd|apiSecret|clientSecret|jwtSecret|dbPassword)\s*[:=]\s*['"`][^'"`\s]{6,}['"`]/i,
    excludeFiles: /(?:\.test\.|\.spec\.|mock|fixture|example)/i,
    redactMatch: true,
    explanation:
      'Hardcoding non-empty passwords or signing secrets in source files violates secret management best practices.',
    suggestedFix:
      'Read secrets from process.env at runtime on the server and keep only placeholder names in config templates.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-003',
    category: 'Command Injection',
    title: 'Dynamic command or shell execution pattern',
    severity: 'critical',
    confidence: 0.89,
    pattern:
      /\b(?:execSync|exec|os\.system|subprocess\.(?:run|Popen|call))\s*\([^)]*(?:\$\{|\+|f['"]|shell\s*[:=]\s*true)/i,
    explanation:
      'Constructing shell commands with interpolated input or `shell: true` allows attackers to inject arbitrary OS commands.',
    suggestedFix:
      'Use parameterized argument arrays with `execFile`/`spawn` (`shell: false`) or strict allowlists instead of shell strings.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-004',
    category: 'SQL Injection',
    title: 'String-interpolated SQL query construction',
    severity: 'critical',
    confidence: 0.87,
    pattern:
      /(?:\.(?:query|execute|raw)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)|(?:`[^`]*(?:SELECT\b[^;\n]+\bFROM|INSERT\s+INTO|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|DELETE\s+FROM)[^`]*\$\{))/i,
    explanation:
      'Interpolating variables directly into SQL query strings enables SQL injection attacks and unauthorized data access.',
    suggestedFix:
      'Use parameterized placeholders ($1, ?) or a query builder / ORM bound parameters.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-005',
    category: 'XSS Vulnerability',
    title: 'Unsafe raw HTML injection sink',
    severity: 'high',
    confidence: 0.86,
    pattern: /(?:dangerouslySetInnerHTML\s*=|\.innerHTML\s*=|\bdocument\.write\s*\()/,
    explanation:
      'Writing unescaped HTML directly into the DOM opens Cross-Site Scripting (XSS) execution vectors if any user data reaches the sink.',
    suggestedFix:
      'Render structured JSX/textContent or sanitize untrusted HTML strictly (e.g. DOMPurify) before mounting.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-006',
    category: 'Code Injection',
    title: 'Dynamic code evaluation (`eval` / `new Function`)',
    severity: 'high',
    confidence: 0.9,
    pattern: /\b(?:eval\s*\(|new\s+Function\s*\()/,
    explanation:
      'Evaluating dynamic strings as executable JavaScript bypasses CSP protections and creates remote code execution risk.',
    suggestedFix:
      'Replace `eval`/`new Function` with safe JSON parsing, explicit lookup maps, or a sandboxed expression evaluator.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-007',
    category: 'Path Traversal',
    title: 'Filesystem read/path construction directly from request input',
    severity: 'high',
    confidence: 0.82,
    pattern:
      /(?:readFile|readFileSync|createReadStream|sendFile|path\.(?:join|resolve))\s*\([^)]*(?:req\.(?:params|query|body)|request\.|url\.searchParams)/,
    explanation:
      'Passing unvalidated request values directly into filesystem paths allows `../` traversal outside the intended directory.',
    suggestedFix:
      'Resolve the path and assert `resolved.startsWith(allowedBaseDir + path.sep)` after rejecting `..` and null bytes.',
  },
  {
    agent: 'security',
    ruleId: 'SEC-008',
    category: 'Weak Cryptography',
    title: 'Insecure legacy hash or non-cryptographic randomness for security',
    severity: 'medium',
    confidence: 0.78,
    pattern: /(?:createHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)|hashlib\.(?:md5|sha1)\()/,
    explanation:
      'MD5 and SHA-1 are collision-vulnerable and unsuitable for password hashing, signatures, or security tokens.',
    suggestedFix:
      'Use SHA-256/SHA-512 for integrity digests and scrypt/argon2/bcrypt for password derivation.',
  },

  // -------------------------- PERFORMANCE AGENT ---------------------------
  {
    agent: 'performance',
    ruleId: 'PERF-001',
    category: 'Blocking I/O',
    title: 'Synchronous filesystem or crypto call may block event loop',
    severity: 'high',
    confidence: 0.85,
    pattern: /\b(?:fs\.)?(?:readFileSync|writeFileSync|readdirSync|statSync|pbkdf2Sync|scryptSync)\s*\(/,
    explanation:
      'Synchronous I/O or key derivation halts the Node.js event loop and stalls concurrent requests under load.',
    suggestedFix:
      'Prefer async `fs/promises` or async crypto variants outside one-time startup paths.',
  },
  {
    agent: 'performance',
    ruleId: 'PERF-002',
    category: 'Expensive Serialization',
    title: 'Deep clone via `JSON.parse(JSON.stringify(...))`',
    severity: 'medium',
    confidence: 0.82,
    pattern: /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/,
    explanation:
      'Repeated full serialize+parse cloning blocks the main thread and allocates unnecessary intermediate strings/objects.',
    suggestedFix:
      'Use `structuredClone(...)` or targeted immutable shallow updates.',
  },
  {
    agent: 'performance',
    ruleId: 'PERF-003',
    category: 'Query Efficiency',
    title: 'Unbounded SQL `SELECT *` query detected',
    severity: 'medium',
    confidence: 0.77,
    pattern: /\bSELECT\s+\*\s+FROM\b(?![^;\n]*\bLIMIT\b)/i,
    explanation:
      'Fetching all columns without explicit projection or `LIMIT` increases database I/O, network payload, and memory pressure.',
    suggestedFix:
      'Select only required columns explicitly and apply `LIMIT` / cursor pagination.',
  },
  {
    agent: 'performance',
    ruleId: 'PERF-004',
    category: 'Rendering / Layout',
    title: 'DOM layout measurement inside UI/animation code (`getBoundingClientRect` / `offsetWidth`)',
    severity: 'medium',
    confidence: 0.74,
    pattern: /\b(?:getBoundingClientRect|getComputedStyle|offsetWidth|offsetHeight|scrollHeight)\b/,
    explanation:
      'Interleaving layout reads with style writes in render/animation callbacks causes forced synchronous reflows and frame drops.',
    suggestedFix:
      'Cache element geometry on mount and update only in debounced `resize` observers or ResizeObserver.',
  },

  // -------------------------- CODE QUALITY AGENT --------------------------
  {
    agent: 'quality',
    ruleId: 'QUAL-001',
    category: 'Error Handling',
    title: 'Silent empty `catch` block swallows runtime exceptions',
    severity: 'medium',
    confidence: 0.88,
    pattern: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/,
    explanation:
      'Swallowing exceptions silently hides bugs and makes failures impossible to diagnose in production.',
    suggestedFix:
      'Log actionable context, handle the expected error explicitly, or rethrow if recovery is unsafe.',
  },
  {
    agent: 'quality',
    ruleId: 'QUAL-002',
    category: 'Type Safety',
    title: 'Explicit `any` type weakens compile-time safety',
    severity: 'medium',
    confidence: 0.76,
    languages: ['typescript'],
    pattern: /(?:[:<]\s*any\b|\bas\s+any\b)/,
    explanation:
      'Using `any` disables TypeScript checks around the expression and lets shape mismatches pass silently into runtime.',
    suggestedFix:
      'Replace `any` with `unknown` + type narrowing or a concrete shared interface.',
  },
  {
    agent: 'quality',
    ruleId: 'QUAL-003',
    category: 'Code Hygiene',
    title: 'Leftover `console.log` debug call or `var` declaration',
    severity: 'low',
    confidence: 0.75,
    pattern: /(?:\bconsole\.log\s*\(|\bvar\s+[A-Za-z_$])/,
    explanation:
      'Debug logging and function-scoped `var` clutter production output or risk subtle hoisting bugs.',
    suggestedFix:
      'Use `const`/`let` cleanly and remove leftover `console.log` debugging or replace with structured logging.',
  },
  {
    agent: 'quality',
    ruleId: 'QUAL-004',
    category: 'Maintainability',
    title: 'Loose equality (`==` / `!=`) instead of strict equality',
    severity: 'low',
    confidence: 0.78,
    languages: ['typescript', 'javascript'],
    pattern: /[^=!><](?:==|!=)[^=]/,
    explanation:
      'Abstract equality performs implicit type coercion, which often causes surprising truthy/string comparisons.',
    suggestedFix:
      'Use strict `===` or `!==` comparisons (except explicit `== null` when intentionally checking both null and undefined).',
  },
];

function redactSecretSnippet(line: string): string {
  return line.replace(
    /(AIza|ghp_|github_pat_|sk-)([A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g,
    '$1$2***REDACTED***',
  );
}

/**
 * Multi-line & structural static inspection across Security, Performance, and Code Quality.
 */
export function runStaticAnalyzers(
  files: ImportedFileEntry[],
  agentFilter?: ReviewAgentId,
): StaticCandidateFinding[] {
  const results: StaticCandidateFinding[] = [];

  for (const file of files) {
    const lines = file.content.split('\n');
    const isCodeLang = ['typescript', 'javascript', 'python', 'go', 'java', 'php', 'ruby', 'csharp', 'cpp', 'sql'].includes(
      file.language,
    );

    // 1. Line-by-line regex rules
    for (let idx = 0; idx < lines.length; idx++) {
      const rawLine = lines[idx];
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
        continue;
      }

      for (const rule of REGEX_RULES) {
        if (agentFilter && rule.agent !== agentFilter) continue;
        if (rule.languages && !rule.languages.includes(file.language)) continue;
        if (rule.excludeFiles && rule.excludeFiles.test(file.path)) continue;

        if (rule.pattern.test(rawLine)) {
          // Ignore explicit `== null` / `!= null` idiom for QUAL-004
          if (rule.ruleId === 'QUAL-004' && /(?:==|!=)\s*null\b/.test(rawLine)) continue;
          // Ignore TypeScript `declare global { var __... }` singletons for QUAL-003
          if (rule.ruleId === 'QUAL-003' && /^\s*(?:declare\s+)?var\s+__[A-Za-z0-9_]+\s*:/.test(rawLine)) continue;
          const evidenceLine = rule.redactMatch ? redactSecretSnippet(trimmed) : trimmed;
          results.push({
            agent: rule.agent,
            ruleId: rule.ruleId,
            category: rule.category,
            title: rule.title,
            file: file.path,
            lineStart: idx + 1,
            lineEnd: idx + 1,
            evidence: evidenceLine.slice(0, 220),
            explanation: rule.explanation,
            severity: rule.severity,
            confidence: rule.confidence,
            suggestedFix: rule.suggestedFix,
          });
        }
      }
    }

    if (!isCodeLang) continue;

    // 2. Structural Performance check: nested loops & await-inside-loop
    if (!agentFilter || agentFilter === 'performance') {
      const loopHeaderRe = /^\s*(?:for\s*\(|while\s*\(|[A-Za-z0-9_$.]+\.(?:forEach|map|filter)\s*\()/;
      let braceDepth = 0;
      const loopDepthStack: number[] = [];

      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;

        if (loopHeaderRe.test(line)) {
          if (loopDepthStack.length >= 1) {
            results.push({
              agent: 'performance',
              ruleId: 'PERF-005',
              category: 'Algorithmic Complexity',
              title: 'Nested iteration loop may degrade to quadratic time',
              file: file.path,
              lineStart: idx + 1,
              lineEnd: Math.min(lines.length, idx + 4),
              evidence: line.trim().slice(0, 220),
              explanation:
                'An inner loop or `.forEach`/`.map` inside an outer loop scales quadratically O(n*m) as input collections grow.',
              severity: 'medium',
              confidence: 0.78,
              suggestedFix:
                'Pre-index the inner lookup array into a `Map` or `Set` to reduce lookup complexity to O(n + m).',
            });
          }
          loopDepthStack.push(braceDepth + Math.max(1, opens));
        } else if (loopDepthStack.length > 0 && /\bawait\s+[^;]*(?:fetch|axios|query|find|select|get|post)\b/i.test(line)) {
          results.push({
            agent: 'performance',
            ruleId: 'PERF-006',
            category: 'Sequential Network / DB I/O',
            title: 'Awaited I/O call inside loop causes N+1 latency',
            file: file.path,
            lineStart: idx + 1,
            lineEnd: idx + 1,
            evidence: line.trim().slice(0, 220),
            explanation:
              'Awaiting network or database calls sequentially inside a loop multiplies total response time by item count.',
            severity: 'high',
            confidence: 0.84,
            suggestedFix:
              'Batch items into a single query or execute bounded concurrent batches with `Promise.all`.',
          });
        }

        braceDepth += opens - closes;
        while (loopDepthStack.length > 0 && braceDepth < loopDepthStack[loopDepthStack.length - 1]) {
          loopDepthStack.pop();
        }
      }
    }

    // 3. Structural Code Quality checks: oversized function (>85 lines) & deep nesting + duplicate 4-line blocks
    if (!agentFilter || agentFilter === 'quality') {
      const fnStartRe = /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)|(?:const|let)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>\s*\{/;
      let activeFn: { name: string; startLine: number; braceFloor: number } | null = null;
      let depth = 0;

      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;
        const m = fnStartRe.exec(line);
        if (m && !activeFn && opens > 0) {
          activeFn = {
            name: m[1] || m[2] || 'anonymous',
            startLine: idx + 1,
            braceFloor: depth,
          };
        }

        depth += opens - closes;
        if (activeFn && depth <= activeFn.braceFloor) {
          const span = idx + 1 - activeFn.startLine;
          if (span > 85) {
            results.push({
              agent: 'quality',
              ruleId: 'QUAL-005',
              category: 'Function Complexity',
              title: `Oversized function \`${activeFn.name}\` (${span} lines)`,
              file: file.path,
              lineStart: activeFn.startLine,
              lineEnd: Math.min(lines.length, activeFn.startLine + 6),
              evidence: lines[activeFn.startLine - 1]?.trim().slice(0, 220) || activeFn.name,
              explanation:
                `Function \`${activeFn.name}\` spans ${span} lines, making control flow harder to test, review, and maintain.`,
              severity: span > 150 ? 'high' : 'medium',
              confidence: 0.81,
              suggestedFix:
                'Decompose into cohesive single-purpose helpers with early returns.',
            });
          }
          activeFn = null;
        }
      }

      // Normalized 4-line duplicate logic detection within file
      const windowHashes = new Map<string, number>();
      const normLines = lines.map((l) => l.trim().replace(/\s+/g, ' '));
      for (let idx = 0; idx <= normLines.length - 4; idx++) {
        const chunk = normLines.slice(idx, idx + 4);
        if (chunk.some((c) => c.length < 14 || c.startsWith('import ') || c === '{' || c === '}')) {
          continue;
        }
        const key = chunk.join('\n');
        const firstLine = windowHashes.get(key);
        if (firstLine !== undefined && idx + 1 - firstLine >= 5) {
          results.push({
            agent: 'quality',
            ruleId: 'QUAL-006',
            category: 'Duplicate Logic',
            title: 'Repeated 4-line code block detected in file',
            file: file.path,
            lineStart: idx + 1,
            lineEnd: idx + 4,
            evidence: `${lines[idx].trim()} ... (mirrors lines ${firstLine}-${firstLine + 3})`.slice(0, 220),
            explanation:
              `Lines ${idx + 1}-${idx + 4} duplicate the exact logic starting at line ${firstLine}, increasing drift risk when fixing bugs.`,
            severity: 'medium',
            confidence: 0.83,
            suggestedFix:
              'Extract a shared helper function or parameterize a shared loop.',
          });
          // Skip ahead slightly to avoid overlapping duplicate noise
          idx += 3;
        } else if (firstLine === undefined) {
          windowHashes.set(key, idx + 1);
        }
      }
    }
  }

  return results;
}
