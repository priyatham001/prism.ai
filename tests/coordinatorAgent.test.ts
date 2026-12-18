import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  analyzeWithDeterministicCoordinator,
  toLegacyCodeFindings,
} from '../server/agents/coordinator/index.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

const FRESH_NOW = Date.parse('2026-12-18T12:00:00Z');
const FRESH_TS = '2026-12-18T10:00:00Z';

describe('Phase 6 — Self-Developed Deterministic Multi-Agent Coordinator', () => {
  it('1. Orchestrates Security, Performance, Quality, and Dependency agents concurrently over shared Phase 1 intelligence with zero LLMs', async () => {
    const out = await analyzeWithDeterministicCoordinator({
      rootLabel: 'multi-agent-project',
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: {
          source: 'coord-test-snapshot',
          retrievedAt: FRESH_TS,
          advisories: [
            {
              advisoryId: 'GHSA-coord-test-001',
              aliases: [],
              packageName: 'lodash',
              ecosystem: 'npm',
              severity: 'high',
              summary: 'Template injection in lodash <4.17.21.',
              affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
              affectedVersions: [],
              fixedVersions: ['4.17.21'],
            },
          ],
        },
      },
      files: [
        {
          path: 'package.json',
          content: '{"name":"app","dependencies":{"lodash":"^4.17.15"}}',
        },
        {
          path: 'package-lock.json',
          content:
            '{"name":"app","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.20"}}}',
        },
        {
          path: 'src/routes/orders.ts',
          changed: true,
          changedLines: [4, 7, 10],
          content: [
            'import fs from "node:fs";',
            'export async function loadOrders(req: any, res: any, db: any, users: any[], orders: any[]) {',
            '  const cfg = fs.readFileSync("./rules.json", "utf8");',
            '  const rows = await db.query("SELECT * FROM orders WHERE user = " + req.query.id);',
            '  const matched = [];',
            '  for (const u of users) {',
            '    for (const o of orders) { if (o.userId === u.id) matched.push(o); }',
            '  }',
            '  try {',
            '    return res.json({ rows, matched, cfg });',
            '  } catch {}',
            '}',
          ].join('\n'),
        },
      ],
    });

    assert.equal(out.coordinator.externalLlmUsed, false);
    assert.equal(out.coordinator.status, 'completed');
    assert.equal(out.coordinator.agentStatuses.length, 4);
    for (const st of out.coordinator.agentStatuses) {
      assert.equal(st.externalLlmUsed, false);
      assert.equal(st.status, 'completed');
    }

    const agentsPresent = new Set(out.coordinator.findings.map((f) => f.primaryAgent));
    assert.ok(agentsPresent.has('security'));
    assert.ok(agentsPresent.has('performance'));
    assert.ok(agentsPresent.has('quality'));
    assert.ok(agentsPresent.has('dependency'));

    // Cross-agent convergence hotspot detection on src/routes/orders.ts
    const hotspot = out.coordinator.hotspots.find((h) => h.filePath === 'src/routes/orders.ts');
    assert.ok(hotspot, 'src/routes/orders.ts must rank as multi-agent hotspot');
    assert.ok(hotspot.contributingAgents.includes('security'));
    assert.ok(hotspot.contributingAgents.includes('performance'));
    assert.ok(hotspot.contributingAgents.includes('quality'));

    assert.ok(out.coordinator.scores.overallHealthScore < 100);
    assert.ok(out.coordinator.priorities.length >= 1);

    // Legacy contracts adapter preserves changedLines & required fields cleanly
    const legacy = toLegacyCodeFindings(out.coordinator.findings);
    assert.equal(legacy.length, out.coordinator.findings.length);
    assert.ok(legacy.some((f) => f.agent === 'dependencies' && f.ruleId === 'DEP-VULN-001'));
  });

  it('2. Produces 100/100 health score and zero findings on clean codebase without fabrication', async () => {
    const out = await analyzeWithDeterministicCoordinator({
      rootLabel: 'clean-repo',
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [] },
      },
      files: [
        {
          path: 'package.json',
          content: '{"name":"clean-svc","dependencies":{"express":"^4.21.0"}}',
        },
        {
          path: 'package-lock.json',
          content:
            '{"name":"clean-svc","lockfileVersion":3,"packages":{"node_modules/express":{"version":"4.21.2"}}}',
        },
        {
          path: 'src/math.ts',
          content: [
            'import express from "express";',
            'export const appRef = express;',
            'export function addNumbers(a: number, b: number): number {',
            '  return a + b;',
            '}',
          ].join('\n'),
        },
      ],
    });

    assert.equal(out.coordinator.status, 'completed');
    assert.equal(out.coordinator.findings.length, 0);
    assert.equal(out.coordinator.overallSeverity, 'none');
    assert.equal(out.coordinator.scores.overallHealthScore, 100);
    assert.equal(out.coordinator.scores.securityScore, 100);
    assert.equal(out.coordinator.scores.performanceScore, 100);
    assert.equal(out.coordinator.scores.qualityScore, 100);
    assert.equal(out.coordinator.scores.dependencyScore, 100);
  });

  it('3. Rejects phantom paths and out-of-bounds line numbers instead of trusting ungrounded claims', async () => {
    const out = await analyzeWithDeterministicCoordinator({
      rootLabel: 'grounding-check',
      enabledAgents: { security: true, performance: false, quality: false, dependency: false },
      files: [
        {
          path: 'src/realFile.ts',
          content: 'export const ok = 1;\nexport const two = 2;\n',
        },
      ],
      precomputed: {
        security: {
          agentId: 'security',
          engineVersion: '2026.12-sec-v2',
          externalLlmUsed: false,
          status: 'completed',
          unresolvedFlows: [],
          rulesEvaluated: 13,
          filesAnalyzed: 1,
          filesSkippedOrFailed: 0,
          warnings: [],
          metrics: {
            totalFindings: 2,
            bySeverity: { critical: 1, high: 1, medium: 0, low: 0 },
            byCategory: {},
            confirmedFlows: 1,
            potentialFlows: 1,
            unresolvedFlows: 0,
            durationMs: 1,
          },
          findings: [
            {
              findingId: 'phantom-1',
              ruleId: 'SEC-SQLI-001',
              ruleVersion: '2.0.0',
              agentId: 'security',
              title: 'Phantom path finding',
              category: 'sql_injection',
              severity: 'critical',
              confidence: 0.9,
              filePath: 'src/nonexistent.ts',
              startLine: 1,
              endLine: 1,
              evidence: 'none',
              explanation: 'phantom',
              remediationGuidance: 'none',
              repairEligible: false,
              detectionMethod: 'ast_pattern',
            },
            {
              findingId: 'oob-line-2',
              ruleId: 'SEC-XSS-001',
              ruleVersion: '2.0.0',
              agentId: 'security',
              title: 'Out of bounds line',
              category: 'xss',
              severity: 'high',
              confidence: 0.9,
              filePath: 'src/realFile.ts',
              startLine: 999,
              endLine: 1005,
              evidence: 'none',
              explanation: 'oob',
              remediationGuidance: 'none',
              repairEligible: false,
              detectionMethod: 'ast_pattern',
            },
          ],
        },
      },
    });

    assert.equal(out.coordinator.findings.length, 0);
    assert.equal(out.coordinator.rejectedFindings.length, 2);
    assert.equal(out.coordinator.metrics.rejectedUnverifiedCount, 2);
  });

  it('4. Corroborates & deduplicates overlapping cross-agent complexity findings cleanly and reconciles severity', async () => {
    const out = await analyzeWithDeterministicCoordinator({
      rootLabel: 'corroboration-check',
      enabledAgents: { security: false, performance: true, quality: true, dependency: false },
      files: [
        {
          path: 'src/complexFn.ts',
          content: [
            'export function heavyWork(arr: number[]) {',
            '  for (const a of arr) {',
            '    for (const b of arr) {',
            '      if (a > b) return a + b;',
            '    }',
            '  }',
            '  return 0;',
            '}',
          ].join('\n'),
        },
      ],
      precomputed: {
        performance: {
          agentId: 'performance',
          engineVersion: '2026.12-perf-v3',
          externalLlmUsed: false,
          status: 'completed',
          functionComplexities: [],
          unresolvedLoopCalls: [],
          rulesEvaluated: 12,
          filesAnalyzed: 1,
          filesSkippedOrFailed: 0,
          warnings: [],
          metrics: {
            totalFindings: 1,
            bySeverity: { critical: 0, high: 0, medium: 1, low: 0, informational: 0 },
            byCategory: {},
            functionsProfiled: 1,
            crossFileFindings: 0,
            unresolvedLoopCalls: 0,
            durationMs: 1,
          },
          findings: [
            {
              findingId: 'perf-c1',
              ruleId: 'PERF-COMPLEXITY-001',
              ruleVersion: '3.0.0',
              agentId: 'performance',
              title: 'Quadratic loop complexity in heavyWork()',
              category: 'complexity',
              severity: 'medium',
              confidence: 0.87,
              filePath: 'src/complexFn.ts',
              startLine: 1,
              endLine: 6,
              evidence: 'for (const a of arr) ... for (const b of arr)',
              explanation: 'O(n^2) nested iteration.',
              detectionMethod: 'ast_complexity',
              performanceImpact: 'Quadratic time',
              suggestedOptimization: 'Use Set lookup',
              remediationGuidance: 'Index array into Set before iterating.',
              repairEligible: true,
              repairRisk: 'medium',
              suggestedTransformation: 'Pre-index lookup Set',
              manualReviewRequired: false,
              analysisLimitations: 'None',
            },
          ],
        },
        quality: {
          agentId: 'quality',
          engineVersion: '2026.12-qual-v4',
          externalLlmUsed: false,
          status: 'completed',
          functionMetrics: [],
          moduleProfiles: [],
          rulesEvaluated: 10,
          filesAnalyzed: 1,
          filesSkippedOrFailed: 0,
          warnings: [],
          metrics: {
            totalFindings: 1,
            bySeverity: { critical: 0, high: 1, medium: 0, low: 0, informational: 0 },
            byCategory: {},
            functionsProfiled: 1,
            averageCyclomaticComplexity: 12,
            maxCyclomaticComplexity: 12,
            duplicateClustersFound: 0,
            circularDependencyCount: 0,
            deadLocalFunctionCount: 0,
            explicitAnyTotal: 0,
            durationMs: 1,
          },
          findings: [
            {
              findingId: 'qual-c1',
              ruleId: 'QUAL-CMPLX-001',
              ruleVersion: '4.0.0',
              agentId: 'quality',
              title: 'High complexity & nesting in heavyWork()',
              category: 'complexity_nesting',
              severity: 'high',
              confidence: 0.9,
              filePath: 'src/complexFn.ts',
              startLine: 1,
              endLine: 8,
              evidence: 'export function heavyWork(arr: number[])',
              explanation: 'Complex nested branching.',
              maintainabilityImpact: 'Hard to maintain',
              suggestedRefactoring: 'Extract inner helper',
              remediationGuidance: 'Decompose heavyWork into small helper functions.',
              repairEligible: false,
              repairRisk: 'manual_only',
              detectionMethod: 'ast_complexity',
              manualReviewRequired: true,
              analysisLimitations: 'None',
            },
          ],
        },
      },
    });

    assert.equal(out.coordinator.findings.length, 1);
    assert.equal(out.coordinator.metrics.deduplicatedCount, 1);
    assert.equal(out.coordinator.metrics.corroboratedCount, 1);
    const merged = out.coordinator.findings[0];
    assert.equal(merged.severity, 'high');
    assert.equal(merged.verificationStatus, 'confirmed');
    assert.ok(merged.contributingAgents.includes('performance'));
    assert.ok(merged.contributingAgents.includes('quality'));
    assert.equal(merged.mergedFindingIds.length, 2);
  });

  it('5. Supports AbortSignal cancellation and deterministic repeated execution', async () => {
    const files = [
      { path: 'src/a.ts', content: 'export function bad(x: any) { var y = x; try { return y; } catch {} }' },
    ];
    const r1 = await analyzeWithDeterministicCoordinator({
      files,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const r2 = await analyzeWithDeterministicCoordinator({
      files,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    assert.deepEqual(
      r1.coordinator.findings.map((f) => f.findingId),
      r2.coordinator.findings.map((f) => f.findingId),
    );

    const ac = new AbortController();
    ac.abort();
    const cancelled = await analyzeWithDeterministicCoordinator({
      files,
      signal: ac.signal,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    assert.equal(cancelled.coordinator.status, 'cancelled');
    assert.equal(cancelled.coordinator.findings.length, 0);
  });

  it('6. Exposes authenticated POST /api/code/coordinator/analyze Express endpoint', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      const unauth = await fetch(`${base}/api/code/coordinator/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'var x = 1;' }] }),
      });
      assert.equal(unauth.status, 401);

      const guest = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guest.ok, true);
      const cookie = (guest.headers.get('set-cookie') ?? '').split(';')[0];

      const res = await fetch(`${base}/api/code/coordinator/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: base,
          Cookie: cookie,
        },
        body: JSON.stringify({
          rootLabel: 'http-coord-test',
          allowNetworkAdvisoryLookup: false,
          files: [
            {
              path: 'src/demo.ts',
              content: 'export function run(req: any, db: any) { return db.query("SELECT * FROM t WHERE id=" + req.query.id); }',
            },
          ],
        }),
      });
      assert.equal(res.status, 200);
      const payload = (await res.json()) as {
        ok: boolean;
        coordinator: {
          agentId: string;
          externalLlmUsed: boolean;
          agentStatuses: Array<{ agentId: string; status: string }>;
          findings: Array<{ ruleId: string; primaryAgent: string }>;
        };
      };
      assert.equal(payload.ok, true);
      assert.equal(payload.coordinator.agentId, 'coordinator');
      assert.equal(payload.coordinator.externalLlmUsed, false);
      assert.equal(payload.coordinator.agentStatuses.length, 4);
      assert.ok(payload.coordinator.findings.some((f) => f.ruleId === 'SEC-SQLI-001'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
