import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { analyzeCodeProject } from '../server/codeAnalysisEngine';
import { createAuthApp } from '../server/createAuthApp';
import { compareScanSnapshots } from '../src/modules/studio/historyCompare';
import type {
  CodeFinding,
  CodeProjectFile,
  CodeReviewHistoryEntry,
  CodeReviewReport,
} from '../src/types/contracts';

async function startTempServer(
  handler: http.RequestListener,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind temporary HTTP server');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeFinding(overrides: Partial<CodeFinding>): CodeFinding {
  return {
    id: overrides.id || 'f_1',
    agent: overrides.agent || 'security',
    tool: overrides.tool || 'PRISM Security Scanner',
    ruleId: overrides.ruleId || 'SEC-SQLI-01',
    title: overrides.title || 'SQL injection',
    description: overrides.description || 'Unsanitized SQL query.',
    severity: overrides.severity || 'critical',
    confidence: overrides.confidence || 'high',
    filePath: overrides.filePath || 'src/auth.ts',
    startLine: overrides.startLine ?? 10,
    endLine: overrides.endLine ?? 10,
    snippet: overrides.snippet || 'db.query(sql)',
    recommendation: overrides.recommendation || 'Use parameterized queries.',
    ...overrides,
  };
}

function makeFullReport(overrides: Partial<CodeReviewReport> & { scanId: string; findings: CodeFinding[] }): CodeReviewReport {
  return {
    analyzedAt: '2026-12-18T01:00:00Z',
    sourceLabel: 'acme/app',
    filesScanned: 3,
    changedFilesPrioritized: 0,
    cacheHits: 0,
    duplicatesRemoved: 0,
    coordinatorNote: 'Consolidated scan results.',
    dependencyAdvisories: [],
    dependencyCheckStatus: 'checked',
    durationMs: 1000,
    summaryCounts: { critical: 0, high: 0, medium: 0, low: 0 },
    byAgent: { security: 0, performance: 0, quality: 0, dependencies: 0 },
    ...overrides,
  };
}

