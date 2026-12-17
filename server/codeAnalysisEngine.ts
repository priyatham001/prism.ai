import crypto from 'node:crypto';
import {
  AiServiceError,
  PRISM_AI_MODEL,
  createAiRequestId,
  generatePrismReply,
  getConfiguredApiKey,
  logAiDiagnostic,
} from './aiService.ts';

export type CodeFindingAgent = 'security' | 'performance' | 'quality' | 'dependencies';
export type CodeFindingSeverity = 'critical' | 'high' | 'medium' | 'low';
export type CodeFindingConfidence = 'high' | 'medium' | 'low';

export interface CodeInputFile {
  path: string;
  content: string;
  changed?: boolean;
}

export interface CodeFinding {
  id: string;
  agent: CodeFindingAgent;
  tool: string;
  ruleId: string;
  title: string;
  description: string;
  severity: CodeFindingSeverity;
  confidence: CodeFindingConfidence;
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  recommendation: string;
}

export interface DependencyAdvisory {
  packageName: string;
  version: string;
  ecosystem: string;
  severity: CodeFindingSeverity;
  advisoryId: string;
  summary: string;
  fixedVersion?: string;
}

export interface CodeReviewReport {
  scanId: string;
  analyzedAt: string;
  durationMs: number;
  sourceLabel: string;
  filesScanned: number;
  changedFilesPrioritized: number;
  cacheHits: number;
  summaryCounts: Record<CodeFindingSeverity, number>;
  byAgent: Record<CodeFindingAgent, number>;
  findings: CodeFinding[];
  dependencyAdvisories: DependencyAdvisory[];
  aiSummary?: string;
  aiPriorities?: string[];
  dependencyCheckStatus: 'checked' | 'skipped' | 'unavailable';
}

export interface GitHubImportResult {
  files: Array<{
    path: string;
    name: string;
    content: string;
    language: string;
    size: number;
    sha256: string;
    changed: boolean;
  }>;
  metadata: {
    owner: string;
    repo: string;
    branch: string;
    pullNumber?: number;
    sourceUrl: string;
    totalFilesFound: number;
    importedFilesCount: number;
    changedFilesCount: number;
    truncated: boolean;
  };
}

const RULE_ENGINE_VERSION = '2026-12-v1';
const MAX_ANALYZE_FILES = 75;
const MAX_FILE_CHARS = 90_000;
const MAX_TOTAL_CHARS = 1_800_000;
const MAX_CACHE_ENTRIES = 600;
const MAX_GITHUB_FILES = 60;
const MAX_GITHUB_TOTAL_BYTES = 1_500_000;

interface CachedFileAnalysis {
  findings: CodeFinding[];
  cachedAt: number;
}

// Bounded SHA-256 content-hash cache to avoid re-scanning unchanged files
const fileAnalysisCache = new Map<string, CachedFileAnalysis>();

function setCacheEntry(cacheKey: string, findings: CodeFinding[]): void {
  if (fileAnalysisCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = fileAnalysisCache.keys().next().value;
    if (firstKey) fileAnalysisCache.delete(firstKey);
  }
  fileAnalysisCache.set(cacheKey, { findings, cachedAt: Date.now() });
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function inferLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'bash';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('dockerfile')) return 'dockerfile';
  return 'text';
}

function isSupportedCodePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  if (
    normalized.includes('node_modules/') ||
    normalized.includes('/dist/') ||
    normalized.startsWith('dist/') ||
    normalized.includes('/build/') ||
    normalized.startsWith('build/') ||
    normalized.includes('/.git/') ||
    normalized.startsWith('.git/') ||
    normalized.includes('/.next/') ||
    normalized.includes('__pycache__/') ||
    normalized.includes('/vendor/')
  ) {
    return false;
  }
  const base = normalized.split('/').pop() || '';
  if (
    base === 'package-lock.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    normalized.endsWith('.min.js') ||
    normalized.endsWith('.min.css') ||
    normalized.endsWith('.map')
  ) {
    return false;
  }
  return (
    /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|sql|json|yaml|yml|html|htm|css|scss|sh|env\.example|toml|txt|md)$/i.test(
      base,
    ) ||
    base === 'dockerfile' ||
    base === 'requirements.txt'
  );
}

