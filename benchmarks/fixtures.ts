import type { NormalizedAdvisory } from '../server/agents/dependency/types.ts';

export type BenchmarkDimension = 'security' | 'performance' | 'quality' | 'dependency';

export interface DetectionBenchmarkCase {
  id: string;
  category: string;
  dimension: BenchmarkDimension;
  expectPositive: boolean;
  expectedRuleIds: string[];
  files: Array<{ path: string; content: string; language?: string }>;
  repairableExpected: boolean;
}

export const BENCHMARK_NOW_MS = Date.parse('2026-12-18T12:00:00Z');
export const BENCHMARK_FRESH_TS = '2026-12-18T11:55:00Z';

// Safe synthetic token value assembled dynamically so scanners detect pattern without committing any real secret
export const SYNTHETIC_BENCH_SECRET = ['ghp', 'BenchmarkOnlyToken1234567890abcdef12'].join('_');

export const BENCHMARK_ADVISORIES: NormalizedAdvisory[] = [
  {
    advisoryId: 'GHSA-bench-lodash',
    aliases: ['CVE-2021-23337'],
    packageName: 'lodash',
    ecosystem: 'npm',
    severity: 'high',
    summary: 'Command injection in lodash benchmark fixture',
    affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
    affectedVersions: [],
    fixedVersions: ['4.17.21'],
  },
];