describe('Language Intelligence, Root-Cause Grouping, and Scan Comparison', () => {
  it('populates languageReport including detected languages, skipped files, and unsupported extensions', async () => {
    const files: CodeProjectFile[] = [
      {
        path: 'src/app.py',
        name: 'app.py',
        language: 'python',
        size: 120,
        content: 'import subprocess\nsubprocess.run(user_cmd, shell=True)\n',
      },
      {
        path: 'src/logo.png',
        name: 'logo.png',
        language: 'text',
        size: 10,
        content: 'PNG_DATA',
      },
      {
        path: '../secret.ts',
        name: 'secret.ts',
        language: 'typescript',
        size: 20,
        content: 'export const k = 1;',
      },
    ];

    const report = await analyzeCodeProject({
      files,
      sourceLabel: 'lang-intel-test',
      includeAiSummary: false,
    });

    assert.equal(report.scanStatus, 'completed');
    assert.ok(report.languageReport);
    assert.ok(report.languageReport.detectedLanguages.includes('python'));
    assert.equal(report.languageReport.filesAnalyzedByLanguage['python'], 1);
    assert.ok(
      report.languageReport.skippedFiles.some(
        (s) => s.path === '../secret.ts' && s.reason === 'invalid_path',
      ),
    );
    assert.ok(report.languageReport.unsupportedExtensions.includes('.png'));
    assert.ok(report.languageReport.analyzersExecuted.length > 0);
  });

  it('groups related findings into rootCauseGroups while preserving every distinct occurrence', async () => {
    const files: CodeProjectFile[] = [
      {
        path: 'src/routes/users.ts',
        name: 'users.ts',
        language: 'typescript',
        size: 80,
        content: 'export function runUserEval(x: string) { return eval(x); }\n',
      },
      {
        path: 'src/routes/orders.ts',
        name: 'orders.ts',
        language: 'typescript',
        size: 80,
        content: 'export function runOrderEval(y: string) { return eval(y); }\n',
      },
    ];

    const result = await analyzeCodeProject({
      files,
      sourceLabel: 'root-cause-test',
      includeAiSummary: false,
    });

    const evalFindings = result.findings.filter((f) => /eval/i.test(`${f.title} ${f.ruleId}`));
    assert.equal(evalFindings.length, 2);
    assert.ok(evalFindings[0].rootCauseGroupId);
    assert.equal(evalFindings[0].rootCauseGroupId, evalFindings[1].rootCauseGroupId);
    assert.ok(result.rootCauseGroups && result.rootCauseGroups.length >= 1);
    const grp = result.rootCauseGroups.find((g) => g.id === evalFindings[0].rootCauseGroupId);
    assert.ok(grp);
    assert.equal(grp.findingIds.length, 2);
  });

  it('compares completed scans accurately and refuses false resolution claims on incomplete scans', () => {
    const fAuth = makeFinding({
      id: 'f_auth',
      filePath: 'src/auth.ts',
      startLine: 10,
      ruleId: 'SEC-SQLI-01',
      severity: 'critical',
    });
    const fPerf = makeFinding({
      id: 'f_perf',
      filePath: 'src/cache.ts',
      startLine: 25,
      agent: 'performance',
      ruleId: 'PERF-LOOP-01',
      severity: 'high',
      title: 'Blocking loop',
    });
    const fQuality = makeFinding({
      id: 'f_qual',
      filePath: 'src/utils.ts',
      startLine: 5,
      agent: 'quality',
      ruleId: 'QUAL-TYPE-01',
      severity: 'low',
      title: 'Implicit any usage',
    });

    const baseline: CodeReviewHistoryEntry = {
      scanId: 'scan_1',
      analyzedAt: '2026-12-18T01:00:00Z',
      sourceLabel: 'acme/app',
      filesScanned: 3,
      durationMs: 1000,
      summaryCounts: { critical: 1, high: 1, medium: 0, low: 0 },
      scanStatus: 'completed',
      filePaths: ['src/auth.ts', 'src/cache.ts', 'src/utils.ts'],
      snapshotReport: makeFullReport({
        scanId: 'scan_1',
        summaryCounts: { critical: 1, high: 1, medium: 0, low: 0 },
        byAgent: { security: 1, performance: 1, quality: 0, dependencies: 0 },
        findings: [fAuth, fPerf],
      }),
    };

    const targetCompleted: CodeReviewHistoryEntry = {
      scanId: 'scan_2',
      analyzedAt: '2026-12-18T02:00:00Z',
      sourceLabel: 'acme/app',
      filesScanned: 3,
      durationMs: 950,
      summaryCounts: { critical: 0, high: 0, medium: 1, low: 1 },
      scanStatus: 'completed',
      filePaths: ['src/auth.ts', 'src/cache.ts', 'src/utils.ts'],
      snapshotReport: makeFullReport({
        scanId: 'scan_2',
        analyzedAt: '2026-12-18T02:00:00Z',
        durationMs: 950,
        summaryCounts: { critical: 0, high: 0, medium: 1, low: 1 },
        byAgent: { security: 0, performance: 1, quality: 1, dependencies: 0 },
        findings: [{ ...fPerf, severity: 'medium' }, fQuality],
      }),
    };

    const diffOk = compareScanSnapshots(baseline, targetCompleted);
    assert.equal(diffOk.resolutionReliable, true);
    assert.equal(diffOk.reliabilityWarning, null);
    assert.equal(diffOk.newFindings.length, 1);
    assert.equal(diffOk.newFindings[0].id, 'f_qual');
    assert.equal(diffOk.resolvedFindings.length, 1);
    assert.equal(diffOk.resolvedFindings[0].id, 'f_auth');
    assert.equal(diffOk.recurringFindings.length, 1);
    assert.equal(diffOk.severityChanges.length, 1);
    assert.equal(diffOk.severityChanges[0].fromSeverity, 'high');
    assert.equal(diffOk.severityChanges[0].toSeverity, 'medium');

    const targetCancelled: CodeReviewHistoryEntry = {
      ...targetCompleted,
      scanId: 'scan_3',
      scanStatus: 'cancelled',
      snapshotReport: makeFullReport({
        ...targetCompleted.snapshotReport!,
        scanId: 'scan_3',
        scanStatus: 'cancelled',
        findings: [fQuality],
      }),
    };

    const diffCancelled = compareScanSnapshots(baseline, targetCancelled);
    assert.equal(diffCancelled.resolutionReliable, false);
    assert.ok(diffCancelled.reliabilityWarning);
    assert.equal(diffCancelled.resolvedFindings.length, 0);
    assert.equal(diffCancelled.unconfirmedMissing.length, 2);
  });

  it('persists full snapshotReport, scanStatus, executionSource, and languageReport via /api/code/analyze -> /api/code/reviews', async () => {
    const app = createAuthApp();
    const srv = await startTempServer(app);
    try {
      const guest = await fetch(`${srv.url}/api/auth/guest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srv.url,
        },
        body: JSON.stringify({}),
      });
      assert.equal(guest.status, 201);
      const cookie = guest.headers.get('set-cookie')?.split(';')[0] || '';

      const analyzeRes = await fetch(`${srv.url}/api/code/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srv.url,
          Cookie: cookie,
        },
        body: JSON.stringify({
          sourceLabel: 'persisted-scan-repo',
          includeAiSummary: false,
          files: [
            {
              path: 'src/server.ts',
              name: 'server.ts',
              language: 'typescript',
              size: 110,
              content: "const query = `SELECT * FROM users WHERE id = '${reqId}'`;\nconsole.log(query);\n",
            },
          ],
        }),
      });
      assert.equal(analyzeRes.status, 200);
      const analyzeData = (await analyzeRes.json()) as { ok: boolean; report: { scanId: string } };
      assert.equal(analyzeData.ok, true);

      const historyRes = await fetch(`${srv.url}/api/code/reviews`, {
        headers: { Cookie: cookie },
      });
      assert.equal(historyRes.status, 200);
      const historyJson = (await historyRes.json()) as { reviews: CodeReviewHistoryEntry[] };
      const saved = historyJson.reviews.find((r) => r.scanId === analyzeData.report.scanId);
      assert.ok(saved);
      assert.equal(saved.scanStatus, 'completed');
      assert.equal(saved.executionSource, 'prism-local');
      assert.ok(saved.languageReport?.detectedLanguages.includes('typescript'));
      assert.ok(saved.snapshotReport);
      assert.equal(saved.snapshotReport.scanId, analyzeData.report.scanId);
    } finally {
      await srv.close();
    }
  });
});