function shannonEntropy(str: string): number {
  if (!str) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function maskSecretLine(line: string): string {
  return line.replace(
    /(['"`])([A-Za-z0-9_/+=-]{12,})\1/g,
    (_m, quote: string, val: string) =>
      `${quote}${val.slice(0, 4)}${'•'.repeat(Math.min(10, Math.max(4, val.length - 8)))}${val.slice(-4)}${quote}`,
  );
}

function isLikelyCommentLine(trimmed: string, lang: string): boolean {
  if (!trimmed) return true;
  if (lang === 'python' || lang === 'bash' || lang === 'yaml') {
    return trimmed.startsWith('#');
  }
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('* ') ||
    trimmed === '*' ||
    trimmed === '*/'
  );
}

function makeFinding(params: Omit<CodeFinding, 'id'>): CodeFinding {
  const hash = crypto
    .createHash('sha1')
    .update(`${params.filePath}:${params.startLine}:${params.ruleId}:${params.title}`)
    .digest('hex')
    .slice(0, 10);
  return {
    id: `fnd_${hash}`,
    ...params,
  };
}

interface LineRule {
  ruleId: string;
  agent: 'security' | 'performance' | 'quality';
  tool: string;
  title: string;
  description: string;
  severity: CodeFindingSeverity;
  confidence: CodeFindingConfidence;
  pattern: RegExp;
  languages?: string[];
  excludePattern?: RegExp;
  recommendation: string;
  skipComments?: boolean;
}

const SECURITY_SAST_RULES: LineRule[] = [
  {
    ruleId: 'SEC-SQLI-001',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Potential SQL injection via dynamic string interpolation',
    description:
      'Constructing SQL queries with template interpolation or string concatenation allows attackers to alter query logic.',
    severity: 'critical',
    confidence: 'high',
    pattern:
      /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b.*(\$\{[^}]+\}|\+\s*(req\.|params\.|query\.|body\.|input|user))/i,
    recommendation:
      'Use parameterized queries or prepared statements (e.g. $1 placeholders or ORM query builders) instead of interpolating variables.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-CMD-002',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Command execution with dynamic input or shell enabled',
    description:
      'Passing unsanitized input to shell-enabled process execution enables arbitrary OS command execution.',
    severity: 'critical',
    confidence: 'high',
    pattern:
      /\b(execSync|exec|execFile)\s*\(.*(\$\{|req\.|params\.|query\.|body\.|\+)|(\bspawnSync|\bspawn|subprocess\.\w+)\s*\([^)]*shell\s*[:=]\s*(true|True)|\bos\.system\s*\(/,
    recommendation:
      'Pass static argument arrays with shell: false, validate inputs against strict allowlists, or avoid shelling out altogether.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-EVAL-003',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Unsafe dynamic code evaluation or deserialization',
    description:
      'Evaluating strings as executable code or loading untrusted serialized objects can lead to remote code execution.',
    severity: 'critical',
    confidence: 'high',
    pattern: /\b(eval|new\s+Function|pickle\.loads|marshal\.loads)\s*\(/,
    excludePattern: /\/\/\s*safe|test/i,
    recommendation:
      'Replace eval/new Function with structured JSON parsing or explicit dispatch maps; use yaml.safe_load / JSON instead of pickle.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-XSS-004',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Potential Cross-Site Scripting (XSS) HTML sink',
    description:
      'Writing unescaped HTML directly into DOM sinks exposes users to script injection.',
    severity: 'high',
    confidence: 'high',
    pattern: /(dangerouslySetInnerHTML\s*=|\.innerHTML\s*=|\.outerHTML\s*=|document\.write\s*\(|v-html\s*=)/,
    recommendation:
      'Render plain text via framework bindings or sanitize untrusted markup with a strict HTML sanitizer (e.g. DOMPurify) first.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-PATH-005',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Potential path traversal via unvalidated file path input',
    description:
      'Joining or reading file paths from request inputs without canonical root verification can leak sensitive server files.',
    severity: 'high',
    confidence: 'medium',
    pattern:
      /\b(readFile|readFileSync|writeFile|writeFileSync|createReadStream|sendFile|path\.join|path\.resolve)\s*\([^)]*(req\.(query|params|body)|filePath|userPath|filename)/,
    recommendation:
      'Resolve paths with path.resolve(baseDir, untrustedName) and verify resolved.startsWith(path.resolve(baseDir) + path.sep).',
    skipComments: true,
  },
  {
    ruleId: 'SEC-SSRF-006',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Potential Server-Side Request Forgery (SSRF)',
    description:
      'Issuing outbound HTTP requests using a URL controlled by request parameters can expose internal metadata or private endpoints.',
    severity: 'high',
    confidence: 'medium',
    pattern: /\b(fetch|axios\.(get|post|request)|http\.get|https\.get)\s*\(\s*(req\.(query|body|params)|url\b)/,
    recommendation:
      'Validate target URLs against an explicit host/protocol allowlist and block loopback/private IP ranges.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-TLS-007',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'TLS certificate validation disabled',
    description:
      'Disabling TLS verification allows man-in-the-middle attackers to intercept or tamper with encrypted traffic.',
    severity: 'high',
    confidence: 'high',
    pattern: /(rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]0['"]|verify\s*=\s*False\b)/,
    recommendation:
      'Keep TLS verification enabled and configure valid CA certificates instead of bypassing verification.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-CORS-008',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Overly permissive wildcard CORS configuration',
    description:
      'Allowing wildcard origins alongside credentials or authentication headers weakens cross-origin isolation.',
    severity: 'medium',
    confidence: 'high',
    pattern: /(Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*['"]|origin\s*:\s*['"]\*['"]\s*,\s*credentials\s*:\s*true)/,
    recommendation:
      'Restrict Access-Control-Allow-Origin to an explicit allowlist of trusted origins.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-CRYPTO-009',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Weak cryptographic hash algorithm (MD5/SHA-1)',
    description:
      'MD5 and SHA-1 are vulnerable to collision attacks and unsuitable for integrity or credential hashing.',
    severity: 'medium',
    confidence: 'high',
    pattern: /(createHash\s*\(\s*['"](md5|sha1)['"]\s*\)|hashlib\.(md5|sha1)\s*\()/i,
    recommendation:
      'Use SHA-256/SHA-512 for digests or scrypt/Argon2/bcrypt for password hashing.',
    skipComments: true,
  },
  {
    ruleId: 'SEC-RAND-010',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Non-cryptographic Math.random() used in security-sensitive context',
    description:
      'Math.random() is predictable and should not generate tokens, session IDs, API keys, or verification codes.',
    severity: 'medium',
    confidence: 'medium',
    pattern: /(token|secret|session|otp|nonce|apiKey|password|reset).*Math\.random\s*\(|Math\.random\s*\(.*(token|secret|session|otp|nonce|apiKey)/i,
    recommendation:
      'Use crypto.randomBytes(), crypto.randomUUID(), or Web Crypto crypto.getRandomValues().',
    skipComments: true,
  },
  {
    ruleId: 'SEC-PROTO-011',
    agent: 'security',
    tool: 'PRISM SAST (Semgrep Rules)',
    title: 'Potential prototype pollution vector',
    description:
      'Assigning properties using untrusted keys like __proto__ or constructor can mutate built-in object prototypes.',
    severity: 'high',
    confidence: 'medium',
    pattern: /(__proto__|\[['"]?constructor['"]?\]\s*\[)/,
    recommendation:
      'Guard dynamic object keys against "__proto__", "constructor", and "prototype", or use Map instead of plain objects.',
    skipComments: true,
  },
];

const PERFORMANCE_RULES: LineRule[] = [
  {
    ruleId: 'PERF-SYNC-IO-001',
    agent: 'performance',
    tool: 'PRISM Performance Analyzer',
    title: 'Synchronous blocking I/O call on runtime execution path',
    description:
      'Synchronous filesystem or subprocess calls block the Node.js event loop and stall concurrent user requests.',
    severity: 'high',
    confidence: 'high',
    pattern: /\b(readFileSync|writeFileSync|readdirSync|statSync|existsSync|appendFileSync|execSync)\s*\(/,
    excludePattern: /flush|persistToDisk|loadFromDisk|vite\.config|cli/i,
    recommendation:
      'Prefer async non-blocking fs/promises APIs (readFile, writeFile, stat) inside request handlers.',
    skipComments: true,
  },
  {
    ruleId: 'PERF-SQL-STAR-002',
    agent: 'performance',
    tool: 'PRISM Performance Analyzer',
    title: 'Unbounded SELECT * query without explicit column selection or LIMIT',
    description:
      'Fetching all columns without row bounds can cause excessive memory consumption and slow database queries.',
    severity: 'medium',
    confidence: 'medium',
    pattern: /SELECT\s+\*\s+FROM\s+[a-zA-Z0-9_."`]+(?![\s\S]{0,60}\bLIMIT\b)/i,
    recommendation:
      'Select only needed columns and add an explicit LIMIT / pagination clause.',
    skipComments: true,
  },
  {
    ruleId: 'PERF-CLONE-003',
    agent: 'performance',
    tool: 'PRISM Performance Analyzer',
    title: 'Expensive JSON.parse(JSON.stringify(...)) deep clone',
    description:
      'Serializing and reparsing entire objects via JSON is slow and blocks rendering on large state objects.',
    severity: 'medium',
    confidence: 'high',
    pattern: /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/,
    recommendation:
      'Use structuredClone() or shallow immutable updates instead of JSON round-trip cloning.',
    skipComments: true,
  },
  {
    ruleId: 'PERF-NESTED-SCAN-004',
    agent: 'performance',
    tool: 'PRISM Performance Analyzer',
    title: 'Potential O(n²) nested array scan (.find/.includes inside .map/.forEach)',
    description:
      'Linear array lookups inside collection loops degrade quadratically as dataset sizes grow.',
    severity: 'medium',
    confidence: 'medium',
    pattern: /\.(map|forEach|filter)\s*\([^)]*=>[^;]*\.(find|includes|some|indexOf)\s*\(/,
    recommendation:
      'Pre-index the lookup collection in a Set or Map once before iterating for O(1) lookups.',
    skipComments: true,
  },
  {
    ruleId: 'PERF-REDOS-005',
    agent: 'performance',
    tool: 'PRISM Performance Analyzer',
    title: 'Potentially catastrophic nested regex quantifier (ReDoS risk)',
    description:
      'Nested quantifiers like (.+)+ or (a+)* can trigger exponential backtracking on crafted input strings.',
    severity: 'high',
    confidence: 'medium',
    pattern: /\([^)]*[+*][^)]*\)[+*]/,
    excludePattern: /https?:\/\//,
    recommendation:
      'Simplify repeated group quantifiers or bound input length prior to regex evaluation.',
    skipComments: true,
  },
];

const QUALITY_RULES: LineRule[] = [
  {
    ruleId: 'QUAL-CATCH-001',
    agent: 'quality',
    tool: 'PRISM Quality Analyzer',
    title: 'Empty catch block silently swallows errors',
    description:
      'Swallowing exceptions without logging or recovery hides failures and complicates debugging intermittent bugs.',
    severity: 'medium',
    confidence: 'high',
    pattern: /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/,
    recommendation:
      'Handle, recover, or log the failure context explicitly (without logging sensitive secrets).',
    skipComments: true,
  },
  {
    ruleId: 'QUAL-DEBUG-002',
    agent: 'quality',
    tool: 'PRISM Quality Analyzer',
    title: 'Leftover debugger statement in source code',
    description:
      'Active debugger statements pause execution when developer tools are open.',
    severity: 'low',
    confidence: 'high',
    pattern: /^\s*debugger\s*;?\s*$/,
    recommendation: 'Remove debugger statements before shipping to production.',
    skipComments: true,
  },
  {
    ruleId: 'QUAL-TS-ANY-003',
    agent: 'quality',
    tool: 'PRISM Quality Analyzer',
    title: 'Explicit "any" type escape bypasses TypeScript safety',
    description:
      'Using any disables static type checking and can hide runtime property mismatches.',
    severity: 'low',
    confidence: 'medium',
    pattern: /(:\s*any\b|\bas\s+any\b)/,
    languages: ['typescript', 'tsx'],
    recommendation:
      'Replace any with unknown and explicit runtime narrowing or specific interfaces.',
    skipComments: true,
  },
];

interface SecretPattern {
  ruleId: string;
  title: string;
  severity: CodeFindingSeverity;
  confidence: CodeFindingConfidence;
  pattern: RegExp;
  needsEntropyCheck?: boolean;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    ruleId: 'SEC-GITLEAKS-001',
    title: 'Exposed Google / Gemini API key',
    severity: 'critical',
    confidence: 'high',
    pattern: /AIza[0-9A-Za-z\-_]{35}/,
  },
  {
    ruleId: 'SEC-GITLEAKS-002',
    title: 'Exposed AWS Access Key ID',
    severity: 'critical',
    confidence: 'high',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    ruleId: 'SEC-GITLEAKS-003',
    title: 'Exposed GitHub Personal Access Token',
    severity: 'critical',
    confidence: 'high',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  },
  {
    ruleId: 'SEC-GITLEAKS-004',
    title: 'Exposed Stripe secret or restricted key',
    severity: 'critical',
    confidence: 'high',
    pattern: /\b(?:sk|rk)_(?:live|test)_[0-9a-zA-Z]{20,}\b/,
  },
  {
    ruleId: 'SEC-GITLEAKS-005',
    title: 'Exposed Slack token',
    severity: 'critical',
    confidence: 'high',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  },
  {
    ruleId: 'SEC-GITLEAKS-006',
    title: 'Private cryptographic key embedded in source file',
    severity: 'critical',
    confidence: 'high',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  },
  {
    ruleId: 'SEC-GITLEAKS-007',
    title: 'Database connection string with embedded password',
    severity: 'critical',
    confidence: 'high',
    pattern: /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s'"`]+:[^@\s'"`]{4,}@[^/\s'"`]+/i,
  },
  {
    ruleId: 'SEC-GITLEAKS-008',
    title: 'Hardcoded secret, password, or token literal',
    severity: 'high',
    confidence: 'medium',
    pattern:
      /\b(?:api_?key|secret_?key|jwt_?secret|private_?key|access_?token|auth_?token|db_?password|password)\b\s*[:=]\s*['"`]([A-Za-z0-9_/+=-]{14,})['"`]/i,
    needsEntropyCheck: true,
  },
];

function isPlaceholderSecret(val: string): boolean {
  const lower = val.toLowerCase();
  return (
    lower.includes('example') ||
    lower.includes('placeholder') ||
    lower.includes('changeme') ||
    lower.includes('your_') ||
    lower.includes('dummy') ||
    lower.includes('test_only') ||
    /^[x*•.-]+$/i.test(val)
  );
}

function scanSingleFileAgents(file: {
  path: string;
  content: string;
  language: string;
}): {
  security: CodeFinding[];
  performance: CodeFinding[];
  quality: CodeFinding[];
} {
  const lines = file.content.split(/\r?\n/);
  const security: CodeFinding[] = [];
  const performance: CodeFinding[] = [];
  const quality: CodeFinding[] = [];

  const isDocOrExample =
    file.language === 'markdown' || file.path.toLowerCase().endsWith('.env.example');

  // Stateful checks across lines
  let anyTypeCount = 0;
  let todoCount = 0;
  const lineBlockCounts = new Map<string, number[]>();

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const isComment = isLikelyCommentLine(trimmed, file.language);

    // 1. Security Secret Scanner (skip markdown prose & .env.example)
    if (!isDocOrExample) {
      for (const sp of SECRET_PATTERNS) {
        const match = rawLine.match(sp.pattern);
        if (!match) continue;
        if (sp.needsEntropyCheck) {
          const captured = match[1] || '';
          if (!captured || isPlaceholderSecret(captured) || shannonEntropy(captured) < 3.25) {
            continue;
          }
        }
        security.push(
          makeFinding({
            agent: 'security',
            tool: 'PRISM Secret Scanner (Gitleaks Rules)',
            ruleId: sp.ruleId,
            title: sp.title,
            description:
              'Credential or secret pattern detected directly inside repository source code. Exposed keys in git history or client bundles can be abused immediately.',
            severity: sp.severity,
            confidence: sp.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: maskSecretLine(trimmed.slice(0, 220)),
            recommendation:
              'Revoke/rotate this credential immediately and load it exclusively from server-side environment variables (process.env).',
          }),
        );
      }
    }

    if (isDocOrExample) continue;

    // 2. Security SAST Rules
    for (const rule of SECURITY_SAST_RULES) {
      if (rule.skipComments && isComment) continue;
      if (rule.languages && !rule.languages.includes(file.language)) continue;
      if (rule.excludePattern && rule.excludePattern.test(rawLine)) continue;
      if (rule.pattern.test(rawLine)) {
        security.push(
          makeFinding({
            agent: 'security',
            tool: rule.tool,
            ruleId: rule.ruleId,
            title: rule.title,
            description: rule.description,
            severity: rule.severity,
            confidence: rule.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: trimmed.slice(0, 220),
            recommendation: rule.recommendation,
          }),
        );
      }
    }

    // 3. Performance Line Rules
    for (const rule of PERFORMANCE_RULES) {
      if (rule.skipComments && isComment) continue;
      if (rule.languages && !rule.languages.includes(file.language)) continue;
      if (rule.excludePattern && rule.excludePattern.test(rawLine)) continue;
      if (rule.pattern.test(rawLine)) {
        performance.push(
          makeFinding({
            agent: 'performance',
            tool: rule.tool,
            ruleId: rule.ruleId,
            title: rule.title,
            description: rule.description,
            severity: rule.severity,
            confidence: rule.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: trimmed.slice(0, 220),
            recommendation: rule.recommendation,
          }),
        );
      }
    }

    // Performance structural check: await inside for/while loop body
    if (!isComment && /\b(for|while)\s*\(/.test(trimmed) && !/\bfor\s+await\b/.test(trimmed)) {
      const lookaheadEnd = Math.min(lines.length, i + 14);
      let braceDepth = (rawLine.match(/\{/g) || []).length - (rawLine.match(/\}/g) || []).length;
      for (let j = i + 1; j < lookaheadEnd; j += 1) {
        const inner = lines[j];
        braceDepth += (inner.match(/\{/g) || []).length - (inner.match(/\}/g) || []).length;
        if (/\bawait\b/.test(inner) && !isLikelyCommentLine(inner.trim(), file.language)) {
          performance.push(
            makeFinding({
              agent: 'performance',
              tool: 'PRISM Performance Analyzer',
              ruleId: 'PERF-AWAIT-LOOP-002',
              title: 'Sequential await inside loop body',
              description:
                'Awaiting async I/O operations sequentially inside a loop multiplies total latency linearly.',
              severity: 'medium',
              confidence: 'medium',
              filePath: file.path,
              startLine: j + 1,
              endLine: j + 1,
              snippet: inner.trim().slice(0, 220),
              recommendation:
                'Batch independent async calls with Promise.all() or bounded concurrency instead of serializing every iteration.',
            }),
          );
          break;
        }
        if (braceDepth <= 0 && j > i + 1) break;
      }
    }

    // 4. Quality Line Rules
    for (const rule of QUALITY_RULES) {
      if (rule.skipComments && isComment) continue;
      if (rule.languages && !rule.languages.includes(file.language)) continue;
      if (rule.pattern.test(rawLine)) {
        if (rule.ruleId === 'QUAL-TS-ANY-003') {
          anyTypeCount += 1;
          if (anyTypeCount > 2) continue; // Cap repetitive any warnings per file
        }
        quality.push(
          makeFinding({
            agent: 'quality',
            tool: rule.tool,
            ruleId: rule.ruleId,
            title: rule.title,
            description: rule.description,
            severity: rule.severity,
            confidence: rule.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: trimmed.slice(0, 220),
            recommendation: rule.recommendation,
          }),
        );
      }
    }

    if (/\b(TODO|FIXME|HACK)\b/.test(trimmed) && todoCount < 2) {
      todoCount += 1;
      quality.push(
        makeFinding({
          agent: 'quality',
          tool: 'PRISM Quality Analyzer',
          ruleId: 'QUAL-DEBT-004',
          title: 'Unresolved technical debt marker (TODO/FIXME/HACK)',
          description: 'Pending engineering marker indicates incomplete edge-case handling or workaround.',
          severity: 'low',
          confidence: 'high',
          filePath: file.path,
          startLine: lineNum,
          endLine: lineNum,
          snippet: trimmed.slice(0, 220),
          recommendation: 'Resolve the tracked note or convert it into an explicit issue before release.',
        }),
      );
    }

    // Duplicate 4-line code block detector
    if (i + 3 < lines.length && trimmed.length >= 18) {
      const normalizedWindow = [lines[i], lines[i + 1], lines[i + 2], lines[i + 3]]
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && l !== '{' && l !== '}');
      if (normalizedWindow.length === 4) {
        const sig = normalizedWindow.join('\n');
        if (sig.length >= 64) {
          const hits = lineBlockCounts.get(sig) || [];
          hits.push(lineNum);
          lineBlockCounts.set(sig, hits);
        }
      }
    }
  }

  // Emit duplicate block finding once per file if repeated non-overlapping block found
  for (const [sig, hitLines] of lineBlockCounts.entries()) {
    if (hitLines.length >= 2 && hitLines[hitLines.length - 1] - hitLines[0] >= 5) {
      quality.push(
        makeFinding({
          agent: 'quality',
          tool: 'PRISM Quality Analyzer',
          ruleId: 'QUAL-DUP-005',
          title: `Duplicated multi-line code block (lines ${hitLines[0]} and ${hitLines[1]})`,
          description:
            'Repeated multi-line logic increases maintenance cost and risks inconsistent bug fixes.',
          severity: 'medium',
          confidence: 'medium',
          filePath: file.path,
          startLine: hitLines[1],
          endLine: hitLines[1] + 3,
          snippet: sig.split('\n')[0].slice(0, 220),
          recommendation: 'Extract the repeated logic into a shared helper function.',
        }),
      );
      break;
    }
  }

  if (!isDocOrExample && lines.length > 550) {
    quality.push(
      makeFinding({
        agent: 'quality',
        tool: 'PRISM Quality Analyzer',
        ruleId: 'QUAL-SIZE-006',
        title: `Large module (${lines.length} lines)`,
        description:
          'Very large source files are harder to review, test, and maintain cleanly.',
        severity: 'low',
        confidence: 'high',
        filePath: file.path,
        startLine: 1,
        endLine: Math.min(10, lines.length),
        snippet: `${file.path} (${lines.length} lines)`,
        recommendation: 'Split cohesive responsibilities into smaller focused modules.',
      }),
    );
  }

  return { security, performance, quality };
}

function cleanDependencyVersion(raw: string): string | null {
  const cleaned = raw.trim().replace(/^[\^~>=<=\s]+/, '').split(/\s+/)[0];
  if (!cleaned || cleaned === '*' || cleaned === 'latest' || cleaned.startsWith('workspace:')) {
    return null;
  }
  if (/^\d+\.\d+(\.\d+)?/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function findLineForString(content: string, needle: string): number {
  const lines = content.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.includes(needle));
  return idx >= 0 ? idx + 1 : 1;
}

function mapCvssOrTextSeverity(vuln: {
  database_specific?: { severity?: string };
  severity?: Array<{ score?: string }>;
}): CodeFindingSeverity {
  const dbSev = (vuln.database_specific?.severity || '').toUpperCase();
  if (dbSev === 'CRITICAL') return 'critical';
  if (dbSev === 'HIGH') return 'high';
  if (dbSev === 'MODERATE' || dbSev === 'MEDIUM') return 'medium';
  if (dbSev === 'LOW') return 'low';
  return 'high';
}

async function scanDependenciesWithOsv(files: CodeInputFile[]): Promise<{
  status: 'checked' | 'skipped' | 'unavailable';
  findings: CodeFinding[];
  advisories: DependencyAdvisory[];
}> {
  interface DepQuerySpec {
    name: string;
    version: string;
    ecosystem: 'npm' | 'PyPI' | 'Go';
    filePath: string;
    line: number;
  }
  const specs: DepQuerySpec[] = [];

  for (const file of files) {
    const base = file.path.split('/').pop()?.toLowerCase() || '';
    if (base === 'package.json') {
      try {
        const parsed = JSON.parse(file.content) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        const groups = [parsed.dependencies, parsed.devDependencies];
        for (const group of groups) {
          if (!group || typeof group !== 'object') continue;
          for (const [pkg, ver] of Object.entries(group)) {
            if (typeof ver !== 'string') continue;
            const cleaned = cleanDependencyVersion(ver);
            if (!cleaned) continue;
            specs.push({
              name: pkg,
              version: cleaned,
              ecosystem: 'npm',
              filePath: file.path,
              line: findLineForString(file.content, `"${pkg}"`),
            });
          }
        }
      } catch {
        // Invalid JSON in package.json; skip dependency parse
      }
    } else if (base === 'requirements.txt') {
      const lines = file.content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;
        const m = trimmed.match(/^([A-Za-z0-9_.-]+)==([A-Za-z0-9_.-]+)/);
        if (m) {
          specs.push({
            name: m[1],
            version: m[2],
            ecosystem: 'PyPI',
            filePath: file.path,
            line: idx + 1,
          });
        }
      });
    }
  }

  if (specs.length === 0) {
    return { status: 'skipped', findings: [], advisories: [] };
  }

  const boundedSpecs = specs.slice(0, 60);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_500);
  timer.unref?.();

  try {
    const resp = await fetch('https://api.osv.dev/v1/querybatch', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        queries: boundedSpecs.map((s) => ({
          package: { name: s.name, ecosystem: s.ecosystem },
          version: s.version,
        })),
      }),
    });

    if (!resp.ok) {
      return { status: 'unavailable', findings: [], advisories: [] };
    }

    const data = (await resp.json()) as {
      results?: Array<{
        vulns?: Array<{
          id: string;
          summary?: string;
          details?: string;
          database_specific?: { severity?: string };
          affected?: Array<{
            ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
          }>;
        }>;
      }>;
    };

    const findings: CodeFinding[] = [];
    const advisories: DependencyAdvisory[] = [];

    (data.results || []).forEach((resItem, idx) => {
      const spec = boundedSpecs[idx];
      if (!spec || !Array.isArray(resItem?.vulns) || resItem.vulns.length === 0) return;

      for (const vuln of resItem.vulns.slice(0, 3)) {
        const severity = mapCvssOrTextSeverity(vuln);
        let fixedVersion: string | undefined;
        for (const aff of vuln.affected || []) {
          for (const rng of aff.ranges || []) {
            for (const ev of rng.events || []) {
              if (ev.fixed) {
                fixedVersion = ev.fixed;
                break;
              }
            }
            if (fixedVersion) break;
          }
          if (fixedVersion) break;
        }

        const summary =
          (vuln.summary || vuln.details || 'Known security vulnerability advisory.')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 200);

        advisories.push({
          packageName: spec.name,
          version: spec.version,
          ecosystem: spec.ecosystem,
          severity,
          advisoryId: vuln.id,
          summary,
          ...(fixedVersion ? { fixedVersion } : {}),
        });

        findings.push(
          makeFinding({
            agent: 'dependencies',
            tool: 'OSV.dev Dependency Check',
            ruleId: vuln.id,
            title: `Vulnerable dependency: ${spec.name}@${spec.version} (${vuln.id})`,
            description: summary,
            severity,
            confidence: 'high',
            filePath: spec.filePath,
            startLine: spec.line,
            endLine: spec.line,
            snippet: `"${spec.name}": "${spec.version}"`,
            recommendation: fixedVersion
              ? `Upgrade ${spec.name} to version ${fixedVersion} or newer to remediate ${vuln.id}.`
              : `Review advisory ${vuln.id} on osv.dev and upgrade ${spec.name} to a patched release.`,
          }),
        );
      }
    });

    return { status: 'checked', findings, advisories };
  } catch {
    return { status: 'unavailable', findings: [], advisories: [] };
  } finally {
    clearTimeout(timer);
  }
}

const SEVERITY_RANK: Record<CodeFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * Runs Security, Performance, Quality, and Dependency agents in parallel across project files,
 * prioritizing changed files first and utilizing SHA-256 hash caching for unchanged files.
 */
export async function analyzeCodeProject(params: {
  files: CodeInputFile[];
  sourceLabel?: string;
  includeAiSummary?: boolean;
  signal?: AbortSignal;
}): Promise<CodeReviewReport> {
  const startedAt = Date.now();
  const scanId = `scan_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  // Normalize, filter, prioritize changed files first
  const normalizedFiles: Array<{
    path: string;
    content: string;
    language: string;
    sha256: string;
    changed: boolean;
  }> = [];

  let totalChars = 0;
  const sortedInputs = [...params.files].sort((a, b) => Number(Boolean(b.changed)) - Number(Boolean(a.changed)));

  for (const f of sortedInputs) {
    if (!f || typeof f.path !== 'string' || typeof f.content !== 'string') continue;
    const cleanPath = f.path.replace(/^\/+/, '').replace(/\\/g, '/').slice(0, 260);
    if (!cleanPath || cleanPath.includes('..') || !isSupportedCodePath(cleanPath)) continue;
    const clippedContent = f.content.slice(0, MAX_FILE_CHARS);
    if (totalChars + clippedContent.length > MAX_TOTAL_CHARS) continue;
    totalChars += clippedContent.length;
    normalizedFiles.push({
      path: cleanPath,
      content: clippedContent,
      language: inferLanguageFromPath(cleanPath),
      sha256: sha256Text(clippedContent),
      changed: Boolean(f.changed),
    });
    if (normalizedFiles.length >= MAX_ANALYZE_FILES) break;
  }

  let cacheHits = 0;
  const changedCount = normalizedFiles.filter((f) => f.changed).length;

  // Run all static agents + real OSV.dev dependency check concurrently via Promise.all
  const [perFileResults, depResult] = await Promise.all([
    Promise.all(
      normalizedFiles.map(async (file) => {
        const cacheKey = `${RULE_ENGINE_VERSION}:${file.path}:${file.sha256}`;
        const cached = fileAnalysisCache.get(cacheKey);
        if (cached && !file.changed) {
          cacheHits += 1;
          return cached.findings;
        }

        // Security, Performance, and Quality checks run concurrently per file
        const results = await Promise.resolve().then(() => scanSingleFileAgents(file));
        const combined = [...results.security, ...results.performance, ...results.quality];
        setCacheEntry(cacheKey, combined);
        return combined;
      }),
    ),
    scanDependenciesWithOsv(normalizedFiles),
  ]);

  // Deduplicate & consolidate findings
  const seenKeys = new Set<string>();
  const allFindings: CodeFinding[] = [];
  for (const list of [...perFileResults, depResult.findings]) {
    for (const item of list) {
      const dedupeKey = `${item.filePath}:${item.startLine}:${item.ruleId}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      allFindings.push(item);
    }
  }

  const changedSet = new Set(normalizedFiles.filter((f) => f.changed).map((f) => f.path));
  allFindings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const changedDiff = Number(changedSet.has(b.filePath)) - Number(changedSet.has(a.filePath));
    if (changedDiff !== 0) return changedDiff;
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    return a.startLine - b.startLine;
  });

  const summaryCounts: Record<CodeFindingSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  const byAgent: Record<CodeFindingAgent, number> = {
    security: 0,
    performance: 0,
    quality: 0,
    dependencies: 0,
  };

  for (const f of allFindings) {
    summaryCounts[f.severity] += 1;
    byAgent[f.agent] += 1;
  }

  let aiSummary: string | undefined;
  let aiPriorities: string[] | undefined;

  if (params.includeAiSummary !== false && getConfiguredApiKey() && normalizedFiles.length > 0) {
    try {
      const topDigest = allFindings.slice(0, 18).map((f) => ({
        severity: f.severity,
        agent: f.agent,
        tool: f.tool,
        file: `${f.filePath}:${f.startLine}`,
        title: f.title,
      }));
      const summaryPrompt = `You are consolidating static-analysis scan results for a ${normalizedFiles.length}-file codebase (${params.sourceLabel || 'Uploaded workspace'}).
Severity totals: Critical=${summaryCounts.critical}, High=${summaryCounts.high}, Medium=${summaryCounts.medium}, Low=${summaryCounts.low}.
Dependency scanner status: ${depResult.status}.
Top findings from real static scanners:
${topDigest.length > 0 ? JSON.stringify(topDigest, null, 2) : 'No static issues flagged.'}

Return a JSON object (no markdown fences) with exact keys:
- "summary": 2 concise, grounded sentences summarizing the overall security/performance/quality posture based strictly on these findings.
- "priorities": array of up to 4 short actionable remediation strings citing exact file:line locations.`;

      const aiRes = await generatePrismReply({
        prompt: summaryPrompt,
        mode: 'analyze',
        speed: 'fast',
        history: [],
        attachments: [],
        signal: params.signal,
        endpoint: '/api/code/analyze',
      });

      const jsonMatch = aiRes.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as { summary?: string; priorities?: unknown };
        if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
          aiSummary = parsed.summary.trim();
        }
        if (Array.isArray(parsed.priorities)) {
          aiPriorities = parsed.priorities
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            .slice(0, 4);
        }
      }
    } catch {
      // Static-analysis findings remain intact & authoritative even if optional Gemini summary hits transient limits
    }
  }

  const durationMs = Date.now() - startedAt;
  logAiDiagnostic({
    requestId: scanId,
    timestamp: new Date().toISOString(),
    endpoint: '/api/code/analyze',
    model: PRISM_AI_MODEL,
    durationMs,
    httpStatus: 200,
    retryAttempts: 0,
    errorCategory: null,
    responseReceived: true,
  });

  return {
    scanId,
    analyzedAt: new Date().toISOString(),
    durationMs,
    sourceLabel: params.sourceLabel || 'Workspace',
    filesScanned: normalizedFiles.length,
    changedFilesPrioritized: changedCount,
    cacheHits,
    summaryCounts,
    byAgent,
    findings: allFindings.slice(0, 200),
    dependencyAdvisories: depResult.advisories,
    ...(aiSummary ? { aiSummary } : {}),
    ...(aiPriorities ? { aiPriorities } : {}),
    dependencyCheckStatus: depResult.status,
  };
}

/**
 * Generates a concrete before/after code fix for a specific static-analysis finding
 * using the configured Gemini API model without auto-pushing or modifying remote PRs.
 */
export async function generateCodeFixSuggestion(params: {
  filePath: string;
  fileContent: string;
  finding: {
    id: string;
    ruleId: string;
    title: string;
    description: string;
    severity: CodeFindingSeverity;
    startLine: number;
    endLine: number;
    recommendation: string;
  };
  signal?: AbortSignal;
}): Promise<{
  findingId: string;
  filePath: string;
  startLine: number;
  endLine: number;
  explanation: string;
  originalSnippet: string;
  fixedSnippet: string;
  fixedFileContent: string;
  model: string;
  durationMs: number;
}> {
  const requestId = createAiRequestId();
  const lines = params.fileContent.split(/\r?\n/);
  const windowStart = Math.max(1, params.finding.startLine - 12);
  const windowEnd = Math.min(lines.length, params.finding.endLine + 12);
  const contextLines = lines
    .slice(windowStart - 1, windowEnd)
    .map((text, idx) => `${windowStart + idx}: ${text}`)
    .join('\n');

  const prompt = `Fix the following verified code issue precisely with minimal, idiomatic changes.
File: ${params.filePath}
Issue (${params.finding.ruleId}, severity ${params.finding.severity}): ${params.finding.title}
Details: ${params.finding.description}
Recommendation: ${params.finding.recommendation}
Lines ${windowStart}-${windowEnd} (numbered):
\`\`\`
${contextLines}
\`\`\`

Return STRICT JSON only (no markdown code fences around the JSON) with these exact keys:
{
  "explanation": "1-2 sentences explaining why this change fixes the root cause at line ${params.finding.startLine}.",
  "startLine": <1-indexed integer >= ${windowStart} and <= ${windowEnd}>,
  "endLine": <1-indexed integer >= startLine and <= ${windowEnd}>,
  "fixedSnippet": "exact replacement source lines (NO line number prefixes, preserve original indentation)"
}`;

  const reply = await generatePrismReply({
    prompt,
    mode: 'code',
    speed: 'fast',
    history: [],
    attachments: [],
    signal: params.signal,
    requestId,
    endpoint: '/api/code/fix',
  });

  const jsonMatch = reply.text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new AiServiceError(
      'AI returned an unparseable fix diff. Please retry.',
      502,
      'INVALID_AI_RESPONSE',
      { category: 'INVALID_DIFF', retryable: true },
    );
  }

  let parsed: {
    explanation?: string;
    startLine?: number;
    endLine?: number;
    fixedSnippet?: string;
  };
  try {
    parsed = JSON.parse(jsonMatch[0]) as typeof parsed;
  } catch {
    throw new AiServiceError(
      'AI returned malformed JSON for the fix suggestion. Please retry.',
      502,
      'INVALID_AI_RESPONSE',
      { category: 'INVALID_DIFF', retryable: true },
    );
  }

  const startLine = Math.max(
    1,
    Math.min(lines.length, Math.round(Number(parsed.startLine) || params.finding.startLine)),
  );
  const endLine = Math.max(
    startLine,
    Math.min(lines.length, Math.round(Number(parsed.endLine) || params.finding.endLine)),
  );
  const fixedSnippet = typeof parsed.fixedSnippet === 'string' ? parsed.fixedSnippet.replace(/\r\n/g, '\n') : '';
  if (!fixedSnippet.trim()) {
    throw new AiServiceError(
      'AI returned an empty code fix. Please retry.',
      502,
      'INVALID_AI_RESPONSE',
      { category: 'EMPTY_DIFF', retryable: true },
    );
  }

  const originalSnippet = lines.slice(startLine - 1, endLine).join('\n');
  const nextLines = [
    ...lines.slice(0, startLine - 1),
    ...fixedSnippet.split('\n'),
    ...lines.slice(endLine),
  ];

  return {
    findingId: params.finding.id,
    filePath: params.filePath,
    startLine,
    endLine,
    explanation:
      (typeof parsed.explanation === 'string' && parsed.explanation.trim()) ||
      params.finding.recommendation,
    originalSnippet,
    fixedSnippet,
    fixedFileContent: nextLines.join('\n'),
    model: reply.model,
    durationMs: reply.durationMs,
  };
}

function parseGitHubTarget(input: string, explicitBranch?: string, explicitPull?: number): {
  owner: string;
  repo: string;
  branch?: string;
  pullNumber?: number;
} {
  const trimmed = input.trim();
  let owner = '';
  let repo = '';
  let branch = explicitBranch?.trim() || undefined;
  let pullNumber =
    typeof explicitPull === 'number' && Number.isInteger(explicitPull) && explicitPull > 0
      ? explicitPull
      : undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new AiServiceError('Please enter a valid GitHub repository URL or owner/repo.', 400, 'INVALID_GITHUB_REPO');
    }
    if (parsedUrl.hostname !== 'github.com' && parsedUrl.hostname !== 'www.github.com') {
      throw new AiServiceError('Only github.com repositories are permitted.', 400, 'INVALID_GITHUB_HOST');
    }
    const parts = parsedUrl.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length < 2) {
      throw new AiServiceError('GitHub URL must include owner and repository name.', 400, 'INVALID_GITHUB_REPO');
    }
    owner = parts[0];
    repo = parts[1].replace(/\.git$/i, '');
    if (!pullNumber && parts[2] === 'pull' && /^\d+$/.test(parts[3] || '')) {
      pullNumber = Number(parts[3]);
    } else if (!branch && parts[2] === 'tree' && parts[3]) {
      branch = parts.slice(3).join('/');
    }
  } else {
    const clean = trimmed.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    const parts = clean.split('/');
    if (parts.length !== 2) {
      throw new AiServiceError('Use "owner/repo" or a full https://github.com/owner/repo URL.', 400, 'INVALID_GITHUB_REPO');
    }
    [owner, repo] = parts;
  }

  const validSegment = /^[A-Za-z0-9_.-]{1,100}$/;
  if (!validSegment.test(owner) || !validSegment.test(repo)) {
    throw new AiServiceError('Repository owner or name contains unsupported characters.', 400, 'INVALID_GITHUB_REPO');
  }

  return { owner, repo, branch, pullNumber };
}

