import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type {
  CodeFinding,
  CodeFixItemState,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewReport,
} from '../src/types/contracts';
import {
  applyNonConflictingPatches,
  classifyFindingForRepair,
  computeContentDigest,
  computeRepairDashboardMetrics,
  detectPatchConflicts,
  formatRepairOutcomeLabel,
  getEffectiveRepairStatus,
  matchPlannedFixesToCandidates,
  reconcileBatchVerificationOutcome,
  selectApprovedDeterministicPlans,
} from '../src/modules/studio/repairUtils';
import {
  buildSplitDiffRows,
  buildStructuredFindingExplanation,
  computeLineDiff,
  formatDetailedRepairStatusLabel,
} from '../src/modules/studio/findingExplanations';
import { analyzeWithDeterministicCoordinator, toLegacyCodeFindings } from '../server/agents/coordinator/index';
import { createDeterministicRepairPlan, toLegacyCodeFixSuggestions, applyDeterministicRepairPlan } from '../server/agents/repair/index';
import { verifyRepairsIndependently } from '../server/agents/verification/index';
import {
  DEMO_VULNERABLE_FILES,
  analyzeCodeProject,
  generateCodeFixSuggestion,
  verifyAppliedCodeRepair,
} from '../server/codeAnalysisEngine';
import { AiServiceError } from '../server/aiService';
import { createAuthApp } from '../server/createAuthApp';

function makeSampleFile(path: string, content: string): CodeProjectFile {
  return {
    path,
    name: path.split('/').pop() || path,
    content,
    language: path.endsWith('.py') ? 'python' : 'typescript',
    size: content.length,
    changed: false,
  };
}

function makeFinding(overrides: Partial<CodeFinding>): CodeFinding {
  return {
    id: overrides.id || 'f_1',
    agent: overrides.agent || 'security',
    tool: overrides.tool || 'PRISM Security Scanner',
    ruleId: overrides.ruleId || 'SEC-SQLI-001',
    title: overrides.title || 'SQL injection via string interpolation',
    description: overrides.description || 'User input concatenated directly into SQL query.',
    severity: overrides.severity || 'critical',
    confidence: overrides.confidence || 'high',
    filePath: overrides.filePath || 'app/auth_service.py',
    startLine: overrides.startLine ?? 5,
    endLine: overrides.endLine ?? 6,
    snippet: overrides.snippet ?? 'query = f"SELECT * FROM users WHERE username = \'{username}\'"',
    recommendation: overrides.recommendation || 'Use parameterized queries.',
    ...overrides,
  };
}

function makeFix(overrides: Partial<CodeFixSuggestion>): CodeFixSuggestion {
  const { durationMs, ...rest } = overrides;
  return {
    findingId: overrides.findingId || 'f_1',
    filePath: overrides.filePath || 'app/auth_service.py',
    startLine: overrides.startLine ?? 5,
    endLine: overrides.endLine ?? 6,
    explanation: overrides.explanation || 'Use parameterized query binding.',
    originalSnippet: overrides.originalSnippet || 'line5\nline6',
    fixedSnippet: overrides.fixedSnippet || 'fixed5\nfixed6',
    fixedFileContent: overrides.fixedFileContent || '',
    model: overrides.model || 'gemini:test',
    attempt: overrides.attempt ?? 1,
    durationMs: durationMs ?? 12,
    validation: overrides.validation ?? {
      valid: true,
      language: 'python',
      checks: ['Delimiter balance'],
      warnings: [],
      errors: [],
    },
    ...rest,
  };
}

