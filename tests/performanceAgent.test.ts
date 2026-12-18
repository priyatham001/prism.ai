import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { analyzePerformance } from '../server/agents/performance/index.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

describe('Phase 3 — Self-Developed Deterministic Performance Agent', () => {
  it('1-5 & 25. Profiles single O(n), O(log n), O(n^2), O(n^3), sequential loops, and suppresses small fixed-bound false positives', async () => {
    const { performance } = await analyzePerformance({
      rootLabel: 'complexity-fixture',
      files: [
        {
          path: 'src/algos.ts',
          content: [
            'export function sumLinear(items: number[]) {',
            '  let s = 0;',
            '  for (const x of items) s += x;',
            '  return s;',
            '}',
            'export function binarySearch(arr: number[], target: number) {',
            '  let lo = 0, hi = arr.length - 1;',
            '  while (lo <= hi) {',
            '    const mid = Math.floor((lo + hi) / 2);',
            '    if (arr[mid] === target) return mid;',
            '    if (arr[mid] < target) lo = mid + 1; else hi = mid - 1;',
            '  }',
            '  return -1;',
            '}',
            'export function smallMatrix4x4(grid: number[][]) {',
            '  let sum = 0;',
            '  for (let i = 0; i < 4; i++) {',
            '    for (let j = 0; j < 4; j++) sum += grid[i][j];',
            '  }',
            '  return sum;',
            '}',
            'export function quadraticPairs(users: any[], orders: any[]) {',
            '  const matches = [];',
            '  for (const u of users) {',
            '    for (const o of orders) {',
            '      if (o.userId === u.id) matches.push(o);',
            '    }',
            '  }',
            '  return matches;',
            '}',
            'export function cubicTriples(a: number[], b: number[], c: number[]) {',
            '  let total = 0;',
            '  for (const x of a) {',
            '    for (const y of b) {',
            '      for (const z of c) total += x + y + z;',
            '    }',
            '  }',
            '  return total;',
            '}',
            'export function tripleSequential(records: number[]) {',
            '  let a = 0, b = 0, c = 0;',
            '  for (const r of records) a += r;',
            '  for (const r of records) b += r * 2;',
            '  for (const r of records) c += r * 3;',
            '  return a + b + c;',
            '}',
          ].join('\n'),
        },
      ],
    });

    assert.equal(performance.externalLlmUsed, false);

    const byName = new Map(performance.functionComplexities.map((f) => [f.functionName, f.complexity]));
    assert.equal(byName.get('sumLinear')?.bigO, 'O(n)');
    assert.equal(byName.get('binarySearch')?.bigO, 'O(log n)');
    assert.equal(byName.get('smallMatrix4x4')?.fixedBoundOnly, true);
    assert.equal(byName.get('smallMatrix4x4')?.bigO, 'O(1)');
    assert.equal(byName.get('quadraticPairs')?.bigO, 'O(n^2)');
    assert.equal(byName.get('cubicTriples')?.bigO, 'O(n^3)');

    // False positive checks: sumLinear, binarySearch, and smallMatrix4x4 must NOT produce complexity findings
    const smallMatLineFinding = performance.findings.some(
      (f) => f.startLine >= 15 && f.startLine <= 21,
    );
    assert.equal(smallMatLineFinding, false, 'Fixed 4x4 nested loop must not be flagged');

    assert.ok(
      performance.findings.some((f) => f.ruleId === 'PERF-COMPLEXITY-001' && f.severity === 'medium' && f.startLine >= 24 && f.startLine <= 28),
      'Expected O(n^2) nested loop finding',
    );
    assert.ok(
      performance.findings.some((f) => f.ruleId === 'PERF-COMPLEXITY-001' && f.severity === 'high' && f.startLine >= 33 && f.startLine <= 37),
      'Expected O(n^3) cubic loop finding',
    );
    assert.ok(
      performance.findings.some((f) => f.ruleId === 'PERF-COMPLEXITY-002'),
      'Expected sequential 3-pass finding',
    );
  });

  it('6-8 & 14-15. Detects loop .find/.filter/.sort, string +=, array spread accumulation, and multi-pass chained arrays while ignoring harmless string .includes()', async () => {
    const { performance } = await analyzePerformance({
      rootLabel: 'loop-ops-fixture',
      files: [
        {
          path: 'src/loops.ts',
          content: [
            'export function processItems(items: any[], lookup: any[], allowedIds: string[], linesList: string[]) {',
            '  let acc: any[] = [];',
            '  let csv = "";',
            '  for (const item of items) {',
            '    const hit = lookup.find((x) => x.id === item.id);',
            '    const related = lookup.filter((x) => x.group === item.group);',
            '    if (allowedIds.includes(item.id)) {',
            '      acc = [...acc, hit];',
            '    }',
            '    const sorted = related.sort((a, b) => a.score - b.score);',
            '    csv += `${item.id},${sorted.length}\\n`;',
            '    const re = new RegExp("^[a-z0-9]+$");',
            '    if (re.test(item.name)) acc.push(item);',
            '  }',
            '  for (const textLine of linesList) {',
            '    if (textLine.includes("ERROR")) return [];',
            '  }',
            '  const transformed = items.filter((i) => i.active).map((i) => i.val).filter((v) => v > 0);',
            '  return { acc, csv, transformed };',
            '}',
          ].join('\n'),
        },
      ],
    });

    const ruleIds = performance.findings.map((f) => f.ruleId);
    assert.ok(ruleIds.includes('PERF-LOOP-001'));
    assert.ok(ruleIds.includes('PERF-LOOP-002'));
    assert.ok(ruleIds.includes('PERF-ARRAY-001'));
    assert.ok(ruleIds.includes('PERF-STRING-001'));
    assert.ok(ruleIds.includes('PERF-COMPLEXITY-002'));

    // Ensure harmless string line.includes("ERROR") was NOT flagged
    assert.equal(
      performance.findings.some((f) => f.startLine === 16),
      false,
      'Simple string.includes literal inside loop should not trigger array lookup finding',
    );
  });

  it('9-13. Detects loop DB/HTTP I/O, sequential independent awaits, and server blocking I/O while sparing CLI scripts and dependent awaits', async () => {
    const { performance } = await analyzePerformance({
      rootLabel: 'io-async-fixture',
      files: [
        {
          path: 'src/routes/ordersRoute.ts',
          content: [
            'import fs from "node:fs";',
            'export async function loadOrderDetails(req: any, res: any, db: any, ids: string[]) {',
            '  const rawCfg = fs.readFileSync("/etc/app/rules.json", "utf8");',
            '  const out = [];',
            '  for (const id of ids) {',
            '    const row = await db.query("SELECT * FROM orders WHERE id = ?", [id]);',
            '    const remote = await fetch(`https://api.example.com/status/${id}`);',
            '    out.push({ row, remote, rawCfg });',
            '  }',
            '  const users = await fetchUsersList();',
            '  const settings = await fetchGlobalSettings();',
            '  const profile = await fetchProfile(users[0].id);',
            '  res.json({ out, settings, profile });',
            '}',
          ].join('\n'),
        },
        {
          path: 'scripts/migrate_cli.ts',
          content: [
            '#!/usr/bin/env node',
            'import fs from "node:fs";',
            'export function runCliMigration() {',
            '  const schema = fs.readFileSync("./schema.sql", "utf8");',
            '  return schema.length;',
            '}',
          ].join('\n'),
        },
      ],
    });

    const routeFindings = performance.findings.filter((f) => f.filePath === 'src/routes/ordersRoute.ts');
    assert.ok(routeFindings.some((f) => f.ruleId === 'PERF-BLOCKING-001'));
    assert.ok(routeFindings.some((f) => f.ruleId === 'PERF-DB-001'));
    assert.ok(routeFindings.some((f) => f.ruleId === 'PERF-IO-001'));

    const asyncFinding = routeFindings.find((f) => f.ruleId === 'PERF-ASYNC-001' && f.startLine === 10);
    assert.ok(asyncFinding, 'Expected PERF-ASYNC-001 for independent fetchUsersList & fetchGlobalSettings');
    assert.equal(asyncFinding.startLine, 10);
    assert.equal(asyncFinding.endLine, 11, 'Dependent fetchProfile(users[0].id) on line 12 must not merge into parallel batch');

    // Legitimate CLI script sync I/O must NOT trigger PERF-BLOCKING-001
    const cliBlocking = performance.findings.some(
      (f) => f.filePath === 'scripts/migrate_cli.ts' && f.ruleId === 'PERF-BLOCKING-001',
    );
    assert.equal(cliBlocking, false);
  });

  it('16-17. Analyzes recursion: flags multi-branch exponential or missing-base-case while sparing linear recursion with guard', async () => {
    const { performance } = await analyzePerformance({
      rootLabel: 'recursion-fixture',
      files: [
        {
          path: 'src/rec.ts',
          content: [
            'export function safeFactorial(n: number): number {',
            '  if (n <= 1) return 1;',
            '  return n * safeFactorial(n - 1);',
            '}',
            'export function expFib(n: number): number {',
            '  if (n <= 1) return n;',
            '  return expFib(n - 1) + expFib(n - 2);',
            '}',
            'export function infiniteRec(x: number): number {',
            '  return infiniteRec(x + 1);',
            '}',
          ].join('\n'),
        },
      ],
    });

    const recFindings = performance.findings.filter((f) => f.ruleId === 'PERF-RECURSION-001');
    assert.equal(recFindings.length, 2, 'Should flag expFib and infiniteRec, not safeFactorial');
    assert.equal(recFindings.some((f) => f.startLine === 1), false);
    assert.ok(recFindings.some((f) => f.startLine === 5 && f.estimatedComplexity?.bigO === 'O(2^n)'));
    assert.ok(recFindings.some((f) => f.startLine === 9 && f.estimatedComplexity?.hasIdentifiableBaseCase === false));
  });

  it('18-19. Performs cross-file helper call analysis via Phase 1 ImportGraph and reports unresolved calls honestly', async () => {
    const { performance } = await analyzePerformance({
      rootLabel: 'crossfile-perf-fixture',
      files: [
        {
          path: 'src/services/orderRepo.ts',
          content: [
            'export async function loadUserOrders(db: any, userId: string) {',
            '  return db.execute("SELECT * FROM orders WHERE user_id = ?", [userId]);',
            '}',
            'export function matchInner(a: any[], b: any[]) {',
            '  let cnt = 0;',
            '  for (const x of a) { cnt += x ? 1 : 0; }',
            '  return cnt;',
            '}',
          ].join('\n'),
        },
        {
          path: 'src/controllers/report.ts',
          content: [
            'import { loadUserOrders, matchInner } from "../services/orderRepo";',
            'import { externalLoopFn } from "./does_not_exist";',
            'export async function generateReport(db: any, users: any[], extra: any[]) {',
            '  for (const u of users) {',
            '    await loadUserOrders(db, u.id);',
            '    matchInner(extra, users);',
            '    externalLoopFn(u);',
            '  }',
            '}',
          ].join('\n'),
        },
      ],
    });

    assert.ok(
      performance.findings.some(
        (f) =>
          f.ruleId === 'PERF-DB-001' &&
          f.crossFileCallChain &&
          f.crossFileCallChain[1] === 'src/services/orderRepo.ts:loadUserOrders',
      ),
      'Expected cross-file N+1 DB finding traced to loadUserOrders',
    );
    assert.ok(
      performance.findings.some(
        (f) =>
          f.ruleId === 'PERF-COMPLEXITY-001' &&
          f.crossFileCallChain &&
          f.crossFileCallChain[1] === 'src/services/orderRepo.ts:matchInner',
      ),
      'Expected cross-file nested loop amplification finding',
    );
    assert.ok(
      performance.unresolvedLoopCalls.some((u) => u.callee === 'externalLoopFn' && u.line === 7),
      'Unresolved internal import called inside loop must be reported in unresolvedLoopCalls',
    );
  });

  it('20-28. Handles malformed/unsupported/empty/large repos, deduplication, cancellation, and deterministic runs', async () => {
    // Empty repository
    const { performance: emptyPerf } = await analyzePerformance({ files: [] });
    assert.equal(emptyPerf.status, 'completed');
    assert.equal(emptyPerf.findings.length, 0);

    // Malformed + unsupported + clean
    const mixedFiles = [
      { path: 'src/broken.ts', content: 'export function broken( { for (const x of a) {} ' },
      { path: 'native/fast.rs', content: 'fn main() { for i in 0..10 { println!("{}", i); } }' },
      {
        path: 'src/clean.ts',
        content: 'export function add(a: number, b: number) { return a + b; }\n',
      },
      {
        path: 'src/multi.ts',
        content: [
          'export function cloneTwice(items: any[]) {',
          '  let res: any[] = [];',
          '  for (const item of items) {',
          '    res = [...res, JSON.parse(JSON.stringify(item))];',
          '  }',
          '  return res;',
          '}',
        ].join('\n'),
      },
    ];

    const run1 = await analyzePerformance({ files: mixedFiles, rootLabel: 'mixed-check' });
    const run2 = await analyzePerformance({ files: mixedFiles, rootLabel: 'mixed-check' });

    assert.equal(run1.performance.status, 'partial');
    assert.equal(
      run1.performance.findings.some((f) => f.filePath === 'native/fast.rs' || f.filePath === 'src/clean.ts'),
      false,
    );
    assert.ok(
      run1.performance.findings.some((f) => f.filePath === 'src/multi.ts' && f.ruleId === 'PERF-ARRAY-001'),
    );
    assert.ok(
      run1.performance.findings.some((f) => f.filePath === 'src/multi.ts' && f.ruleId === 'PERF-STRING-001'),
    );

    // Deterministic output across repeated scans (excluding durationMs)
    assert.deepEqual(
      { ...run1.performance, metrics: { ...run1.performance.metrics, durationMs: 0 } },
      { ...run2.performance, metrics: { ...run2.performance.metrics, durationMs: 0 } },
    );

    // Cancellation
    const ctrl = new AbortController();
    ctrl.abort();
    const { performance: cancelled } = await analyzePerformance({ files: mixedFiles, signal: ctrl.signal });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.findings.length, 0);

    // Large repository fixture (60 modules)
    const largeFiles = Array.from({ length: 60 }, (_, idx) => ({
      path: `src/modules/mod_${idx}.ts`,
      content: `export function compute_${idx}(xs: number[]) { return xs.reduce((a, b) => a + b, 0); }\n`,
    }));
    const { performance: largePerf } = await analyzePerformance({
      files: largeFiles,
      rootLabel: 'large-60-repo',
    });
    assert.equal(largePerf.status, 'completed');
    assert.equal(largePerf.filesAnalyzed, 60);
    assert.equal(largePerf.findings.length, 0);
  });

  it('29. Exposes authenticated POST /api/code/performance/analyze Express endpoint', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const unauth = await fetch(`${baseUrl}/api/code/performance/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'export const a = 1;' }] }),
      });
      assert.equal(unauth.status, 401);

      const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({}),
      });
      assert.equal(guestRes.ok, true);
      const cookie = (guestRes.headers.get('set-cookie') || '').split(';')[0];

      const perfRes = await fetch(`${baseUrl}/api/code/performance/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: cookie,
        },
        body: JSON.stringify({
          rootLabel: 'api-perf-test',
          files: [
            {
              path: 'src/api.ts',
              content:
                'export function slow(a: number[], b: number[]) { for (const x of a) { for (const y of b) { void (x + y); } } }',
            },
          ],
        }),
      });
      assert.equal(perfRes.status, 200);
      const body = (await perfRes.json()) as {
        ok: boolean;
        performance: {
          agentId: string;
          externalLlmUsed: boolean;
          findings: Array<{ ruleId: string; estimatedComplexity?: { bigO: string } }>;
        };
      };
      assert.equal(body.ok, true);
      assert.equal(body.performance.agentId, 'performance');
      assert.equal(body.performance.externalLlmUsed, false);
      assert.ok(body.performance.findings.some((f) => f.ruleId === 'PERF-COMPLEXITY-001'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