/**
 * Safely imports repository or Pull Request source files strictly from GitHub's official API
 * without executing any code or making arbitrary outbound HTTP requests.
 */
export async function importGitHubRepository(params: {
  repository: string;
  branch?: string;
  pullNumber?: number;
  token?: string;
}): Promise<GitHubImportResult> {
  const target = parseGitHubTarget(params.repository, params.branch, params.pullNumber);
  const authToken = params.token?.trim() || process.env['GITHUB_IMPORT_TOKEN']?.trim() || '';

  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PRISM-AI-Code-Studio',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (authToken) {
    ghHeaders['Authorization'] = `Bearer ${authToken}`;
  }

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), 18_000);
  timeoutTimer.unref?.();

  try {
    const repoResp = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
      { headers: ghHeaders, signal: controller.signal },
    );

    if (repoResp.status === 404) {
      throw new AiServiceError(
        `GitHub repository "${target.owner}/${target.repo}" was not found or is private (provide a read-only GitHub token for private repos).`,
        404,
        'GITHUB_NOT_FOUND',
      );
    }
    if (repoResp.status === 403 || repoResp.status === 429) {
      throw new AiServiceError(
        'GitHub API rate limit reached. Provide a GitHub personal access token or upload a project ZIP archive.',
        429,
        'GITHUB_RATE_LIMIT',
      );
    }
    if (!repoResp.ok) {
      throw new AiServiceError(
        `GitHub API returned HTTP ${repoResp.status}. Please check repository details and retry.`,
        502,
        'GITHUB_UPSTREAM_ERROR',
      );
    }

    const repoData = (await repoResp.json()) as { default_branch?: string };
    let resolvedBranch = target.branch || repoData.default_branch || 'main';
    const changedFilesSet = new Set<string>();

    // If a Pull Request number was supplied, inspect PR head branch + changed files first
    if (target.pullNumber) {
      const [prResp, prFilesResp] = await Promise.all([
        fetch(
          `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.pullNumber}`,
          { headers: ghHeaders, signal: controller.signal },
        ),
        fetch(
          `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.pullNumber}/files?per_page=100`,
          { headers: ghHeaders, signal: controller.signal },
        ),
      ]);

      if (!prResp.ok) {
        throw new AiServiceError(
          `Pull request #${target.pullNumber} was not found in ${target.owner}/${target.repo}.`,
          prResp.status === 404 ? 404 : 502,
          'GITHUB_PR_ERROR',
        );
      }
      const prInfo = (await prResp.json()) as { head?: { ref?: string; sha?: string } };
      if (!target.branch && prInfo.head?.sha) {
        resolvedBranch = prInfo.head.sha;
      } else if (!target.branch && prInfo.head?.ref) {
        resolvedBranch = prInfo.head.ref;
      }

      if (prFilesResp.ok) {
        const prFiles = (await prFilesResp.json()) as Array<{ filename?: string; status?: string }>;
        for (const pf of prFiles) {
          if (pf.filename && pf.status !== 'removed') {
            changedFilesSet.add(pf.filename);
          }
        }
      }
    }

    const treeResp = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/git/trees/${encodeURIComponent(resolvedBranch)}?recursive=1`,
      { headers: ghHeaders, signal: controller.signal },
    );

    if (!treeResp.ok) {
      throw new AiServiceError(
        `Could not read file tree for ref "${resolvedBranch}". Verify the branch or PR exists.`,
        treeResp.status === 404 ? 404 : 502,
        'GITHUB_TREE_ERROR',
      );
    }

    const treeData = (await treeResp.json()) as {
      tree?: Array<{ path?: string; type?: string; size?: number }>;
    };

    const candidates = (treeData.tree || [])
      .filter(
        (item): item is { path: string; type: string; size?: number } =>
          item.type === 'blob' &&
          typeof item.path === 'string' &&
          isSupportedCodePath(item.path) &&
          (typeof item.size !== 'number' || item.size <= MAX_FILE_CHARS),
      )
      .sort((a, b) => {
        const aChanged = Number(changedFilesSet.has(a.path));
        const bChanged = Number(changedFilesSet.has(b.path));
        if (aChanged !== bChanged) return bChanged - aChanged;
        // Prioritize root configs & src/ files before deeper test/misc files
        const aScore = (a.path.includes('package.json') ? 3 : a.path.startsWith('src/') || a.path.startsWith('server/') ? 2 : 1);
        const bScore = (b.path.includes('package.json') ? 3 : b.path.startsWith('src/') || b.path.startsWith('server/') ? 2 : 1);
        return bScore - aScore || a.path.localeCompare(b.path);
      });

    const selected = candidates.slice(0, MAX_GITHUB_FILES);
    const importedFiles: GitHubImportResult['files'] = [];
    let totalBytes = 0;

    // Fetch selected file contents in controlled concurrent batches
    const CONCURRENCY = 6;
    for (let i = 0; i < selected.length; i += CONCURRENCY) {
      const batch = selected.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (item) => {
          const encodedPath = item.path
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
          const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/${encodeURIComponent(resolvedBranch)}/${encodedPath}`;
          const fResp = await fetch(rawUrl, {
            headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
            signal: controller.signal,
          });
          if (!fResp.ok) return null;
          const text = await fResp.text();
          if (text.includes('\u0000')) return null; // Skip binary content
          const clipped = text.slice(0, MAX_FILE_CHARS);
          return {
            path: item.path,
            name: item.path.split('/').pop() || item.path,
            content: clipped,
            language: inferLanguageFromPath(item.path),
            size: clipped.length,
            sha256: sha256Text(clipped),
            changed: changedFilesSet.has(item.path),
          };
        }),
      );

      for (const f of batchResults) {
        if (!f) continue;
        if (totalBytes + f.size > MAX_GITHUB_TOTAL_BYTES) break;
        totalBytes += f.size;
        importedFiles.push(f);
      }
      if (totalBytes >= MAX_GITHUB_TOTAL_BYTES) break;
    }

    return {
      files: importedFiles,
      metadata: {
        owner: target.owner,
        repo: target.repo,
        branch: resolvedBranch,
        ...(target.pullNumber ? { pullNumber: target.pullNumber } : {}),
        sourceUrl: target.pullNumber
          ? `https://github.com/${target.owner}/${target.repo}/pull/${target.pullNumber}`
          : `https://github.com/${target.owner}/${target.repo}/tree/${resolvedBranch}`,
        totalFilesFound: candidates.length,
        importedFilesCount: importedFiles.length,
        changedFilesCount: importedFiles.filter((f) => f.changed).length,
        truncated: candidates.length > importedFiles.length,
      },
    };
  } catch (err) {
    if (err instanceof AiServiceError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new AiServiceError('GitHub repository import timed out. Please retry.', 504, 'GITHUB_TIMEOUT');
    }
    throw new AiServiceError('Unable to fetch repository from GitHub right now.', 502, 'GITHUB_UPSTREAM_ERROR');
  } finally {
    clearTimeout(timeoutTimer);
  }
}