describe('Repair Eligibility, Conflict Detection & Metrics Accounting', () => {
  it('classifies bounded single-file findings as auto_fixable and architectural/OSV/false-positive findings as manual_review', () => {
    const file = makeSampleFile(
      'src/service.ts',
      'const a = 1;\nconst secret = "hardcoded_123456";\nexport { a };\n',
    );
    const files = [file];

    const fixable = classifyFindingForRepair(
      makeFinding({
        id: 'sec_1',
        filePath: 'src/service.ts',
        startLine: 2,
        endLine: 2,
        snippet: 'const secret = "hardcoded_123456";',
      }),
      files,
    );
    assert.equal(fixable.eligibility, 'auto_fixable');

    const depFinding = classifyFindingForRepair(
      makeFinding({
        id: 'dep_1',
        agent: 'dependencies',
        ruleId: 'GHSA-1234-5678',
        filePath: 'src/service.ts',
        startLine: 1,
        endLine: 1,
      }),
      files,
    );
    assert.equal(depFinding.eligibility, 'manual_review');

    const largeModule = classifyFindingForRepair(
      makeFinding({
        id: 'qual_size',
        agent: 'quality',
        ruleId: 'QUAL-SIZE-006',
        filePath: 'src/service.ts',
        startLine: 1,
        endLine: 3,
      }),
      files,
    );
    assert.equal(largeModule.eligibility, 'manual_review');

    const dupBlock = classifyFindingForRepair(
      makeFinding({
        id: 'qual_dup',
        agent: 'quality',
        ruleId: 'QUAL-DUP-005',
        filePath: './src/service.ts',
        startLine: 1,
        endLine: 3,
      }),
      files,
    );
    assert.equal(dupBlock.eligibility, 'auto_fixable');

    const dismissed = classifyFindingForRepair(
      makeFinding({
        id: 'dismissed_1',
        filePath: 'src/service.ts',
        startLine: 2,
        endLine: 2,
        verificationStatus: 'false_positive',
      }),
      files,
    );
    assert.equal(dismissed.eligibility, 'manual_review');

    const missingSnippetValidLine = classifyFindingForRepair(
      makeFinding({
        id: 'no_ev',
        filePath: 'src/service.ts',
        startLine: 2,
        endLine: 2,
        snippet: '',
        evidence: '',
      }),
      files,
    );
    assert.equal(missingSnippetValidLine.eligibility, 'auto_fixable');

    const outOfBounds = classifyFindingForRepair(
      makeFinding({
        id: 'oob_line',
        filePath: 'src/service.ts',
        startLine: 999,
        endLine: 999,
        snippet: '',
      }),
      files,
    );
    assert.equal(outOfBounds.eligibility, 'manual_review');
  });

  it('detects dirty-file conflicts and overlapping line ranges, applying non-overlapping patches cleanly bottom-to-top', () => {
    const initialLines = [
      'import sqlite3',
      'PASSWORD = "demo_password_value"',
      'def a():',
      '    return 1',
      'def b():',
      '    return 2',
      'def c(conn, username):',
      '    q = f"SELECT * FROM users WHERE u = \'{username}\'"',
      '    return conn.execute(q)',
    ];
    const fileContent = initialLines.join('\n');
    const file = makeSampleFile('app/auth.py', fileContent);
    const baseSha = computeContentDigest(fileContent);

    const fixTop = makeFix({
      findingId: 'fix_top',
      filePath: 'app/auth.py',
      startLine: 2,
      endLine: 2,
      originalSnippet: initialLines[1],
      fixedSnippet: 'import os\nPASSWORD = os.environ["APP_PASSWORD"]',
    });
    const fixOverlap = makeFix({
      findingId: 'fix_overlap',
      filePath: 'app/auth.py',
      startLine: 2,
      endLine: 3,
      originalSnippet: `${initialLines[1]}\n${initialLines[2]}`,
      fixedSnippet: '# overlapping change',
    });
    const fixBottom = makeFix({
      findingId: 'fix_bottom',
      filePath: 'app/auth.py',
      startLine: 8,
      endLine: 9,
      originalSnippet: `${initialLines[7]}\n${initialLines[8]}`,
      fixedSnippet: '    q = "SELECT * FROM users WHERE u = ?"\n    return conn.execute(q, (username,))',
    });

    const ledger: Record<string, CodeFixItemState> = {
      fix_top: {
        findingId: 'fix_top',
        filePath: 'app/auth.py',
        status: 'ready',
        fix: fixTop,
        error: null,
        attempts: 1,
        baseContentSha: baseSha,
      },
      fix_overlap: {
        findingId: 'fix_overlap',
        filePath: 'app/auth.py',
        status: 'ready',
        fix: fixOverlap,
        error: null,
        attempts: 1,
        baseContentSha: baseSha,
      },
      fix_bottom: {
        findingId: 'fix_bottom',
        filePath: 'app/auth.py',
        status: 'ready',
        fix: fixBottom,
        error: null,
        attempts: 1,
        baseContentSha: baseSha,
      },
    };

    const applied = applyNonConflictingPatches({
      fixes: [fixTop, fixOverlap, fixBottom],
      currentFiles: [file],
      dirtyPaths: [],
      fixLedger: ledger,
    });

    assert.ok(applied.appliedIds.includes('fix_top'));
    assert.ok(applied.appliedIds.includes('fix_bottom'));
    assert.equal(applied.appliedIds.includes('fix_overlap'), false);
    assert.ok(applied.conflictReasons.fix_overlap.includes('Overlaps'));

    const updatedFile = applied.nextFiles[0];
    assert.ok(updatedFile.content.includes('os.environ["APP_PASSWORD"]'));
    assert.ok(updatedFile.content.includes('return conn.execute(q, (username,))'));
    assert.equal(updatedFile.content.includes('overlapping change'), false);

    // Dirty modified file should flag conflict if target range changed
    const modifiedFile = makeSampleFile(
      'app/auth.py',
      fileContent.replace('PASSWORD = "demo_password_value"', 'PASSWORD = "edited_by_user"'),
    );
    const conflictMap = detectPatchConflicts([fixTop], [modifiedFile], ['app/auth.py'], ledger);
    assert.equal(conflictMap.conflictingIds.has('fix_top'), true);
    assert.ok(conflictMap.byFindingId.fix_top.includes('unsaved user edits'));
  });

  it('reduces unresolved severity counts ONLY for findings verified_fixed and never for applied_not_verified or failed', () => {
    const file = makeSampleFile('app/main.ts', 'line1\nline2\nline3\nline4\n');
    const findings: CodeFinding[] = [
      makeFinding({ id: 'f_crit_verified', severity: 'critical', filePath: 'app/main.ts', startLine: 1, endLine: 1 }),
      makeFinding({ id: 'f_high_unverified', severity: 'high', filePath: 'app/main.ts', startLine: 2, endLine: 2 }),
      makeFinding({ id: 'f_med_failed', severity: 'medium', filePath: 'app/main.ts', startLine: 3, endLine: 3 }),
      makeFinding({ id: 'f_low_conflict', severity: 'low', filePath: 'app/main.ts', startLine: 4, endLine: 4 }),
    ];

    const report: CodeReviewReport = {
      scanId: 'scan_test',
      analyzedAt: new Date().toISOString(),
      durationMs: 20,
      sourceLabel: 'Test',
      filesScanned: 1,
      changedFilesPrioritized: 0,
      cacheHits: 0,
      duplicatesRemoved: 0,
      coordinatorNote: 'Test scan',
      providerId: 'gemini',
      providerBadge: 'Test',
      summaryCounts: { critical: 1, high: 1, medium: 1, low: 1 },
      byAgent: { security: 4, performance: 0, quality: 0, dependencies: 0 },
      findings,
      dependencyAdvisories: [],
      dependencyCheckStatus: 'skipped',
    };

    const ledger: Record<string, CodeFixItemState> = {
      f_crit_verified: {
        findingId: 'f_crit_verified',
        filePath: 'app/main.ts',
        status: 'verified_fixed',
        fix: null,
        error: null,
        attempts: 1,
        verificationOutcome: 'verified_fixed',
      },
      f_high_unverified: {
        findingId: 'f_high_unverified',
        filePath: 'app/main.ts',
        status: 'applied_not_verified',
        fix: null,
        error: null,
        attempts: 1,
        verificationOutcome: 'applied_not_verified',
      },
      f_med_failed: {
        findingId: 'f_med_failed',
        filePath: 'app/main.ts',
        status: 'error',
        fix: null,
        error: 'Failed validation',
        attempts: 1,
        verificationOutcome: 'failed',
      },
      f_low_conflict: {
        findingId: 'f_low_conflict',
        filePath: 'app/main.ts',
        status: 'conflict',
        fix: null,
        error: 'Conflict detected',
        attempts: 1,
        verificationOutcome: 'conflict',
      },
    };

    const metrics = computeRepairDashboardMetrics(report, ledger, new Set(['app/main.ts']), [file]);
    assert.equal(metrics.totalFindings, 4);
    assert.equal(metrics.verifiedFixedCount, 1);
    assert.equal(metrics.resolvedCount, 1);
    assert.equal(metrics.appliedNotVerifiedCount, 1);
    assert.equal(metrics.failedCount, 1);
    assert.equal(metrics.conflictCount, 1);
    assert.equal(metrics.totalUnresolved, 3);
    assert.equal(metrics.unresolvedCounts.critical, 0);
    assert.equal(metrics.unresolvedCounts.high, 1);
    assert.equal(metrics.unresolvedCounts.medium, 1);
    assert.equal(metrics.unresolvedCounts.low, 1);

    assert.equal(getEffectiveRepairStatus(findings[0], ledger.f_crit_verified), 'verified_fixed');
    assert.equal(formatRepairOutcomeLabel('applied_not_verified'), 'APPLIED – NOT VERIFIED');
  });
});

