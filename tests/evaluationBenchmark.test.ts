import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createAuthApp } from '../server/createAuthApp.ts';
import { runFullSystemBenchmarkEvaluation } from '../benchmarks/runEvaluation.ts';

describe('Phase 9 — End-to-End Deterministic Evaluation & Pipeline Integration', () => {
  it('runs the reproducible multi-agent benchmark suite with zero LLMs, 100% determinism, and verified 7D rejection gates', async () => {
    const evalRes = await runFullSystemBenchmarkEvaluation();

    assert.equal(evalRes.externalLlmUsed, false);
    assert.ok(evalRes.totalDetectionCases >= 20);
    assert.equal(evalRes.determinism.determinismRate, 1);
    assert.equal(evalRes.determinism.differences.length, 0);
    assert.equal(evalRes.repairMetrics.regressionsIntroduced, 0);
    assert.equal(evalRes.repairMetrics.unrepairableCorrectlyRejected, evalRes.repairMetrics.unrepairableTotal);

    for (const v of evalRes.verificationSuite) {
      assert.equal(v.passed, true, `Benchmark verification check failed: ${v.name} (got ${v.actualVerdict})`);
    }
    assert.equal(evalRes.verificationSuite.length, 11);
  });

  it('executes full HTTP SSE deterministic analysis -> Phase 7 repair plan/apply -> Phase 8 verification pipeline end-to-end', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      const guestRes = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guestRes.ok, true);
      const cookie = (guestRes.headers.get('set-cookie') ?? '').split(';')[0];

      const origFiles = [
        {
          path: 'src/demoTarget.ts',
          content: [
            'import https from "node:https";',
            'export const client = new https.Agent({ rejectUnauthorized: false });',
            'export function readCount() {',
            '  var total = 3;',
            '  return total;',
            '}',
          ].join('\n'),
        },
      ];

      // 1. Deterministic SSE analysis endpoint (`/api/code/coordinator/analyze/stream`)
      const sseRes = await fetch(`${base}/api/code/coordinator/analyze/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Origin: base,
          Cookie: cookie,
        },
        body: JSON.stringify({
          files: origFiles,
          sourceLabel: 'Phase9 E2E Benchmark',
          allowNetworkAdvisoryLookup: false,
        }),
      });
      assert.equal(sseRes.status, 200);
      const sseText = await sseRes.text();
      assert.ok(sseText.includes('"type":"started"'));
      assert.ok(sseText.includes('"type":"complete"'));

      const completeLine = sseText
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => JSON.parse(l.slice(5).trim()) as { type: string; report?: Record<string, unknown> })
        .find((ev) => ev.type === 'complete');
      assert.ok(completeLine?.report);
      assert.equal(completeLine.report['externalLlmUsed'], false);

      // 2. Phase 7 deterministic plan + approved apply to isolated workspace
      const planRes = await fetch(`${base}/api/code/repair/deterministic/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({
          workspaceId: 'p9-e2e-ws',
          files: origFiles,
          allowNetworkAdvisoryLookup: false,
        }),
      });
      assert.equal(planRes.status, 200);
      const planBody = (await planRes.json()) as {
        externalLlmUsed: boolean;
        planBatch: { workspaceId: string; executionOrder: string[]; plans: unknown[] };
      };
      assert.equal(planBody.externalLlmUsed, false);
      assert.ok(planBody.planBatch.plans.length >= 2);

      const applyRes = await fetch(`${base}/api/code/repair/deterministic/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({
          workspaceId: planBody.planBatch.workspaceId,
          planBatch: planBody.planBatch,
          approvedRepairIds: planBody.planBatch.executionOrder,
          explicitApproval: true,
          originalFiles: origFiles,
        }),
      });
      assert.equal(applyRes.status, 200);
      const applyBody = (await applyRes.json()) as {
        ok: boolean;
        results: unknown[];
        repairedFiles: Record<string, { path: string; content: string }>;
      };
      assert.equal(applyBody.ok, true);

      // 3. Phase 8 independent verification endpoint
      const verifyRes = await fetch(`${base}/api/code/verification/deterministic/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({
          originalWorkspaceId: 'p9-e2e-orig',
          repairedWorkspaceId: planBody.planBatch.workspaceId,
          repairPlanBatch: planBody.planBatch,
          repairResults: applyBody.results,
          approvedRepairIds: planBody.planBatch.executionOrder,
          originalFiles: origFiles,
          repairedFiles: Object.values(applyBody.repairedFiles).map((f) => ({
            path: f.path,
            content: f.content,
          })),
        }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyBody = (await verifyRes.json()) as {
        externalLlmUsed: boolean;
        report: { overallVerdict: string; readOnlyVerified: boolean; verifiedRepairs: number };
      };
      assert.equal(verifyBody.externalLlmUsed, false);
      assert.equal(verifyBody.report.readOnlyVerified, true);
      assert.equal(verifyBody.report.overallVerdict, 'verified');
      assert.ok(verifyBody.report.verifiedRepairs >= 2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