/**
 * Parses a unified git diff or patch string into inspectable source files with changed: true.
 */
export function parseUnifiedDiffToFiles(diffText: string): Array<{
  path: string;
  name: string;
  content: string;
  language: string;
  size: number;
  sha256: string;
  changed: boolean;
}> {
  const normalized = diffText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const filesMap = new Map<string, string[]>();
  let currentPath: string | null = null;
  let inHunk = false;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      const m = line.match(/^diff --git a\/.+ b\/(.+)$/);
      if (m?.[1]) {
        const clean = m[1].replace(/^\/+/, '').replace(/\\/g, '/');
        if (clean && !clean.includes('..') && clean !== '/dev/null') {
          currentPath = clean;
          if (!filesMap.has(currentPath)) filesMap.set(currentPath, []);
        }
      }
      continue;
    }

    if (line.startsWith('+++ ')) {
      const rawTarget = line.slice(4).trim().replace(/^b\//, '');
      if (rawTarget && rawTarget !== '/dev/null' && !rawTarget.includes('..')) {
        currentPath = rawTarget.replace(/^\/+/, '').replace(/\\/g, '/');
        if (!filesMap.has(currentPath)) filesMap.set(currentPath, []);
      }
      continue;
    }

    if (line.startsWith('--- ')) continue;

    if (line.startsWith('@@ ')) {
      inHunk = true;
      continue;
    }

    if (!currentPath || !inHunk) continue;

    if (line.startsWith('+')) {
      filesMap.get(currentPath)?.push(line.slice(1));
    } else if (line.startsWith(' ')) {
      filesMap.get(currentPath)?.push(line.slice(1));
    }
  }

  // Fallback: if user pasted code with no unified diff headers, create a single patch file
  if (filesMap.size === 0 && normalized.trim().length > 0) {
    const trimmed = normalized.slice(0, MAX_FILE_CHARS);
    return [
      {
        path: 'pasted-diff.ts',
        name: 'pasted-diff.ts',
        content: trimmed,
        language: 'typescript',
        size: trimmed.length,
        sha256: sha256Text(trimmed),
        changed: true,
      },
    ];
  }

  const results: Array<{
    path: string;
    name: string;
    content: string;
    language: string;
    size: number;
    sha256: string;
    changed: boolean;
  }> = [];

  for (const [filePath, contentLines] of filesMap.entries()) {
    const content = contentLines.join('\n').slice(0, MAX_FILE_CHARS);
    if (!content.trim()) continue;
    results.push({
      path: filePath,
      name: filePath.split('/').pop() || filePath,
      content,
      language: inferLanguageFromPath(filePath),
      size: content.length,
      sha256: sha256Text(content),
      changed: true,
    });
    if (results.length >= MAX_ANALYZE_FILES) break;
  }

  return results;
}

