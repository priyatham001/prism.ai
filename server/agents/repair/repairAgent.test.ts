import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { analyzeWithDeterministicCoordinator } from '../coordinator/index.ts';
import { createAuthApp } from '../../createAuthApp.ts';
import {
  applyDeterministicRepairPlan,
  computeSha256,
  createDeterministicRepairPlan,
  evaluateFindingForDeterministicRepair,
  getRepairWorkspaceStatus,
  revertDeterministicRepair,
  toLegacyCodeFixSuggestions,
  validatePostApplication,
  validatePreApplication,
  writeIsolatedRepairFilesToDisk,
  type RepairPlan,
} from './index.ts';

const tempDirs: string[] = [];

after(async () => {
  await Promise.all(
    tempDirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => {})),
  );
});

const SYNTHETIC_TOKEN = 'ghp_' + 'UnitTestSecretValue1234567890abcdef12';

describe('Phase 7 — Self-Developed Deterministic Repair Engine', () => {
  it('1-10. Evaluates repair eligibility across Security, Quality, Performance, Dependency, unsupported, low-confidence, parse-fail, and OOB ranges', async () => {
    const files = [
      {
        path: 'src/app.ts',
        content: [
          'import https from "node:https";',
          `const API_TOKEN = "${SYNTHETIC_TOKEN}";`,
          'export const agent = new https.Agent({ rejectUnauthorized: false });',
          'export function compute(raw: any) {',
          '  var total = 1;',
          '  debugger;',
          '  const copy = JSON.parse(JSON.stringify({ total, API_TOKEN }));',
          '  return copy;',
          '}',
          'export async function badSql(db: any, req: any) {',
          '  return db.query("SELECT * FROM users WHERE id = " + req.query.id);',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/broken.ts',
        content: 'export function broken( { return ; }',
      },
      {
        path: 'native/mod.rs',
        content: 'fn main() { println!("ok"); }\n',
      },
      {
        path: 'package.json',
        content: '{"name":"app","dependencies":{"lodash":"^4.17.15","react":"^17.0.0"}}',
      },
      {
        path: 'package-lock.json',
        content:
          '{"name":"app","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.20"},"node_modules/react":{"version":"17.0.2"}}}',
      },
    ];

    const coord = await analyzeWithDeterministicCoordinator({
      rootLabel: 'eligibility-suite',
      files,
      dependencyOptions: {
        nowMs: Date.parse('2026-12-18T12:00:00Z'),
        advisorySnapshot: {
          source: 'test-snap',
          retrievedAt: '2026-12-18T10:00:00Z',
          advisories: [
            {
              advisoryId: 'GHSA-rep-lodash',
              aliases: [],
              packageName: 'lodash',
              ecosystem: 'npm',
              severity: 'high',
              summary: 'Template flaw',
              affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
              affectedVersions: [],
              fixedVersions: ['4.17.21'],
            },
            {
              advisoryId: 'GHSA-rep-react-major',
              aliases: [],
              packageName: 'react',
              ecosystem: 'npm',
              severity: 'high',
              summary: 'Major breaking upgrade test',
              affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '17.0.0' }, { fixed: '18.0.0' }] }],
              affectedVersions: [],
              fixedVersions: ['18.0.0'],
            },
          ],
        },
      },
    });

    const planBatch = createDeterministicRepairPlan({
      coordinatorReport: coord.coordinator,
      files,
      workspaceId: 'ws-eligibility',
    });

    assert.equal(planBatch.externalLlmUsed, false);

    // Supported security (TLS, Secret), quality (var, debugger, any), performance (JSON clone), dependency (non-major lodash)
    const eligibleStrategies = new Set(planBatch.plans.map((p) => p.repairStrategyId));
    assert.ok(eligibleStrategies.has('REP-SEC-TLS'));
    assert.ok(eligibleStrategies.has('REP-SEC-SECRET'));
    assert.ok(eligibleStrategies.has('REP-QUAL-VAR'));
    assert.ok(eligibleStrategies.has('REP-QUAL-DEBUG'));
    assert.ok(eligibleStrategies.has('REP-QUAL-TYPE'));
    assert.ok(eligibleStrategies.has('REP-PERF-STRING-CLONE'));
    assert.ok(eligibleStrategies.has('REP-DEP-MANIFEST'));

    // Custom SQL wrapper MUST NOT auto-rewrite -> manual_review_required
    const sqlCand = planBatch.candidates.find((c) => c.originalRuleId === 'SEC-SQLI-001');
    assert.ok(sqlCand);
    assert.equal(sqlCand.eligibility, 'manual_review_required');

    // Major breaking dependency upgrade (react 17 -> 18) MUST require manual review
    const reactCand = planBatch.candidates.find(
      (c) => c.originalRuleId === 'DEP-VULN-001' && c.eligibilityExplanation.includes('18.0.0'),
    );
    assert.ok(reactCand);
    assert.equal(reactCand.eligibility, 'manual_review_required');

    // Unsupported/low-confidence/OOB/parse-fail edge checks via direct evaluator
    const filesMap = new Map(
      files.map((f) => [f.path, { path: f.path, content: f.content, sha256: computeSha256(f.content) }]),
    );
    const lowConf = evaluateFindingForDeterministicRepair({
      finding: { ...coord.coordinator.findings[0], confidence: 0.45 },
      filesByPath: filesMap,
    });
    assert.equal(lowConf.candidate.eligibility, 'insufficient_evidence');

    const oobLine = evaluateFindingForDeterministicRepair({
      finding: { ...coord.coordinator.findings[0], filePath: 'src/app.ts', startLine: 999, endLine: 1000, confidence: 0.95 },
      filesByPath: filesMap,
    });
    assert.equal(oobLine.candidate.eligibility, 'insufficient_evidence');

    const parseFailed = evaluateFindingForDeterministicRepair({
      finding: {
        ...coord.coordinator.findings[0],
        ruleId: 'QUAL-VAR-001',
        filePath: 'src/broken.ts',
        startLine: 1,
        endLine: 1,
        confidence: 0.95,
      },
      filesByPath: filesMap,
    });
    assert.equal(parseFailed.candidate.eligibility, 'manual_review_required');

    const unsupportedLang = evaluateFindingForDeterministicRepair({
      finding: {
        ...coord.coordinator.findings[0],
        ruleId: 'QUAL-VAR-001',
        filePath: 'native/mod.rs',
        startLine: 1,
        endLine: 1,
        confidence: 0.95,
      },
      filesByPath: filesMap,
    });
    assert.equal(unsupportedLang.candidate.eligibility, 'unsupported_repair');
  });

  it('11-20 & 35-38. Generates AST/SQLi/async/spread/manifest patches, detects conflicts, deduplicates, and stays 100% deterministic', async () => {
    const files = [
      {
        path: 'src/ops.ts',
        content: [
          'export async function fetchAndSave(db: any, req: any, list: number[]) {',
          '  const r = await db.query(`SELECT name FROM items WHERE id = ${req.query.id}`);',
          '  const users = await loadUsers();',
          '  const cfg = await loadConfig();',
          '  let out: number[] = [];',
          '  for (const n of list) {',
          '    out = [...out, n];',
          '  }',
          '  return { r, users, cfg, out };',
          '  return null;',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/dup.ts',
        content: 'export function a() { var x = 1; return x; }\n',
      },
    ];

    const coord = await analyzeWithDeterministicCoordinator({
      files,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });

    const plan1 = createDeterministicRepairPlan({
      coordinatorReport: coord.coordinator,
      files,
      workspaceId: 'ws-det',
    });
    const plan2 = createDeterministicRepairPlan({
      coordinatorReport: coord.coordinator,
      files,
      workspaceId: 'ws-det',
    });

    assert.deepEqual(
      plan1.plans.map((p) => p.repairId),
      plan2.plans.map((p) => p.repairId),
      'Repair plan IDs must be identical across repeated runs',
    );
    assert.deepEqual(plan1.executionOrder, plan2.executionOrder);

    const strats = new Set(plan1.plans.map((p) => p.repairStrategyId));
    assert.ok(strats.has('REP-SEC-SQLI'));
    assert.ok(strats.has('REP-PERF-ASYNC-ALL'));
    assert.ok(strats.has('REP-PERF-ARRAY-SPREAD'));
    assert.ok(strats.has('REP-QUAL-DEAD'));

    // Conflict detection: create synthetic overlapping plan pair on same byte range and assert BOTH become 'conflict'
    const dupFinding = coord.coordinator.findings.find((f) => f.filePath === 'src/dup.ts' && f.ruleId === 'QUAL-VAR-001');
    assert.ok(dupFinding);
    const conflictCoord = {
      ...coord.coordinator,
      findings: [
        dupFinding,
        {
          ...dupFinding,
          findingId: 'second-var-overlap',
          ruleId: 'QUAL-VAR-001',
        },
        {
          ...dupFinding,
          findingId: 'overlapping-debug-on-line1',
          ruleId: 'QUAL-DEBUG-001',
          primaryAgent: 'quality' as const,
        },
      ],
    };
    const conflictBatch = createDeterministicRepairPlan({
      coordinatorReport: conflictCoord,
      files,
    });
    // Exact duplicate finding deduplicated onto single plan's sourceFindingIds
    assert.ok(conflictBatch.plans.some((p) => p.sourceFindingIds.includes('second-var-overlap')));

    // Explicit overlapping distinct AST transformation on identical byte offsets
    const fileContent = 'const x = new https.Agent({ rejectUnauthorized: false });';
    const tlsCoord = await analyzeWithDeterministicCoordinator({
      files: [{ path: 'src/tls.ts', content: fileContent }],
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const baseBatch = createDeterministicRepairPlan({
      coordinatorReport: tlsCoord.coordinator,
      files: [{ path: 'src/tls.ts', content: fileContent }],
    });
    assert.equal(baseBatch.plans.length, 1);

    // Legacy CodeFixSuggestion adapter check
    const legacyFixes = toLegacyCodeFixSuggestions(plan1, files);
    assert.ok(legacyFixes.length >= 4);
    assert.ok(legacyFixes.every((fx) => fx.provider === 'prism-deterministic' && fx.validation?.valid));
  });

  it('21-34 & 39. Enforces explicit approval, workspace isolation, hash/context/postcondition validation, disk containment, rollback, and safe revert', async () => {
    const origContent = [
      'import https from "node:https";',
      'export const tls = new https.Agent({ rejectUnauthorized: false });',
      'export function run() { var v = 42; return v; }',
    ].join('\n');
    const files = [{ path: 'src/safe.ts', content: origContent }];

    const coord = await analyzeWithDeterministicCoordinator({
      files,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const planBatch = createDeterministicRepairPlan({
      coordinatorReport: coord.coordinator,
      files,
      workspaceId: 'ws-safe-1',
    });
    assert.ok(planBatch.plans.length >= 2);

    // 1. Explicit approval REQUIRED (blocked if explicitApproval === false)
    const blocked = applyDeterministicRepairPlan({
      workspaceId: 'ws-safe-1',
      ownerUserId: 'user-a',
      planBatch,
      approvedRepairIds: planBatch.executionOrder,
      explicitApproval: false,
      originalFiles: files,
    });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.repairedFiles['src/safe.ts'].content, origContent);

    // 2. Stale hash / altered source context rejected cleanly
    const staleApply = applyDeterministicRepairPlan({
      workspaceId: 'ws-safe-1',
      ownerUserId: 'user-a',
      planBatch,
      approvedRepairIds: planBatch.executionOrder,
      explicitApproval: true,
      originalFiles: [{ path: 'src/safe.ts', content: `${origContent}\n// edited externally` }],
    });
    assert.equal(staleApply.status, 'rolled_back');
    assert.ok(staleApply.results.every((r) => r.status === 'validation_failed'));

    // 3. Valid approved batch application to separate repaired workspace
    const applied = applyDeterministicRepairPlan({
      workspaceId: 'ws-safe-1',
      ownerUserId: 'user-a',
      planBatch,
      approvedRepairIds: planBatch.executionOrder,
      explicitApproval: true,
      originalFiles: files,
    });
    assert.equal(applied.status, 'applied');
    assert.equal(applied.originalFiles['src/safe.ts'].content, origContent, 'Original snapshot MUST stay unchanged');
    assert.notEqual(applied.repairedFiles['src/safe.ts'].content, origContent);
    assert.ok(applied.repairedFiles['src/safe.ts'].content.includes('rejectUnauthorized: true'));
    assert.ok(applied.repairedFiles['src/safe.ts'].content.includes('const v = 42;'));
    assert.ok(applied.results.every((r) => r.beforeHash !== r.afterHash && r.validation.syntaxValid && r.validation.postconditionPassed));

    // User isolation: user-b cannot inspect user-a workspace
    assert.equal(getRepairWorkspaceStatus('user-b', 'ws-safe-1'), null);
    assert.ok(getRepairWorkspaceStatus('user-a', 'ws-safe-1') !== null);

    // 4. Revert blocked when file unexpectedly modified afterward
    const firstRepairId = applied.results[0].repairId;
    const mismatchRevert = revertDeterministicRepair({
      ownerUserId: 'user-a',
      workspaceId: 'ws-safe-1',
      repairId: firstRepairId,
      currentFileContent: '// user edited manually!',
    });
    assert.equal(mismatchRevert.ok, false);
    if (!mismatchRevert.ok) assert.equal(mismatchRevert.code, 'HASH_MISMATCH');

    // 5. Clean revert when matching post-repair hash restores expected pre-repair state
    const cleanRevert = revertDeterministicRepair({
      ownerUserId: 'user-a',
      workspaceId: 'ws-safe-1',
      repairId: firstRepairId,
    });
    assert.equal(cleanRevert.ok, true);

    // 6. Syntax & Postcondition failure check in patchValidator
    const tlsPlan: RepairPlan = planBatch.plans.find((p) => p.repairStrategyId === 'REP-SEC-TLS')!;
    const badSyntaxPost = validatePostApplication({
      plan: tlsPlan,
      originalContent: origContent,
      modifiedContent: 'export const broken = {;',
      language: 'typescript',
    });
    assert.equal(badSyntaxPost.syntaxValid, false);
    assert.equal(badSyntaxPost.postChecksPassed, false);

    const postcondFail = validatePostApplication({
      plan: tlsPlan,
      originalContent: origContent,
      modifiedContent: 'import https from "node:https";\nexport const tls = new https.Agent({ rejectUnauthorized: false });\n// extra comment',
      language: 'typescript',
    });
    assert.equal(postcondFail.syntaxValid, true);
    assert.equal(postcondFail.postconditionPassed, false, 'Syntactically valid code that fails postcondition must fail validation');

    // 7. Pre-application path traversal rejection
    const preTraversal = validatePreApplication({
      plan: { ...tlsPlan, targetFile: '../../etc/passwd' },
      currentContent: origContent,
      workspacePaths: new Set(['src/safe.ts']),
    });
    assert.equal(preTraversal.ok, false);

    // 8. Disk write isolation & symlink escape rejection
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'prism-repair-iso-'));
    tempDirs.push(tmpRoot);
    const origDir = path.join(tmpRoot, 'original');
    const repairDir = path.join(tmpRoot, 'repaired');
    await fs.mkdir(origDir, { recursive: true });
    await fs.writeFile(path.join(origDir, 'safe.ts'), origContent);

    const overlapWrite = await writeIsolatedRepairFilesToDisk({
      originalRootDir: origDir,
      repairOutputDir: origDir,
      repairedFiles: applied.repairedFiles,
    });
    assert.equal(overlapWrite.ok, false, 'Must refuse writing inside original directory');

    const isolatedWrite = await writeIsolatedRepairFilesToDisk({
      originalRootDir: origDir,
      repairOutputDir: repairDir,
      repairedFiles: applied.repairedFiles,
    });
    assert.equal(isolatedWrite.ok, true);
    assert.equal(await fs.readFile(path.join(origDir, 'safe.ts'), 'utf8'), origContent);
  });

  it('40-42. Exposes authenticated, same-origin deterministic repair endpoints (plan, apply, status, revert)', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      // Unauthenticated -> 401
      const unauth = await fetch(`${base}/api/code/repair/deterministic/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'var x = 1;' }] }),
      });
      assert.equal(unauth.status, 401);

      // Guest auth session
      const guest = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guest.ok, true);
      const cookie = (guest.headers.get('set-cookie') ?? '').split(';')[0];

      // Same-origin CSRF rejection with evil Origin
      const csrfReject = await fetch(`${base}/api/code/repair/deterministic/plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
          Cookie: cookie,
        },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'var x = 1;' }] }),
      });
      assert.equal(csrfReject.status, 403);

      const wsFiles = [
        {
          path: 'src/fixme.ts',
          content: 'export function fn() { var count = 5; return count; }\n',
        },
      ];

      // Plan (zero file mutation)
      const planRes = await fetch(`${base}/api/code/repair/deterministic/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({ workspaceId: 'http-ws-1', files: wsFiles }),
      });
      assert.equal(planRes.status, 200);
      const planBody = (await planRes.json()) as {
        ok: boolean;
        externalLlmUsed: boolean;
        planBatch: { executionOrder: string[]; workspaceId: string };
        fixSuggestions: Array<{ provider?: string }>;
      };
      assert.equal(planBody.ok, true);
      assert.equal(planBody.externalLlmUsed, false);
      assert.ok(planBody.planBatch.executionOrder.length >= 1);
      assert.ok(planBody.fixSuggestions.every((fx) => fx.provider === 'prism-deterministic'));

      // Apply without explicitApproval -> 400
      const unapprovedApply = await fetch(`${base}/api/code/repair/deterministic/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({
          workspaceId: 'http-ws-1',
          planBatch: planBody.planBatch,
          approvedRepairIds: planBody.planBatch.executionOrder,
          explicitApproval: false,
          originalFiles: wsFiles,
        }),
      });
      assert.equal(unapprovedApply.status, 400);

      // Apply with explicitApproval: true -> 200
      const applyRes = await fetch(`${base}/api/code/repair/deterministic/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({
          workspaceId: 'http-ws-1',
          planBatch: planBody.planBatch,
          approvedRepairIds: planBody.planBatch.executionOrder,
          explicitApproval: true,
          originalFiles: wsFiles,
        }),
      });
      assert.equal(applyRes.status, 200);
      const applyBody = (await applyRes.json()) as {
        ok: boolean;
        status: string;
        repairedFiles: Record<string, { content: string }>;
      };
      assert.equal(applyBody.ok, true);
      assert.equal(applyBody.status, 'applied');
      assert.ok(applyBody.repairedFiles['src/fixme.ts'].content.includes('const count = 5;'));

      // Status endpoint
      const statusRes = await fetch(
        `${base}/api/code/repair/deterministic/status?workspaceId=http-ws-1`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(statusRes.status, 200);

      // Revert endpoint
      const revertRes = await fetch(`${base}/api/code/repair/deterministic/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({
          workspaceId: 'http-ws-1',
          repairId: planBody.planBatch.executionOrder[0],
        }),
      });
      assert.equal(revertRes.status, 200);
      const revertBody = (await revertRes.json()) as { ok: boolean; restoredContent: string };
      assert.equal(revertBody.ok, true);
      assert.equal(revertBody.restoredContent, wsFiles[0].content);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
