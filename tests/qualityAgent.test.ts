import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { analyzeCodeQuality } from '../server/agents/quality/index.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

describe('Phase 4 — Self-Developed Deterministic Code Quality Agent', () => {
  it('1. Detects empty catch blocks and swallowed errors while sparing properly logged/rethrown catches and _ignored', async () => {
    const { quality } = await analyzeCodeQuality({
      rootLabel: 'err-handling-fixture',
      files: [
        {
          path: 'src/errorCases.ts',
          content: [
            'export function badEmpty(run: () => void) {',
            '  try { run(); } catch {}',
            '}',
            'export function badSwallowed(run: () => number) {',
            '  try {',
            '    return run();',
            '  } catch (err) {',
            '    return 0;',
            '  }',
            '}',
            'export function goodLoggedAndRethrown(run: () => void) {',
            '  try { run(); } catch (err) {',
            '    console.error("Failed cleanly", err);',
            '    throw err;',
            '  }',
            '}',
            'export function intentionalIgnore(run: () => number) {',
            '  try { return run(); } catch (_ignored) { return -1; }',
            '}',
          ].join('\n'),
        },
      ],
    });

    assert.equal(quality.externalLlmUsed, false);
    const errFindings = quality.findings.filter((f) => f.ruleId === 'QUAL-ERR-001');
    assert.equal(errFindings.length, 2, 'Only badEmpty and badSwallowed must be flagged');
    assert.ok(errFindings.some((f) => f.startLine === 2 && f.severity === 'high'));
    assert.ok(errFindings.some((f) => f.startLine === 7 && f.title.includes('Swallowed')));
  });

  it('2-3. Computes cyclomatic complexity, nesting depth, and modularity thresholds while sparing flat else-if chains', async () => {
    const { quality } = await analyzeCodeQuality({
      rootLabel: 'complexity-modularity-fixture',
      files: [
        {
          path: 'src/workflow.ts',
          content: [
            'export function deepDecisionTree(a: boolean, b: boolean, c: boolean, d: boolean) {',
            '  if (a) {',
            '    if (b) {',
            '      if (c) {',
            '        if (d) return 1;',
            '      }',
            '    }',
            '  }',
            '  return 0;',
            '}',
            'export function flatDispatchChain(code: number) {',
            '  if (code === 1) return "one";',
            '  else if (code === 2) return "two";',
            '  else if (code === 3) return "three";',
            '  else if (code === 4) return "four";',
            '  else if (code === 5) return "five";',
            '  else return "other";',
            '}',
            'export function tooManyParams(a: number, b: number, c: number, d: number, e: number, f: number) {',
            '  return a + b + c + d + e + f;',
            '}',
          ].join('\n'),
        },
      ],
    });

    const deepProfile = quality.functionMetrics.find((m) => m.functionName === 'deepDecisionTree');
    const flatProfile = quality.functionMetrics.find((m) => m.functionName === 'flatDispatchChain');
    assert.ok(deepProfile);
    assert.equal(deepProfile.maxNestingDepth, 4);
    assert.ok(flatProfile);
    assert.equal(flatProfile.maxNestingDepth, 1, 'Flat else-if ladder must stay at depth 1');

    assert.ok(
      quality.findings.some((f) => f.ruleId === 'QUAL-CMPLX-001' && f.title.includes('deepDecisionTree')),
    );
    assert.equal(
      quality.findings.some((f) => f.ruleId === 'QUAL-CMPLX-001' && f.title.includes('flatDispatchChain')),
      false,
    );
    assert.ok(
      quality.findings.some((f) => f.ruleId === 'QUAL-MOD-001' && f.title.includes('tooManyParams')),
    );
  });

  it('4. Detects intra-file and cross-file AST-normalized code duplication even when variable names differ', async () => {
    const { quality } = await analyzeCodeQuality({
      rootLabel: 'duplication-fixture',
      files: [
        {
          path: 'src/ordersA.ts',
          content: [
            'export function calculateOrderTotal(rows: Array<{ price: number; qty: number; active: boolean }>) {',
            '  let sum = 0;',
            '  let count = 0;',
            '  for (const row of rows) {',
            '    if (!row.active) continue;',
            '    sum += row.price * row.qty;',
            '    count += row.qty;',
            '  }',
            '  const tax = sum * 0.1;',
            '  return { total: sum + tax, count };',
            '}',
            'export function shortGetA(x: number) { return x + 1; }',
          ].join('\n'),
        },
        {
          path: 'src/ordersB.ts',
          content: [
            'export function computeInvoiceTotal(items: Array<{ price: number; qty: number; active: boolean }>) {',
            '  let subtotal = 0;',
            '  let units = 0;',
            '  for (const item of items) {',
            '    if (!item.active) continue;',
            '    subtotal += item.price * item.qty;',
            '    units += item.qty;',
            '  }',
            '  const fee = subtotal * 0.2;',
            '  return { total: subtotal + fee, count: units };',
            '}',
            'export function shortGetB(y: number) { return y + 2; }',
          ].join('\n'),
        },
      ],
    });

    assert.equal(quality.metrics.duplicateClustersFound, 1);
    const dupFindings = quality.findings.filter((f) => f.ruleId === 'QUAL-DUP-001');
    assert.equal(dupFindings.length, 1);
    assert.equal(dupFindings[0].filePath, 'src/ordersB.ts');
    assert.ok(dupFindings[0].relatedFiles?.includes('src/ordersA.ts'));
  });

  it('5-6. Detects TypeScript any/double-casts/@ts-ignore, unreachable dead code, and unused local functions while sparing callbacks', async () => {
    const { quality } = await analyzeCodeQuality({
      rootLabel: 'types-dead-fixture',
      files: [
        {
          path: 'src/typesAndDead.ts',
          content: [
            '// @ts-ignore legacy interop',
            'export function unsafeCast(input: any): string {',
            '  const forced = input as unknown as { label: string };',
            '  return forced.label;',
            '  const neverRuns = "dead";',
            '  return neverRuns;',
            '}',
            'function neverCalledHelper(x: number) {',
            '  return x * 2;',
            '}',
            'function usedViaCallback(x: number) {',
            '  return x + 10;',
            '}',
            'export function runList(nums: number[]) {',
            '  return nums.map(usedViaCallback);',
            '}',
            'export function usesHoisted() {',
            '  return hoisted();',
            '  function hoisted() { return 42; }',
            '}',
          ].join('\n'),
        },
      ],
    });

    const typeFindings = quality.findings.filter((f) => f.ruleId === 'QUAL-TYPE-001');
    assert.ok(typeFindings.some((f) => f.evidence.includes('@ts-ignore')));
    assert.ok(typeFindings.some((f) => f.title.includes('Explicit TypeScript `any`')));
    assert.ok(typeFindings.some((f) => f.title.includes('double type assertion')));

    const deadFindings = quality.findings.filter((f) => f.ruleId === 'QUAL-DEAD-001');
    assert.ok(
      deadFindings.some((f) => f.startLine === 5 && f.title.includes('Unreachable')),
      'Expected unreachable code after return on line 5',
    );
    assert.ok(
      deadFindings.some((f) => f.title.includes('neverCalledHelper')),
      'Expected dead internal function finding',
    );
    assert.equal(
      deadFindings.some((f) => f.title.includes('usedViaCallback')),
      false,
      'Callback reference must NOT be marked unused',
    );
    assert.equal(
      deadFindings.some((f) => f.title.includes('hoisted') || f.startLine === 19),
      false,
      'Hoisted function declaration after return must NOT trigger unreachable statement error',
    );
  });

  it('7. Detects runtime circular dependencies across ImportGraph while sparing `import type` edges', async () => {
    const { quality } = await analyzeCodeQuality({
      rootLabel: 'cycles-fixture',
      files: [
        {
          path: 'src/cycleA.ts',
          content: 'import { fromB } from "./cycleB";\nexport const aVal = () => fromB() + 1;\n',
        },
        {
          path: 'src/cycleB.ts',
          content: 'import { aVal } from "./cycleA";\nexport const fromB = () => (aVal ? 2 : 0);\n',
        },
        {
          path: 'src/cleanImpl.ts',
          content: 'import type { SharedShape } from "./cleanTypes";\nexport function makeShape(): SharedShape { return { id: "1" }; }\n',
        },
        {
          path: 'src/cleanTypes.ts',
          content: 'import { makeShape } from "./cleanImpl";\nexport interface SharedShape { id: string; }\nexport type Factory = typeof makeShape;\n',
        },
      ],
    });

    assert.equal(quality.metrics.circularDependencyCount, 1);
    const cycleFindings = quality.findings.filter((f) => f.ruleId === 'QUAL-CYCLE-001');
    assert.equal(cycleFindings.length, 1);
    assert.ok(cycleFindings[0].relatedFiles?.includes('src/cycleA.ts'));
    assert.ok(cycleFindings[0].relatedFiles?.includes('src/cycleB.ts'));
    assert.equal(
      quality.findings.some(
        (f) => f.ruleId === 'QUAL-CYCLE-001' && (f.filePath.includes('cleanTypes') || f.filePath.includes('cleanImpl')),
      ),
      false,
      'Type-only circular import must NOT trigger runtime cycle error',
    );
  });

  it('8-10. Detects var/unused-let, debug artifacts, naming/shadowing, Python rules, secret redaction, cancellation, and determinism', async () => {
    const fixtureFiles = [
      {
        path: 'src/service.ts',
        content: [
          'export class badServiceName {',
          '  process(userIds: string[]) {',
          '    var legacyFlag = true;',
          '    let fixedLabel = "v1";',
          '    const secret = "ghp_1234567890abcdef1234567890abcdef1234";',
          '    console.log("Token:", secret);',
          '    debugger;',
          '    // TODO: refactor legacy flow',
          '    return userIds.map((userIds) => `${fixedLabel}:${legacyFlag}:${userIds.length}`);',
          '  }',
          '}',
        ].join('\n'),
      },
      {
        path: 'scripts/dev_cli.ts',
        content: 'export function runCli() { console.log("CLI progress OK"); }\n',
      },
      {
        path: 'src/py_worker.py',
        content: [
          'def sync_job(items):',
          '    # FIXME: handle empty input explicitly',
          '    try:',
          '        print("running")',
          '    except Exception:',
          '        pass',
        ].join('\n'),
      },
      {
        path: 'src/broken_syntax.ts',
        content: 'export function broken( { return ; }',
      },
    ];

    const run1 = await analyzeCodeQuality({ rootLabel: 'hygiene-fixture', files: fixtureFiles });
    const run2 = await analyzeCodeQuality({ rootLabel: 'hygiene-fixture', files: fixtureFiles });

    assert.equal(run1.quality.findings.length, run2.quality.findings.length);
    assert.deepEqual(
      run1.quality.findings.map((f) => f.findingId),
      run2.quality.findings.map((f) => f.findingId),
      'Repeated runs must emit deterministic identical finding IDs',
    );

    const ruleIds = new Set(run1.quality.findings.map((f) => f.ruleId));
    assert.ok(ruleIds.has('QUAL-VAR-001'));
    assert.ok(ruleIds.has('QUAL-DEBUG-001'));
    assert.ok(ruleIds.has('QUAL-NAMING-001'));
    assert.ok(ruleIds.has('QUAL-ERR-001'));

    // Class naming & shadowed parameter check
    assert.ok(
      run1.quality.findings.some((f) => f.ruleId === 'QUAL-NAMING-001' && f.title.includes('badServiceName')),
    );
    assert.ok(
      run1.quality.findings.some((f) => f.ruleId === 'QUAL-NAMING-001' && f.title.includes('Shadowed')),
    );

    // CLI script console.log exemption
    assert.equal(
      run1.quality.findings.some((f) => f.filePath === 'scripts/dev_cli.ts' && f.ruleId === 'QUAL-DEBUG-001'),
      false,
      'CLI script console.log must be spared',
    );

    // Secret redaction inside evidence/explanation
    for (const f of run1.quality.findings) {
      assert.equal(f.evidence.includes('ghp_1234567890abcdef1234567890abcdef1234'), false);
    }

    // Cancellation support
    const ac = new AbortController();
    ac.abort();
    const cancelled = await analyzeCodeQuality({
      rootLabel: 'cancelled',
      files: fixtureFiles,
      signal: ac.signal,
    });
    assert.equal(cancelled.quality.status, 'cancelled');
    assert.equal(cancelled.quality.findings.length, 0);
  });

  it('11. Exposes authenticated POST /api/code/quality/analyze Express endpoint', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      const unauthRes = await fetch(`${base}/api/code/quality/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'var x = 1;' }] }),
      });
      assert.equal(unauthRes.status, 401);

      const guestRes = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guestRes.ok, true);
      const setCookie = guestRes.headers.get('set-cookie') ?? '';
      const cookieHeader = setCookie.split(';')[0];

      const authRes = await fetch(`${base}/api/code/quality/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: base,
          Cookie: cookieHeader,
        },
        body: JSON.stringify({
          rootLabel: 'http-quality-check',
          files: [
            {
              path: 'src/sample.ts',
              content: [
                'export function demo(input: any) {',
                '  var x = 1;',
                '  try { return input.id + x; } catch {}',
                '}',
              ].join('\n'),
            },
          ],
        }),
      });
      assert.equal(authRes.status, 200);
      const payload = (await authRes.json()) as {
        ok: boolean;
        quality: {
          agentId: string;
          externalLlmUsed: boolean;
          findings: Array<{ ruleId: string }>;
        };
      };
      assert.equal(payload.ok, true);
      assert.equal(payload.quality.agentId, 'quality');
      assert.equal(payload.quality.externalLlmUsed, false);
      assert.ok(payload.quality.findings.some((f) => f.ruleId === 'QUAL-ERR-001'));
      assert.ok(payload.quality.findings.some((f) => f.ruleId === 'QUAL-TYPE-001'));
      assert.ok(payload.quality.findings.some((f) => f.ruleId === 'QUAL-VAR-001'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