export const DETECTION_BENCHMARK_CASES: DetectionBenchmarkCase[] = [
  // 1. Hardcoded secret (positive)
  {
    id: 'bench-sec-secret-pos',
    category: '1. Hardcoded secrets',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-SECRET-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/config.ts',
        content: `export const GITHUB_TOKEN = "${SYNTHETIC_BENCH_SECRET}";\n`,
      },
    ],
  },
  // Clean secret env lookup (negative control)
  {
    id: 'bench-sec-secret-neg',
    category: '1. Clean env secret lookup',
    dimension: 'security',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/configClean.ts',
        content: `export function getToken(): string {\n  return process.env.GITHUB_TOKEN ?? '';\n}\n`,
      },
    ],
  },

  // 2. SQL injection (positive)
  {
    id: 'bench-sec-sqli-pos',
    category: '2. SQL injection',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-SQLI-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/userRepo.ts',
        content: [
          'export async function findUser(db: { query: (s: string, p?: unknown[]) => Promise<unknown> }, req: { query: { id: string } }) {',
          '  return db.query(`SELECT * FROM users WHERE id = ${req.query.id}`);',
          '}',
        ].join('\n'),
      },
    ],
  },
  // Safe parameterized SQL (negative control)
  {
    id: 'bench-sec-sqli-neg',
    category: '2. Safe parameterized SQL',
    dimension: 'security',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/userRepoClean.ts',
        content: [
          'export async function findUser(db: { query: (s: string, p?: unknown[]) => Promise<unknown> }, req: { query: { id: string } }) {',
          '  return db.query("SELECT * FROM users WHERE id = ?", [req.query.id]);',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 3. Cross-site scripting (positive)
  {
    id: 'bench-sec-xss-pos',
    category: '3. Cross-site scripting',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-XSS-001'],
    repairableExpected: false,
    files: [
      {
        path: 'src/renderProfile.ts',
        content: [
          'export function renderBio(el: HTMLElement, req: { query: { bio: string } }) {',
          '  el.innerHTML = req.query.bio;',
          '}',
        ].join('\n'),
      },
    ],
  },
  // Safe textContent (negative control)
  {
    id: 'bench-sec-xss-neg',
    category: '3. Safe textContent rendering',
    dimension: 'security',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/renderProfileClean.ts',
        content: [
          'export function renderBio(el: HTMLElement, req: { query: { bio: string } }) {',
          '  el.textContent = req.query.bio;',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 4. Command injection (positive)
  {
    id: 'bench-sec-cmd-pos',
    category: '4. Command injection',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-CMD-001'],
    repairableExpected: false,
    files: [
      {
        path: 'src/runTool.ts',
        content: [
          'import { exec } from "node:child_process";',
          'export function listFiles(req: { query: { dir: string } }) {',
          '  exec(`ls ${req.query.dir}`);',
          '}',
        ].join('\n'),
      },
    ],
  },
  // Safe execFile array args (negative control)
  {
    id: 'bench-sec-cmd-neg',
    category: '4. Safe execFile arguments',
    dimension: 'security',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/runToolClean.ts',
        content: [
          'import { execFile } from "node:child_process";',
          'export function listFiles(dirName: string) {',
          '  execFile("ls", [dirName]);',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 5. Path traversal (positive)
  {
    id: 'bench-sec-path-pos',
    category: '5. Path traversal',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-PATH-001'],
    repairableExpected: false,
    files: [
      {
        path: 'src/download.ts',
        content: [
          'import fs from "node:fs";',
          'export function readAsset(req: { query: { file: string } }) {',
          '  return fs.readFileSync("/srv/assets/" + req.query.file, "utf8");',
          '}',
        ].join('\n'),
      },
    ],
  },
  // Safe path.resolve containment (negative control)
  {
    id: 'bench-sec-path-neg',
    category: '5. Safe contained path resolution',
    dimension: 'security',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/downloadClean.ts',
        content: [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'export function readAsset(rootDir: string, fileName: string) {',
          '  const safe = path.resolve(rootDir, path.basename(fileName));',
          '  if (!safe.startsWith(path.resolve(rootDir) + path.sep)) throw new Error("Blocked");',
          '  return fs.readFileSync(safe, "utf8");',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 6. Insecure cryptography (positive)
  {
    id: 'bench-sec-crypto-pos',
    category: '6. Insecure cryptography',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-CRYPTO-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/hash.ts',
        content: [
          'import { createHash } from "node:crypto";',
          'export function digestValue(val: string): string {',
          '  return createHash("md5").update(val).digest("hex");',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 7. Insecure TLS configuration (positive)
  {
    id: 'bench-sec-tls-pos',
    category: '7. Insecure TLS configuration',
    dimension: 'security',
    expectPositive: true,
    expectedRuleIds: ['SEC-TLS-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/httpClient.ts',
        content: [
          'import https from "node:https";',
          'export const insecureAgent = new https.Agent({ rejectUnauthorized: false });',
        ].join('\n'),
      },
    ],
  },

  // 8 & 9. Performance complexity + nested loop / array lookup (positive)
  {
    id: 'bench-perf-nested-pos',
    category: '8-9. Complexity & nested array lookup',
    dimension: 'performance',
    expectPositive: true,
    expectedRuleIds: ['PERF-COMPLEXITY-001', 'PERF-ARRAY-001'],
    repairableExpected: false,
    files: [
      {
        path: 'src/matcher.ts',
        content: [
          'export function countOverlap(a: number[], b: number[]): number {',
          '  let total = 0;',
          '  for (let i = 0; i < a.length; i += 1) {',
          '    for (let j = 0; j < b.length; j += 1) {',
          '      if (b.includes(a[i] + b[j])) total += 1;',
          '    }',
          '  }',
          '  return total;',
          '}',
        ].join('\n'),
      },
    ],
  },
  // Clean Set O(1) lookup + clone via structuredClone (negative control)
  {
    id: 'bench-perf-clean-neg',
    category: '8-9. Clean Set O(1) lookup',
    dimension: 'performance',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/matcherClean.ts',
        content: [
          'export function countOverlap(a: number[], b: number[]): number {',
          '  const lookup = new Set(b);',
          '  let total = 0;',
          '  for (const item of a) {',
          '    if (lookup.has(item)) total += 1;',
          '  }',
          '  return total;',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 10. Sequential asynchronous operations (positive)
  {
    id: 'bench-perf-async-pos',
    category: '10. Sequential async operations',
    dimension: 'performance',
    expectPositive: true,
    expectedRuleIds: ['PERF-ASYNC-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/loadPair.ts',
        content: [
          'export async function loadPair(fetchA: () => Promise<number>, fetchB: () => Promise<number>) {',
          '  const first = await fetchA();',
          '  const second = await fetchB();',
          '  return { first, second };',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 11. Poor exception handling (positive)
  {
    id: 'bench-qual-err-pos',
    category: '11. Poor exception handling',
    dimension: 'quality',
    expectPositive: true,
    expectedRuleIds: ['QUAL-ERR-001'],
    repairableExpected: false,
    files: [
      {
        path: 'src/parseSafe.ts',
        content: [
          'export function parseJson(raw: string): unknown {',
          '  try {',
          '    return JSON.parse(raw);',
          '  } catch {}',
          '  return null;',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 12. Code duplication (positive — >= 6 statements structural clone)
  {
    id: 'bench-qual-dup-pos',
    category: '12. Code duplication',
    dimension: 'quality',
    expectPositive: true,
    expectedRuleIds: ['QUAL-DUP-001'],
    repairableExpected: false,
    files: [
      {
        path: 'src/normalize.ts',
        content: [
          'export function normalizeCustomer(input: { name: string; code: string; region: string }) {',
          '  const a = input.name.trim().toLowerCase();',
          '  const b = input.code.trim().toUpperCase();',
          '  const c = input.region.trim().toUpperCase();',
          '  const d = `${a}:${b}`;',
          '  const e = `${d}:${c}`;',
          '  if (!a || !b || !c) return "invalid";',
          '  return e.replace(/\\s+/g, "-");',
          '}',
          'export function normalizeVendor(entry: { name: string; code: string; region: string }) {',
          '  const a = entry.name.trim().toLowerCase();',
          '  const b = entry.code.trim().toUpperCase();',
          '  const c = entry.region.trim().toUpperCase();',
          '  const d = `${a}:${b}`;',
          '  const e = `${d}:${c}`;',
          '  if (!a || !b || !c) return "invalid";',
          '  return e.replace(/\\s+/g, "-");',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 13. Dead code (positive)
  {
    id: 'bench-qual-dead-pos',
    category: '13. Dead code',
    dimension: 'quality',
    expectPositive: true,
    expectedRuleIds: ['QUAL-DEAD-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/unreachable.ts',
        content: [
          'export function computeBase(): number {',
          '  return 42;',
          '  const stale = 99;',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 14. Type safety problems (positive)
  {
    id: 'bench-qual-type-pos',
    category: '14. Type safety problems',
    dimension: 'quality',
    expectPositive: true,
    expectedRuleIds: ['QUAL-TYPE-001'],
    repairableExpected: true,
    files: [
      {
        path: 'src/typed.ts',
        content: [
          'export function formatTag(input: any): string {',
          '  return String(input);',
          '}',
        ].join('\n'),
      },
    ],
  },
  // Clean typed TS + proper catch handling (negative control)
  {
    id: 'bench-qual-clean-neg',
    category: '11-14. Clean error handling & typing',
    dimension: 'quality',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'src/typedClean.ts',
        content: [
          'export function parseStrict(raw: string): Record<string, unknown> {',
          '  try {',
          '    return JSON.parse(raw) as Record<string, unknown>;',
          '  } catch (err) {',
          '    throw new Error(`Invalid JSON: ${String(err)}`);',
          '  }',
          '}',
        ].join('\n'),
      },
    ],
  },

  // 15. Dependency vulnerability (positive)
  {
    id: 'bench-dep-vuln-pos',
    category: '15. Dependency vulnerabilities',
    dimension: 'dependency',
    expectPositive: true,
    expectedRuleIds: ['DEP-VULN-001'],
    repairableExpected: true,
    files: [
      {
        path: 'package.json',
        content: '{"name":"vuln-pkg","dependencies":{"lodash":"4.17.15"}}',
      },
      {
        path: 'package-lock.json',
        content: '{"name":"vuln-pkg","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.15"}}}',
      },
    ],
  },

  // 16 & 17. Dependency conflict & lockfile mismatch without fixed advisory (non-auto-repairable)
  {
    id: 'bench-dep-lock-pos',
    category: '16-17. Dependency conflicts & lockfile mismatch',
    dimension: 'dependency',
    expectPositive: true,
    expectedRuleIds: ['DEP-VERSION-001'],
    repairableExpected: false,
    files: [
      {
        path: 'package.json',
        content: '{"name":"mismatch-pkg","dependencies":{"lodash":"^5.0.0"}}',
      },
      {
        path: 'package-lock.json',
        content: '{"name":"mismatch-pkg","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.21"}}}',
      },
    ],
  },

  // Clean synced npm manifest + lockfile (negative control)
  {
    id: 'bench-dep-clean-neg',
    category: '15-17. Clean synced dependency manifest & lockfile',
    dimension: 'dependency',
    expectPositive: false,
    expectedRuleIds: [],
    repairableExpected: false,
    files: [
      {
        path: 'package.json',
        content: '{"name":"clean-pkg","dependencies":{"lodash":"^4.17.21"}}',
      },
      {
        path: 'package-lock.json',
        content: '{"name":"clean-pkg","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.21"}}}',
      },
    ],
  },
];