describe('Backend Post-Repair Verification & AI Unconfigured Guard', () => {
  it('verifies fixed code as verified_fixed when deterministic rule disappears with valid syntax and zero regressions', async () => {
    const authFile = DEMO_VULNERABLE_FILES[0];
    const report = await analyzeCodeProject({
      files: [{ path: authFile.path, content: authFile.content }],
      includeAiSummary: false,
    });

    const sqlFinding = report.findings.find(
      (f) => f.filePath === authFile.path && f.ruleId.startsWith('SEC-') && /SELECT/i.test(f.snippet),
    );
    assert.ok(sqlFinding, 'Expected deterministic SQL finding on demo auth_service.py');

    // Cleanly replace the vulnerable f-string SQL query + execute with parameterized placeholder
    const repairedSql = authFile.content
      .replace(
        `    query = f"SELECT id, username, role FROM users WHERE username = '{username}'"\n    cursor.execute(query)`,
        `    query = "SELECT id, username, role FROM users WHERE username = ?"\n    cursor.execute(query, (username,))`,
      );

    const verified = await verifyAppliedCodeRepair({
      filePath: authFile.path,
      originalContent: authFile.content,
      repairedContent: repairedSql,
      finding: {
        id: sqlFinding.id,
        ruleId: sqlFinding.ruleId,
        title: sqlFinding.title,
        description: sqlFinding.description,
        severity: sqlFinding.severity,
        startLine: sqlFinding.startLine,
        endLine: sqlFinding.endLine,
        snippet: sqlFinding.snippet,
      },
    });

    assert.equal(verified.outcome, 'verified_fixed');
    assert.equal(verified.findingResolved, true);
    assert.equal(verified.syntaxValid, true);
    assert.equal(verified.remainingMatches, 0);
    assert.equal(verified.newlyIntroducedCount, 0);
  });

  it('returns applied_not_verified when vulnerable pattern remains or introduces a regression, and failed on invalid syntax', async () => {
    const orig = [
      "import type { Request, Response } from 'express';",
      'export async function run(req: Request, res: Response, db: any) {',
      '  const q = `SELECT * FROM items WHERE id = ${req.query.id}`;',
      '  res.json(await db.query(q));',
      '}',
    ].join('\n');

    const report = await analyzeCodeProject({
      files: [{ path: 'src/query.ts', content: orig }],
      includeAiSummary: false,
    });
    const finding = report.findings.find((f) => f.ruleId.startsWith('SEC-'));
    assert.ok(finding);

    // Case A: patch keeps SQL interpolation intact (adds harmless comment only)
    const stillVuln = orig.replace('const q =', '// comment\n  const q =');
    const resRemaining = await verifyAppliedCodeRepair({
      filePath: 'src/query.ts',
      originalContent: orig,
      repairedContent: stillVuln,
      finding,
    });
    assert.equal(resRemaining.outcome, 'applied_not_verified');
    assert.equal(resRemaining.findingResolved, false);

    // Case B: patch introduces invalid unbalanced syntax
    const brokenSyntax = orig.replace(
      'const q = `SELECT * FROM items WHERE id = ${req.query.id}`;',
      'const q = "SELECT * FROM items WHERE id = ?"; // unclosed ( {',
    ).replace(/\}$/, '');
    const resSyntaxFail = await verifyAppliedCodeRepair({
      filePath: 'src/query.ts',
      originalContent: orig,
      repairedContent: brokenSyntax,
      finding,
    });
    assert.equal(resSyntaxFail.outcome, 'failed');
    assert.equal(resSyntaxFail.syntaxValid, false);
    assert.ok(resSyntaxFail.errors.length > 0);
  });

  it('throws 422 AI_PROVIDER_UNCONFIGURED instead of 503 when no AI keys exist, and 400 on path traversal', async () => {
    await assert.rejects(
      () =>
        generateCodeFixSuggestion({
          filePath: '../secrets.ts',
          fileContent: 'const x = 1;',
          finding: {
            id: 'f_path',
            ruleId: 'SEC-TEST',
            title: 'Test',
            description: 'Desc',
            severity: 'high',
            startLine: 1,
            endLine: 1,
            recommendation: 'Fix',
          },
        }),
      (err: unknown) => err instanceof AiServiceError && err.status === 400 && err.code === 'INVALID_PATH',
    );

    const prevGemini = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    try {
      await assert.rejects(
        () =>
          generateCodeFixSuggestion({
            filePath: 'src/app.ts',
            fileContent: 'const x = eval(userInput);',
            finding: {
              id: 'f_ai',
              ruleId: 'SEC-EVAL-001',
              title: 'Unsafe eval',
              description: 'Avoid eval',
              severity: 'critical',
              startLine: 1,
              endLine: 1,
              recommendation: 'Use JSON.parse',
            },
          }),
        (err: unknown) =>
          err instanceof AiServiceError && err.status === 422 && err.code === 'AI_PROVIDER_UNCONFIGURED',
      );
    } finally {
      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
      if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
    }
  });

  it('exposes authenticated POST /api/code/repair/verify Express endpoint returning live verification results', async () => {
    const app = await createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Unauthenticated request must be rejected with 401
      const unauthRes = await fetch(`${baseUrl}/api/code/repair/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
        },
        body: JSON.stringify({
          filePath: 'src/test.ts',
          originalContent: 'eval(x);',
          repairedContent: 'JSON.parse(x);',
          finding: { id: 'f1', ruleId: 'SEC-EVAL-001', title: 'Unsafe eval', startLine: 1, endLine: 1 },
        }),
      });
      assert.equal(unauthRes.status, 401);

      // Sign in as guest to obtain real authenticated session cookie
      const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
        },
        body: JSON.stringify({}),
      });
      assert.equal(guestRes.status, 201);
      const setCookieHeader = guestRes.headers.get('set-cookie') || '';
      const cookiePair = setCookieHeader.split(';')[0];
      assert.ok(cookiePair.includes('prism_session='));

      const origCode = 'export function parse(v: string) { return eval(v); }\n';
      const fixedCode = 'export function parse(v: string) { return JSON.parse(v); }\n';
      const scanRes = await fetch(`${baseUrl}/api/code/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          sourceLabel: 'Repair Test',
          includeAiSummary: false,
          files: [{ path: 'src/evalCheck.ts', content: origCode }],
        }),
      });
      assert.equal(scanRes.status, 200);
      const scanPayload = (await scanRes.json()) as { ok: boolean; report: { findings: CodeFinding[] } };
      const evalFinding = scanPayload.report.findings.find(
        (f) => /eval/i.test(f.title) || /eval/i.test(f.snippet),
      );
      assert.ok(evalFinding, 'Expected deterministic finding for eval()');

      const verifyRes = await fetch(`${baseUrl}/api/code/repair/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          filePath: 'src/evalCheck.ts',
          originalContent: origCode,
          repairedContent: fixedCode,
          finding: {
            id: evalFinding.id,
            ruleId: evalFinding.ruleId,
            title: evalFinding.title,
            description: evalFinding.description,
            severity: evalFinding.severity,
            startLine: evalFinding.startLine,
            endLine: evalFinding.endLine,
            snippet: evalFinding.snippet,
          },
        }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyPayload = (await verifyRes.json()) as {
        ok: boolean;
        verification: { outcome: string; findingResolved: boolean; syntaxValid: boolean };
      };
      assert.equal(verifyPayload.verification.outcome, 'verified_fixed');
      assert.equal(verifyPayload.verification.findingResolved, true);
      assert.equal(verifyPayload.verification.syntaxValid, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('deterministically generates and verifies manifest upgrades only when OSV provides an explicit fixedVersion', async () => {
    const pkgJson = JSON.stringify(
      {
        name: 'vuln-sample',
        version: '1.0.0',
        dependencies: {
          lodash: '^4.17.15',
          express: '^4.18.2',
        },
      },
      null,
      2,
    );
    const pkgFile = makeSampleFile('package.json', pkgJson);
    const depFinding = makeFinding({
      id: 'dep_lodash',
      agent: 'dependencies',
      ruleId: 'GHSA-jf85-cpcp-j695',
      title: 'Prototype Pollution in lodash@4.17.15',
      severity: 'high',
      filePath: 'package.json',
      startLine: 5,
      endLine: 5,
      snippet: '"lodash": "^4.17.15"',
      recommendation: 'Upgrade lodash to version 4.17.21 (or later).',
    });

    const clsFixable = classifyFindingForRepair(depFinding, [pkgFile]);
    assert.equal(clsFixable.eligibility, 'auto_fixable');

    const fix = await generateCodeFixSuggestion({
      filePath: 'package.json',
      fileContent: pkgJson,
      finding: depFinding,
    });
    assert.equal(fix.provider, 'osv-deterministic');
    assert.equal(fix.validation?.valid, true);
    assert.ok(fix.fixedFileContent.includes('^4.17.21'));

    const verify = await verifyAppliedCodeRepair({
      filePath: 'package.json',
      originalContent: pkgJson,
      repairedContent: fix.fixedFileContent,
      finding: depFinding,
    });
    assert.equal(verify.outcome, 'verified_fixed');
    assert.equal(verify.findingResolved, true);

    const noFixedVersionFinding = makeFinding({
      id: 'dep_unfixed',
      agent: 'dependencies',
      ruleId: 'GHSA-0000-0000-0000',
      filePath: 'package.json',
      startLine: 5,
      endLine: 5,
      recommendation: 'Monitor advisory for an upcoming release.',
    });
    const clsManual = classifyFindingForRepair(noFixedVersionFinding, [pkgFile]);
    assert.equal(clsManual.eligibility, 'manual_review');
  });
});

describe('Phase 9/10 Regression ? Repair Consistency (3 Planned / 3 Applied), Diffs & Structured Explanations', () => {
  it('pairs 3 planned repairs (including adjacent QUAL-VAR on line 4 and PERF-ASYNC on lines 5-6) without hijack and passes Phase 8 verification', async () => {
    const fixtureFiles = [
      {
        path: 'src/service.ts',
        content: [
          'export async function loadDashboard(userId: string) {',
          '  var tag = "v1";',
          '  const profile = await fetch(`/api/users/${userId}`);',
          '  const stats = await fetch(`/api/stats/${userId}`);',
          '  return { tag, profile, stats };',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/tls.ts',
        content: 'export const tlsOpts = { rejectUnauthorized: false };\n',
      },
    ];

    const coordOut = await analyzeWithDeterministicCoordinator({
      files: fixtureFiles,
      rootLabel: 'three-planned-regression',
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const uiFindings = toLegacyCodeFindings(coordOut.coordinator.findings);
    const planBatch = createDeterministicRepairPlan({
      coordinatorReport: coordOut.coordinator,
      files: fixtureFiles,
      workspaceId: 'ws-three-planned',
    });
    const fixSuggestions = toLegacyCodeFixSuggestions(planBatch, fixtureFiles);
    assert.equal(planBatch.plans.length, 3, 'Expected 3 planned repairs (var, sequential await, tls)');
    assert.equal(fixSuggestions.length, 3);

    const { matchedByCandidateId } = matchPlannedFixesToCandidates({
      candidates: uiFindings,
      fixSuggestions,
    });
    const pairedFixes = Object.values(matchedByCandidateId).map((m) => m.fix);
    assert.equal(pairedFixes.length, 3, 'All 3 planned repairs must pair 1:1 without adjacent line overwrite');

    const projFiles = fixtureFiles.map((x) => makeSampleFile(x.path, x.content));
    const conflictCheck = detectPatchConflicts(pairedFixes, projFiles, [], {});
    assert.equal(conflictCheck.conflictingIds.size, 0);

    const applied = applyNonConflictingPatches({
      fixes: pairedFixes,
      currentFiles: projFiles,
      dirtyPaths: [],
      fixLedger: {},
    });
    assert.equal(applied.appliedIds.length, 3, 'All 3 approved fixes must apply cleanly');

    const planIdByFinding: Record<string, string> = {};
    for (const p of planBatch.plans) {
      for (const fid of p.sourceFindingIds) planIdByFinding[fid] = p.repairId;
    }
    const approvedPlans = selectApprovedDeterministicPlans({
      plans: planBatch.plans,
      appliedFindingIds: applied.appliedIds,
      findingToPlanIdMap: planIdByFinding,
    });
    assert.equal(approvedPlans.length, 3);

    const approvedIds = approvedPlans.map((p) => p.repairId);
    const scopedBatch = { ...planBatch, plans: approvedPlans };
    const applyOut = applyDeterministicRepairPlan({
      workspaceId: 'ws-three-planned',
      ownerUserId: 'test-user',
      planBatch: scopedBatch,
      approvedRepairIds: approvedIds,
      explicitApproval: true,
      originalFiles: fixtureFiles,
    });

    const verifyReport = await verifyRepairsIndependently({
      originalWorkspaceId: 'ws-three-planned',
      repairedWorkspaceId: 'ws-three-planned:repaired',
      ownerUserId: 'test-user',
      requestOwnerUserId: 'test-user',
      repairPlanBatch: scopedBatch,
      repairResults: applyOut.results,
      approvedRepairIds: approvedIds,
      originalFiles: fixtureFiles,
      repairedFiles: applied.nextFiles.map((nf) => ({ path: nf.path, content: nf.content, language: nf.language })),
      executeTests: false,
    });

    assert.equal(verifyReport.overallVerdict, 'verified');
    assert.equal(verifyReport.verifiedRepairs, 3);
    const uiOutcome = reconcileBatchVerificationOutcome({
      counts: {
        planned: 3,
        approved: 3,
        applied: 3,
        rejected: 0,
        conflicts: 0,
        legacyVerified: 3,
        legacyUnverified: 0,
        legacyFailed: 0,
      },
      modifiedFilesCount: applied.modifiedFilePaths.length,
      independentReport: {
        verificationId: verifyReport.verificationId,
        engineVersion: verifyReport.engineVersion,
        verdictRuleVersion: verifyReport.verdictRuleVersion,
        externalLlmUsed: false,
        readOnlyVerified: verifyReport.readOnlyVerified,
        status: verifyReport.status,
        overallVerdict: verifyReport.overallVerdict,
        totalRepairsExamined: verifyReport.totalRepairsExamined,
        verifiedRepairs: verifyReport.verifiedRepairs,
        partiallyVerifiedRepairs: verifyReport.partiallyVerifiedRepairs,
        failedRepairs: verifyReport.failedRepairs,
        inconclusiveRepairs: verifyReport.inconclusiveRepairs,
        blockedRepairs: verifyReport.blockedRepairs,
        regressionsDetected: verifyReport.regressionsDetected,
        findingsResolved: verifyReport.findingsResolved,
        findingsRemaining: verifyReport.findingsRemaining,
        newFindingsIntroduced: verifyReport.newFindingsIntroduced,
        snapshotComparison: {
          originalFileCount: fixtureFiles.length,
          repairedFileCount: applied.nextFiles.length,
          modifiedFiles: verifyReport.snapshotComparison.modifiedFiles,
          addedFiles: verifyReport.snapshotComparison.addedFiles,
          deletedFiles: verifyReport.snapshotComparison.deletedFiles,
          unexpectedModifiedFiles: verifyReport.snapshotComparison.unexpectedModifiedFiles,
          unexpectedAddedFiles: verifyReport.snapshotComparison.unexpectedAddedFiles,
          unexpectedDeletedFiles: verifyReport.snapshotComparison.unexpectedDeletedFiles,
          boundaryErrors: verifyReport.snapshotComparison.boundaryErrors,
        },
        patchIntegrity: {
          passed: verifyReport.patchIntegrity.passed,
          ownershipValid: verifyReport.patchIntegrity.ownershipValid,
          trustedPhase7Metadata: false,
          issues: verifyReport.patchIntegrity.issues,
          verifiedRepairCount: verifyReport.patchIntegrity.verifiedRepairCount,
        },
        repairVerifications: verifyReport.repairVerifications.map((r) => ({
          repairId: r.repairId,
          originalFindingIds: r.originalFindingIds,
          repairStrategyId: r.repairStrategyId,
          filePath: r.filePath,
          verdict: r.verdict,
          explanation: r.explanation,
          findingComparisons: r.findingComparisons,
          regressions: r.regressions,
          limitations: r.limitations,
        })),
        repairedFindingsClassified: verifyReport.repairedFindingsClassified,
        syntaxResults: verifyReport.syntaxResults.map((s) => ({
          filePath: s.filePath,
          language: s.language,
          supported: s.supported,
          valid: s.valid,
          errors: s.errors.map((errMsg) => ({ line: null, message: errMsg })),
        })),
        testResults: {
          requested: verifyReport.testResults.requested,
          newlyPassing: verifyReport.testResults.newlyPassing,
          stillFailing: verifyReport.testResults.stillFailing,
          newlyFailing: verifyReport.testResults.newlyFailing,
          summary: verifyReport.testResults.summary,
        },
        limitations: verifyReport.limitations,
        warnings: verifyReport.warnings,
        durationMs: verifyReport.durationMs,
      },
    });
    assert.equal(uiOutcome.tone, 'success');
    assert.equal(uiOutcome.summaryCounts.planned, 3);
    assert.equal(uiOutcome.summaryCounts.applied, 3);
    assert.equal(uiOutcome.summaryCounts.verified, 3);
  });

  it('never marks partially verified or failed reconciliation as green success and builds 11-element structured explanations + line diffs', () => {
    const partialUi = reconcileBatchVerificationOutcome({
      counts: {
        planned: 3,
        approved: 2,
        applied: 2,
        rejected: 1,
        conflicts: 0,
        legacyVerified: 2,
        legacyUnverified: 0,
        legacyFailed: 0,
      },
      modifiedFilesCount: 1,
      independentReport: {
        verificationId: 'ver_partial',
        engineVersion: 'v1',
        verdictRuleVersion: 'v1',
        externalLlmUsed: false,
        readOnlyVerified: true,
        status: 'partial',
        overallVerdict: 'partially_verified',
        totalRepairsExamined: 2,
        verifiedRepairs: 1,
        partiallyVerifiedRepairs: 1,
        failedRepairs: 0,
        inconclusiveRepairs: 0,
        blockedRepairs: 0,
        regressionsDetected: 0,
        findingsResolved: 1,
        findingsRemaining: 1,
        newFindingsIntroduced: 0,
        snapshotComparison: {
          originalFileCount: 1,
          repairedFileCount: 1,
          modifiedFiles: ['a.ts'],
          addedFiles: [],
          deletedFiles: [],
          unexpectedModifiedFiles: [],
          unexpectedAddedFiles: [],
          unexpectedDeletedFiles: [],
          boundaryErrors: [],
        },
        patchIntegrity: { passed: true, ownershipValid: true, trustedPhase7Metadata: false, issues: [], verifiedRepairCount: 2 },
        repairVerifications: [],
        repairedFindingsClassified: [],
        syntaxResults: [],
        testResults: { requested: false, newlyPassing: false, stillFailing: false, newlyFailing: false, summary: 'skipped' },
        limitations: [],
        warnings: [],
        durationMs: 10,
      },
    });
    assert.equal(partialUi.tone, 'warning');
    assert.equal(partialUi.summaryCounts.rejected, 1);

    const sampleFile = makeSampleFile('src/varCase.ts', 'const a = 1;\nvar count = 5;\nexport const total = a + count;\n');
    const sampleFinding = makeFinding({
      id: 'qf_var_1',
      agent: 'quality',
      ruleId: 'QUAL-VAR-001',
      title: 'Use block-scoped const instead of var',
      severity: 'low',
      filePath: 'src/varCase.ts',
      startLine: 2,
      endLine: 2,
      startColumn: 3,
    });
    const structured = buildStructuredFindingExplanation(sampleFinding, [sampleFile], {
      findingId: 'qf_var_1',
      filePath: 'src/varCase.ts',
      startLine: 2,
      endLine: 2,
      explanation: 'Replace var with const',
      whyFixWorks: 'const enforces block scoping cleanly.',
      originalSnippet: 'var count = 5;',
      fixedSnippet: 'const count = 5;',
      fixedFileContent: 'const a = 1;\nconst count = 5;\nexport const total = a + count;\n',
      model: 'REP-QUAL-VAR',
      durationMs: 1,
    });
    assert.equal(structured.locationLabel, 'src/varCase.ts:2 (col 3)');
    assert.equal(structured.problematicCode, 'var count = 5;');
    assert.equal(structured.fixedCode, 'const count = 5;');
    assert.equal(structured.contextBefore[0]?.text, 'const a = 1;');
    assert.equal(structured.contextAfter[0]?.text, 'export const total = a + count;');

    const unified = computeLineDiff('a\nold\nb', 'a\nnew\nb', 10);
    assert.deepEqual(
      unified.map((r) => `${r.kind}:${r.oldLine ?? '-'}:${r.newLine ?? '-'}:${r.text}`),
      ['context:10:10:a', 'removed:11:-:old', 'added:-:11:new', 'context:12:12:b'],
    );
    const split = buildSplitDiffRows(unified);
    assert.equal(split[1]?.left.kind, 'removed');
    assert.equal(split[1]?.right.kind, 'added');
    assert.equal(formatDetailedRepairStatusLabel('verified_fixed'), 'Fixed and verified');
    assert.equal(formatDetailedRepairStatusLabel('applied_not_verified'), 'Fixed, but verification incomplete');
    assert.equal(formatDetailedRepairStatusLabel('failed'), 'Repair failed');
    assert.equal(formatDetailedRepairStatusLabel('manual_review_required'), 'Manual intervention required');
    assert.equal(
      formatDetailedRepairStatusLabel('manual_review_required', 'manual_review', 'Unsupported language'),
      'Not eligible for automatic repair',
    );
  });
});
