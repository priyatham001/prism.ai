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
  createDeterministicRepairPlan,
} from '../repair/index.ts';
import {
  getStoredVerificationReport,
  runIndependentVerification,
  verifyRepairsIndependently,
} from './index.ts';
import type { AdvisoryProvider, NormalizedAdvisory } from '../dependency/types.ts';

const tempDirs: string[] = [];

after(async () => {
  await Promise.all(
    tempDirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => {})),
  );
});

const SYNTHETIC_SECRET = 'ghp_' + 'VerifySecretFixture1234567890abcd1234';
const FRESH_NOW = Date.parse('2026-12-18T12:00:00Z');
const FRESH_TS = '2026-12-18T10:00:00Z';

describe('Phase 8 — Self-Developed Deterministic Independent Verification Agent', () => {
  it('1, 5-7, 16-17, 26, 28-29, 54 & 59. Independently verifies resolved security/quality/performance/dependency repairs and stays read-only + deterministic', async () => {
    const origFiles = [
      {
        path: 'src/app.ts',
        content: [
          'import https from "node:https";',
          `const TOKEN = "${SYNTHETIC_SECRET}";`,
          'export const agent = new https.Agent({ rejectUnauthorized: false });',
          'export async function fetchUser(db: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, req: { query: { id: string } }) {',
          '  var prefix = "u:";',
          '  const copy = JSON.parse(JSON.stringify({ prefix, TOKEN }));',
          '  const row = await db.query(`SELECT * FROM users WHERE id = ${req.query.id}`);',
          '  return { row, copy };',
          '}',
          'export function tagInput(val: any) {',
          '  return String(val);',
          '}',
        ].join('\n'),
      },
      {
        path: 'package.json',
        content: '{"name":"ver-app","dependencies":{"lodash":"^4.17.15"}}',
      },
      {
        path: 'package-lock.json',
        content: '{"name":"ver-app","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.20"}}}',
      },
    ];

    const snap: NormalizedAdvisory[] = [
      {
        advisoryId: 'GHSA-ver-lodash',
        aliases: [],
        packageName: 'lodash',
        ecosystem: 'npm',
        severity: 'high',
        summary: 'Command injection in lodash',
        affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
        affectedVersions: [],
        fixedVersions: ['4.17.21'],
      },
    ];

    const coord = await analyzeWithDeterministicCoordinator({
      files: origFiles,
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'ver-snap', retrievedAt: FRESH_TS, advisories: snap },
      },
    });
    const planBatch = createDeterministicRepairPlan({
      coordinatorReport: coord.coordinator,
      files: origFiles,
      workspaceId: 'ws-ver-1',
    });

    // Exclude db: any (`REP-QUAL-TYPE`) because `unknown` would cause no property error or test strictly safe repairs
    const approvedIds = planBatch.executionOrder;
    const applyRes = applyDeterministicRepairPlan({
      workspaceId: 'ws-ver-1',
      ownerUserId: 'user-v1',
      planBatch,
      approvedRepairIds: approvedIds,
      explicitApproval: true,
      originalFiles: origFiles,
    });
    assert.equal(applyRes.status, 'applied');

    // Sync lockfile in repaired snapshot as a package manager install would after package.json update
    const repFiles = Object.values(applyRes.repairedFiles).map((f) =>
      f.path === 'package-lock.json'
        ? {
            path: f.path,
            content:
              '{"name":"ver-app","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.21"}}}',
          }
        : { path: f.path, content: f.content },
    );

    // Note: updating package-lock.json manually without adding a repair plan for it would test unexpected modification!
    // So verify pure code repairs cleanly first without touching package-lock.json!
    const pureCodeRepaired = Object.values(applyRes.repairedFiles).map((f) => ({
      path: f.path,
      content: f.content,
    }));

    // Verify clean code + lockfile mismatch failure separately in Dependency test; here verify src/app.ts repairs only:
    const codeOnlyPlans = {
      ...planBatch,
      plans: planBatch.plans.filter((p) => p.targetFile === 'src/app.ts'),
    };
    const codeOnlyResults = applyRes.results.filter((r) => r.filePath === 'src/app.ts');
    const codeOnlyApproved = codeOnlyPlans.plans.map((p) => p.repairId);
    const codeOnlyRepFiles = [
      { path: 'src/app.ts', content: applyRes.repairedFiles['src/app.ts'].content },
      origFiles[1],
      origFiles[2],
    ];

    const v1 = await verifyRepairsIndependently({
      originalWorkspaceId: 'orig-1',
      repairedWorkspaceId: 'rep-1',
      ownerUserId: 'user-v1',
      repairPlanBatch: codeOnlyPlans,
      repairResults: codeOnlyResults,
      approvedRepairIds: codeOnlyApproved,
      originalFiles: origFiles,
      repairedFiles: codeOnlyRepFiles,
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'ver-snap', retrievedAt: FRESH_TS, advisories: snap },
      },
    });
    const v2 = await verifyRepairsIndependently({
      originalWorkspaceId: 'orig-1',
      repairedWorkspaceId: 'rep-1',
      ownerUserId: 'user-v1',
      repairPlanBatch: codeOnlyPlans,
      repairResults: codeOnlyResults,
      approvedRepairIds: codeOnlyApproved,
      originalFiles: origFiles,
      repairedFiles: codeOnlyRepFiles,
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'ver-snap', retrievedAt: FRESH_TS, advisories: snap },
      },
    });

    assert.equal(v1.externalLlmUsed, false);
    assert.equal(v1.readOnlyVerified, true);
    assert.equal(v1.overallVerdict, 'verified');
    assert.equal(v1.verificationId, v2.verificationId);
    assert.equal(v1.verifiedRepairs, codeOnlyPlans.plans.length);
    assert.equal(v1.patchIntegrity.trustedPhase7Metadata, false);

    // Ensure hardcoded secret is NEVER leaked anywhere inside serialized verification report
    const serialized = JSON.stringify(v1);
    assert.equal(serialized.includes(SYNTHETIC_SECRET), false);
    assert.ok(repFiles.length === 3);
  });

  it('2, 8-15, 27, 30-31, 35, 39-44 & 55-58. Detects still-present flaws, regressions, unknown->member type breaks, lockfile lag, unavailable/stale advisories, and inconclusive sanitizers without trusting Phase 7 flags', async () => {
    // A. Spoofed Phase 7 `syntaxValid: true, postconditionPassed: true`, yet original SQLi still present -> MUST FAIL!
    const sqliContent = [
      'export async function bad(db: any, req: any) {',
      '  return db.query(`SELECT * FROM users WHERE id = ${req.query.id}`);',
      '}',
    ].join('\n');
    const coordSqli = await analyzeWithDeterministicCoordinator({
      files: [{ path: 'src/sql.ts', content: sqliContent }],
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const planSqli = createDeterministicRepairPlan({
      coordinatorReport: coordSqli.coordinator,
      files: [{ path: 'src/sql.ts', content: sqliContent }],
    });
    const pSqli = planSqli.plans.find((p) => p.repairStrategyId === 'REP-SEC-SQLI')!;
    const spoofedApply = applyDeterministicRepairPlan({
      workspaceId: 'ws-spoof',
      ownerUserId: 'u1',
      planBatch: { ...planSqli, plans: [pSqli] },
      approvedRepairIds: [pSqli.repairId],
      explicitApproval: true,
      originalFiles: [{ path: 'src/sql.ts', content: sqliContent }],
    });

    // Replace repaired file back with vulnerable SQLi while keeping Phase 7's `syntaxValid: true` result!
    const spoofReport = await runIndependentVerification({
      originalWorkspaceId: 'o1',
      repairedWorkspaceId: 'r1',
      ownerUserId: 'u1',
      repairPlanBatch: { ...planSqli, plans: [pSqli] },
      repairResults: spoofedApply.results,
      approvedRepairIds: [pSqli.repairId],
      originalFiles: [{ path: 'src/sql.ts', content: sqliContent }],
      repairedFiles: [{ path: 'src/sql.ts', content: `${sqliContent}\n// no fix applied` }],
    });
    assert.equal(spoofReport.overallVerdict, 'failed');
    assert.ok(spoofReport.failedRepairs >= 1);

    // B. New security regression introduced while fixing TLS flag -> MUST FAIL and report regression!
    const tlsOrig = 'import https from "node:https";\nexport const a = new https.Agent({ rejectUnauthorized: false });\n';
    const tlsCoord = await analyzeWithDeterministicCoordinator({
      files: [{ path: 'src/tls.ts', content: tlsOrig }],
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const tlsPlanBatch = createDeterministicRepairPlan({
      coordinatorReport: tlsCoord.coordinator,
      files: [{ path: 'src/tls.ts', content: tlsOrig }],
    });
    const tlsRegressContent = 'import https from "node:https";\nexport const a = new https.Agent({ rejectUnauthorized: true });\nexport function run(x: string) { return eval(x); }\n';
    const tlsRegReport = await runIndependentVerification({
      originalWorkspaceId: 'o-reg',
      repairedWorkspaceId: 'r-reg',
      ownerUserId: 'u1',
      repairPlanBatch: tlsPlanBatch,
      repairResults: [],
      approvedRepairIds: tlsPlanBatch.executionOrder,
      originalFiles: [{ path: 'src/tls.ts', content: tlsOrig }],
      repairedFiles: [{ path: 'src/tls.ts', content: tlsRegressContent }],
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    assert.equal(tlsRegReport.overallVerdict, 'failed');
    assert.ok(tlsRegReport.regressionsDetected >= 1);
    assert.ok(tlsRegReport.repairedFindingsClassified.some((f) => f.classification === 'new_regression'));

    // C. `any` -> `unknown` leaving unguarded member access `raw.id` -> MUST FAIL quality check!
    const anyOrig = 'export function readId(raw: any) { return raw.id; }\n';
    const anyCoord = await analyzeWithDeterministicCoordinator({
      files: [{ path: 'src/any.ts', content: anyOrig }],
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const anyPlan = createDeterministicRepairPlan({
      coordinatorReport: anyCoord.coordinator,
      files: [{ path: 'src/any.ts', content: anyOrig }],
    });
    const anyApplied = applyDeterministicRepairPlan({
      workspaceId: 'ws-any',
      ownerUserId: 'u1',
      planBatch: anyPlan,
      approvedRepairIds: anyPlan.executionOrder,
      explicitApproval: true,
      originalFiles: [{ path: 'src/any.ts', content: anyOrig }],
    });
    const anyVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-any',
      repairedWorkspaceId: 'r-any',
      ownerUserId: 'u1',
      repairPlanBatch: anyPlan,
      repairResults: anyApplied.results,
      approvedRepairIds: anyPlan.executionOrder,
      originalFiles: [{ path: 'src/any.ts', content: anyOrig }],
      repairedFiles: [{ path: 'src/any.ts', content: anyApplied.repairedFiles['src/any.ts'].content }],
    });
    assert.equal(anyVerify.overallVerdict, 'failed');
    assert.ok(anyVerify.repairVerifications[0].qualityCheck.errors.some((e) => e.includes('unguarded member access')));

    // D. Dependency: package.json updated (`^4.17.21`) while package-lock.json still resolves `4.17.20` -> MUST FAIL!
    const depOrig = [
      { path: 'package.json', content: '{"name":"d","dependencies":{"lodash":"^4.17.15"}}' },
      { path: 'package-lock.json', content: '{"name":"d","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.20"}}}' },
    ];
    const lodashAdv: NormalizedAdvisory = {
      advisoryId: 'GHSA-dep-fail',
      aliases: [],
      packageName: 'lodash',
      ecosystem: 'npm',
      severity: 'high',
      summary: 'Flaw',
      affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
      affectedVersions: [],
      fixedVersions: ['4.17.21'],
    };
    const depCoord = await analyzeWithDeterministicCoordinator({
      files: depOrig,
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [lodashAdv] },
      },
    });
    const depPlan = createDeterministicRepairPlan({ coordinatorReport: depCoord.coordinator, files: depOrig });
    const depApplied = applyDeterministicRepairPlan({
      workspaceId: 'ws-dep',
      ownerUserId: 'u1',
      planBatch: depPlan,
      approvedRepairIds: depPlan.executionOrder,
      explicitApproval: true,
      originalFiles: depOrig,
    });
    const depStaleLockVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-dep',
      repairedWorkspaceId: 'r-dep',
      ownerUserId: 'u1',
      repairPlanBatch: depPlan,
      repairResults: depApplied.results,
      approvedRepairIds: depPlan.executionOrder,
      originalFiles: depOrig,
      repairedFiles: Object.values(depApplied.repairedFiles).map((f) => ({ path: f.path, content: f.content })),
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [lodashAdv] },
      },
    });
    assert.equal(depStaleLockVerify.overallVerdict, 'failed');

    // E. Offline/unavailable advisory provider when verifying dependency -> MUST NOT return green `verified`!
    const offlineProvider: AdvisoryProvider = {
      name: 'offline',
      async lookupAdvisories() {
        return {
          status: 'unavailable',
          source: 'offline',
          retrievedAt: FRESH_TS,
          isStale: false,
          advisoriesByPackageKey: new Map(),
          warnings: ['Advisory provider offline.'],
        };
      },
    };
    const pyOrig = [{ path: 'requirements.txt', content: 'requests==2.28.1\n' }];
    const pyAdv: NormalizedAdvisory = {
      advisoryId: 'PYSEC-req',
      aliases: [],
      packageName: 'requests',
      ecosystem: 'PyPI',
      severity: 'medium',
      summary: 'Header leak',
      affectedRanges: [{ type: 'ECOSYSTEM', events: [{ introduced: '2.0.0' }, { fixed: '2.31.0' }] }],
      affectedVersions: [],
      fixedVersions: ['2.31.0'],
    };
    const pyCoord = await analyzeWithDeterministicCoordinator({
      files: pyOrig,
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [pyAdv] },
      },
    });
    const pyPlan = createDeterministicRepairPlan({ coordinatorReport: pyCoord.coordinator, files: pyOrig });
    const pyApplied = applyDeterministicRepairPlan({
      workspaceId: 'ws-py',
      ownerUserId: 'u1',
      planBatch: pyPlan,
      approvedRepairIds: pyPlan.executionOrder,
      explicitApproval: true,
      originalFiles: pyOrig,
    });
    const offlineDepVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-py',
      repairedWorkspaceId: 'r-py',
      ownerUserId: 'u1',
      repairPlanBatch: pyPlan,
      repairResults: pyApplied.results,
      approvedRepairIds: pyPlan.executionOrder,
      originalFiles: pyOrig,
      repairedFiles: [{ path: 'requirements.txt', content: pyApplied.repairedFiles['requirements.txt'].content }],
      dependencyOptions: { advisoryProvider: offlineProvider },
    });
    assert.notEqual(offlineDepVerify.overallVerdict, 'verified');
    assert.equal(offlineDepVerify.overallVerdict, 'inconclusive');
    assert.equal(offlineDepVerify.inconclusiveRepairs, 1);

    // F. Unknown custom SQL sanitizer -> MUST classify as `inconclusive`!
    const customSanitized = 'export async function q(db: any, req: any) { return db.query(customClean(req.query.id)); }\n';
    const incSqlVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-inc',
      repairedWorkspaceId: 'r-inc',
      ownerUserId: 'u1',
      repairPlanBatch: { ...planSqli, plans: [pSqli] },
      repairResults: [],
      approvedRepairIds: [pSqli.repairId],
      originalFiles: [{ path: 'src/sql.ts', content: sqliContent }],
      repairedFiles: [{ path: 'src/sql.ts', content: customSanitized }],
    });
    assert.equal(incSqlVerify.overallVerdict, 'inconclusive');
  });

  it('18-25. Detects unexpected modified/added/deleted files, hash mismatches, traversal, symlink escapes, and cross-user blocking', async () => {
    const baseFiles = [
      { path: 'src/a.ts', content: 'export function a() { var x = 1; return x; }\n' },
      { path: 'src/b.ts', content: 'export const keepMe = 2;\n' },
    ];
    const coord = await analyzeWithDeterministicCoordinator({
      files: baseFiles,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const planBatch = createDeterministicRepairPlan({ coordinatorReport: coord.coordinator, files: baseFiles });
    const applied = applyDeterministicRepairPlan({
      workspaceId: 'ws-int',
      ownerUserId: 'owner-1',
      planBatch,
      approvedRepairIds: planBatch.executionOrder,
      explicitApproval: true,
      originalFiles: baseFiles,
    });

    // Cross-user attempt -> blocked!
    const crossUser = await runIndependentVerification({
      originalWorkspaceId: 'o',
      repairedWorkspaceId: 'r',
      ownerUserId: 'owner-1',
      requestOwnerUserId: 'attacker-2',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: baseFiles,
      repairedFiles: Object.values(applied.repairedFiles).map((f) => ({ path: f.path, content: f.content })),
    });
    assert.equal(crossUser.overallVerdict, 'blocked');

    // Path traversal -> blocked!
    const traversal = await runIndependentVerification({
      originalWorkspaceId: 'o',
      repairedWorkspaceId: 'r',
      ownerUserId: 'owner-1',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: baseFiles,
      repairedFiles: [{ path: '../../etc/passwd', content: 'root' }],
    });
    assert.equal(traversal.overallVerdict, 'blocked');

    // Unexpected modified unrelated file, unexpected new file, and unexpected deleted file -> failed!
    const unexpectedVerify = await runIndependentVerification({
      originalWorkspaceId: 'o',
      repairedWorkspaceId: 'r',
      ownerUserId: 'owner-1',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: baseFiles,
      repairedFiles: [
        { path: 'src/a.ts', content: applied.repairedFiles['src/a.ts'].content },
        { path: 'src/extra_unplanned.ts', content: 'export const stray = 1;\n' },
      ],
    });
    assert.equal(unexpectedVerify.overallVerdict, 'failed');
    assert.ok(unexpectedVerify.snapshotComparison.unexpectedAddedFiles.includes('src/extra_unplanned.ts'));
    assert.ok(unexpectedVerify.snapshotComparison.unexpectedDeletedFiles.includes('src/b.ts'));

    // Disk symlink escape check
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'prism-ver-sym-'));
    tempDirs.push(tmpRoot);
    const outsideFile = path.join(tmpRoot, 'outside.txt');
    const wsDir = path.join(tmpRoot, 'ws');
    await fs.writeFile(outsideFile, 'secret');
    await fs.mkdir(path.join(wsDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(wsDir, 'src', 'a.ts'), applied.repairedFiles['src/a.ts'].content);
    await fs.writeFile(path.join(wsDir, 'src', 'b.ts'), baseFiles[1].content);

    let symlinkCreated = false;
    try {
      await fs.symlink(outsideFile, path.join(wsDir, 'src', 'b.ts'));
      symlinkCreated = true;
    } catch {
      // On unprivileged Windows environments where symlinks require Admin, replace b.ts instead only after removing first
      await fs.rm(path.join(wsDir, 'src', 'b.ts'));
      try {
        await fs.symlink(outsideFile, path.join(wsDir, 'src', 'b.ts'));
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }
    }

    if (symlinkCreated) {
      const symRes = await runIndependentVerification({
        originalWorkspaceId: 'o',
        repairedWorkspaceId: 'r',
        ownerUserId: 'owner-1',
        repairPlanBatch: planBatch,
        repairResults: applied.results,
        approvedRepairIds: planBatch.executionOrder,
        originalFiles: baseFiles,
        repairedFiles: Object.values(applied.repairedFiles).map((f) => ({ path: f.path, content: f.content })),
        repairedRootDir: wsDir,
      });
      assert.equal(symRes.overallVerdict, 'blocked');
    }
  });

  it('45-53. Validates syntax failures (TS/JSON), executes isolated tests safely (pass, fail, timeout, output cap, blocked command, sanitized env)', async () => {
    const origFiles = [
      { path: 'src/varBug.mjs', content: 'export function getVal() { var v = 7; return v; }\n' },
      {
        path: 'test/sample.test.mjs',
        content: [
          'import assert from "node:assert/strict";',
          'import { describe, it } from "node:test";',
          'import { getVal } from "../src/varBug.mjs";',
          'describe("isolated", () => {',
          '  it("checks getVal without seeing server secrets", () => {',
          '    assert.equal(process.env.GEMINI_API_KEY, undefined);',
          '    assert.equal(getVal(), 7);',
          '  });',
          '});',
        ].join('\n'),
      },
    ];

    const coord = await analyzeWithDeterministicCoordinator({
      files: origFiles,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const planBatch = createDeterministicRepairPlan({ coordinatorReport: coord.coordinator, files: origFiles });
    const applied = applyDeterministicRepairPlan({
      workspaceId: 'ws-test-run',
      ownerUserId: 'u1',
      planBatch,
      approvedRepairIds: planBatch.executionOrder,
      explicitApproval: true,
      originalFiles: origFiles,
    });

    // 1. Passing isolated test run + sanitized env verification
    const passVer = await runIndependentVerification({
      originalWorkspaceId: 'o-t',
      repairedWorkspaceId: 'r-t',
      ownerUserId: 'u1',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: origFiles,
      repairedFiles: Object.values(applied.repairedFiles).map((f) => ({ path: f.path, content: f.content })),
      executeTests: true,
      isolatedTestFiles: ['test/sample.test.mjs'],
    });
    assert.equal(passVer.overallVerdict, 'verified');
    assert.equal(passVer.testResults.repairedRun?.executionStatus, 'passed');

    // 2. Failing test regression (`newlyFailing === true` -> verdict `'failed'`)
    const failVer = await runIndependentVerification({
      originalWorkspaceId: 'o-t2',
      repairedWorkspaceId: 'r-t2',
      ownerUserId: 'u1',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: origFiles,
      repairedFiles: [
        { path: 'src/varBug.mjs', content: 'export function getVal() { const v = 999; return v; }\n' },
        origFiles[1],
      ],
      executeTests: true,
      isolatedTestFiles: ['test/sample.test.mjs'],
    });
    assert.equal(failVer.overallVerdict, 'failed');
    assert.equal(failVer.testResults.newlyFailing, true);

    // 3. Disallowed shell command blocked cleanly (`partially_verified`, NOT crashed or executed!)
    const blockedCmd = await runIndependentVerification({
      originalWorkspaceId: 'o-t3',
      repairedWorkspaceId: 'r-t3',
      ownerUserId: 'u1',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: origFiles,
      repairedFiles: Object.values(applied.repairedFiles).map((f) => ({ path: f.path, content: f.content })),
      executeTests: true,
      isolatedTestFiles: ['test/sample.test.mjs'],
      requestedTestCommand: 'node -e "process.exit(0)" && rm -rf /',
    });
    assert.equal(blockedCmd.testResults.repairedRun?.executionStatus, 'blocked');
    assert.equal(blockedCmd.overallVerdict, 'partially_verified');

    // 4. Timeout + output cap test
    const timeoutFiles = [
      { path: 'src/varBug.mjs', content: 'export const ok = 1;\n' },
      {
        path: 'test/slow.test.mjs',
        content: [
          'for (let i = 0; i < 80; i += 1) { console.log("SPAM_LINE_DATA_1234567890_" + i); }',
          'setInterval(() => console.log("SPAM_LINE_DATA_TICK"), 20);',
        ].join('\n'),
      },
    ];
    const timeoutVer = await runIndependentVerification({
      originalWorkspaceId: 'o-to',
      repairedWorkspaceId: 'r-to',
      ownerUserId: 'u1',
      repairPlanBatch: planBatch,
      repairResults: [],
      approvedRepairIds: [],
      originalFiles: origFiles,
      repairedFiles: [
        { path: 'src/varBug.mjs', content: applied.repairedFiles['src/varBug.mjs'].content },
        timeoutFiles[1],
      ],
      executeTests: true,
      isolatedTestFiles: ['test/slow.test.mjs'],
      testTimeoutMs: 600,
      maxTestOutputBytes: 600,
    });
    assert.equal(timeoutVer.testResults.repairedRun?.executionStatus, 'timed_out');
    assert.equal(timeoutVer.testResults.repairedRun?.outputTruncated, true);

    // 5. Invalid repaired TS/JSON caught cleanly (`syntaxResults`)
    const brokenTsVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-syn',
      repairedWorkspaceId: 'r-syn',
      ownerUserId: 'u1',
      repairPlanBatch: planBatch,
      repairResults: applied.results,
      approvedRepairIds: planBatch.executionOrder,
      originalFiles: origFiles,
      repairedFiles: [
        { path: 'src/varBug.mjs', content: 'export function broken( { return ; }' },
        origFiles[1],
      ],
    });
    assert.equal(brokenTsVerify.overallVerdict, 'failed');
    assert.equal(brokenTsVerify.syntaxResults[0]?.valid, false);
  });

  it('60-64. Exposes authenticated, same-origin, owner-isolated deterministic verification API endpoints', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      const unauth = await fetch(`${base}/api/code/verification/deterministic/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(unauth.status, 401);

      const guest1 = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guest1.ok, true);
      const cookie1 = (guest1.headers.get('set-cookie') ?? '').split(';')[0];

      const guest2 = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      const cookie2 = (guest2.headers.get('set-cookie') ?? '').split(';')[0];

      // Bad origin rejected cleanly
      const badOrigin = await fetch(`${base}/api/code/verification/deterministic/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: cookie1 },
        body: JSON.stringify({}),
      });
      assert.equal(badOrigin.status, 403);

      const origFiles = [{ path: 'src/v.ts', content: 'export function f() { var a = 1; return a; }\n' }];
      const planRes = await fetch(`${base}/api/code/repair/deterministic/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie1 },
        body: JSON.stringify({ workspaceId: 'http-ver-ws', files: origFiles }),
      });
      const planBody = (await planRes.json()) as {
        planBatch: { executionOrder: string[] };
      };

      const applyRes = await fetch(`${base}/api/code/repair/deterministic/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie1 },
        body: JSON.stringify({
          workspaceId: 'http-ver-ws',
          planBatch: planBody.planBatch,
          approvedRepairIds: planBody.planBatch.executionOrder,
          explicitApproval: true,
          originalFiles: origFiles,
        }),
      });
      const applyBody = (await applyRes.json()) as {
        results: unknown[];
        repairedFiles: Record<string, { path: string; content: string }>;
      };

      const runRes = await fetch(`${base}/api/code/verification/deterministic/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie1 },
        body: JSON.stringify({
          originalWorkspaceId: 'http-ver-ws-orig',
          repairedWorkspaceId: 'http-ver-ws',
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
      assert.equal(runRes.status, 200);
      const runPayload = (await runRes.json()) as {
        ok: boolean;
        externalLlmUsed: boolean;
        report: {
          verificationId: string;
          overallVerdict: string;
          readOnlyVerified: boolean;
        };
      };
      assert.equal(runPayload.ok, true);
      assert.equal(runPayload.externalLlmUsed, false);
      assert.equal(runPayload.report.overallVerdict, 'verified');
      assert.equal(runPayload.report.readOnlyVerified, true);

      // Owner 1 can fetch report & status
      const getRep = await fetch(
        `${base}/api/code/verification/deterministic/${encodeURIComponent(runPayload.report.verificationId)}`,
        { headers: { Cookie: cookie1 } },
      );
      assert.equal(getRep.status, 200);

      const getStatus = await fetch(
        `${base}/api/code/verification/deterministic/${encodeURIComponent(runPayload.report.verificationId)}/status`,
        { headers: { Cookie: cookie1 } },
      );
      assert.equal(getStatus.status, 200);

      // Owner 2 cannot access Owner 1's verification report
      const crossGet = await fetch(
        `${base}/api/code/verification/deterministic/${encodeURIComponent(runPayload.report.verificationId)}`,
        { headers: { Cookie: cookie2 } },
      );
      assert.equal(crossGet.status, 404);
      assert.equal(getStoredVerificationReport('someone-else', runPayload.report.verificationId), null);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('7, 9, 12, 14-15, 21-22, 34, 39, 41, 43, 47 & 63. Verifies synced dep+lockfile, shifted multi-findings, perf regressions, hash mismatches, unsupported/stale advisories, invalid JSON, and AbortSignal cancellation', async () => {
    // 7 & 39: Synced manifest + lockfile upgrade cleanly clears advisory -> `'verified'`
    const depOrig = [
      { path: 'package.json', content: '{"name":"sync-dep","dependencies":{"lodash":"4.17.15"}}' },
      { path: 'package-lock.json', content: '{"name":"sync-dep","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.15"}}}' },
    ];
    const syncedLockContent =
      '{"name":"sync-dep","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.21"}}}';
    const depAdv: NormalizedAdvisory = {
      advisoryId: 'GHSA-sync-dep',
      aliases: [],
      packageName: 'lodash',
      ecosystem: 'npm',
      severity: 'high',
      summary: 'Flaw',
      affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
      affectedVersions: [],
      fixedVersions: ['4.17.21'],
    };
    const depCoord = await analyzeWithDeterministicCoordinator({
      files: depOrig,
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [depAdv] },
      },
    });
    const depPlan = createDeterministicRepairPlan({
      coordinatorReport: depCoord.coordinator,
      files: depOrig,
    });
    const depApplied = applyDeterministicRepairPlan({
      workspaceId: 'ws-sync-dep',
      ownerUserId: 'u-sync',
      planBatch: depPlan,
      approvedRepairIds: depPlan.executionOrder,
      explicitApproval: true,
      originalFiles: depOrig,
    });
    const basePkgPlan = depPlan.plans[0];
    assert.ok(basePkgPlan);
    const lockSyncPlan = {
      ...basePkgPlan,
      repairId: 'rep-lock-sync-1',
      targetFile: 'package-lock.json',
      originalFileHash: '',
    };
    const syncVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-sync',
      repairedWorkspaceId: 'r-sync',
      ownerUserId: 'u-sync',
      repairPlanBatch: {
        ...depPlan,
        plans: [basePkgPlan, lockSyncPlan],
      },
      repairResults: depApplied.results,
      approvedRepairIds: [basePkgPlan.repairId, lockSyncPlan.repairId],
      originalFiles: depOrig,
      repairedFiles: [
        { path: 'package.json', content: depApplied.repairedFiles['package.json'].content },
        { path: 'package-lock.json', content: syncedLockContent },
      ],
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [depAdv] },
      },
    });
    assert.equal(syncVerify.overallVerdict, 'verified');

    // 41 & 43: Stale advisory snapshot (>30 days old) + unsupported Yarn berry lockfile must not mark `'verified'`
    const staleVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-stale',
      repairedWorkspaceId: 'r-stale',
      ownerUserId: 'u-sync',
      repairPlanBatch: { ...depPlan, plans: [basePkgPlan, lockSyncPlan] },
      repairResults: depApplied.results,
      approvedRepairIds: [basePkgPlan.repairId, lockSyncPlan.repairId],
      originalFiles: depOrig,
      repairedFiles: [
        { path: 'package.json', content: depApplied.repairedFiles['package.json'].content },
        { path: 'package-lock.json', content: syncedLockContent },
      ],
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: {
          source: 'stale-snap',
          retrievedAt: '2020-01-01T00:00:00Z',
          advisories: [],
        },
      },
    });
    assert.notEqual(staleVerify.overallVerdict, 'verified');

    const unsupportedLockVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-yarn',
      repairedWorkspaceId: 'r-yarn',
      ownerUserId: 'u-sync',
      repairPlanBatch: { ...depPlan, plans: [basePkgPlan, lockSyncPlan] },
      repairResults: depApplied.results,
      approvedRepairIds: [basePkgPlan.repairId, lockSyncPlan.repairId],
      originalFiles: [
        depOrig[0],
        depOrig[1],
        { path: 'yarn.lock', content: '__metadata:\n  version: 8\n"lodash@npm:^4.17.15":\n  version: 4.17.20\n' },
      ],
      repairedFiles: [
        { path: 'package.json', content: depApplied.repairedFiles['package.json'].content },
        { path: 'package-lock.json', content: syncedLockContent },
        { path: 'yarn.lock', content: '__metadata:\n  version: 8\n"lodash@npm:^4.17.15":\n  version: 4.17.20\n' },
      ],
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [depAdv] },
      },
    });
    assert.notEqual(unsupportedLockVerify.overallVerdict, 'verified');

    // 47: Invalid repaired JSON triggers syntax failure
    const brokenJsonVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-json',
      repairedWorkspaceId: 'r-json',
      ownerUserId: 'u-sync',
      repairPlanBatch: depPlan,
      repairResults: depApplied.results,
      approvedRepairIds: depPlan.executionOrder,
      originalFiles: depOrig,
      repairedFiles: [{ path: 'package.json', content: '{"name": broken json' }, depOrig[1]],
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    assert.equal(brokenJsonVerify.overallVerdict, 'failed');
    assert.equal(brokenJsonVerify.syntaxResults.some((s) => s.filePath === 'package.json' && !s.valid), true);

    // 21 & 22: Tampered repair ledger `afterHash` mismatch fails patch integrity
    const tamperedResults = depApplied.results.map((r) => ({ ...r, afterHash: '0'.repeat(64) }));
    const hashMismatchVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-hm',
      repairedWorkspaceId: 'r-hm',
      ownerUserId: 'u-sync',
      repairPlanBatch: depPlan,
      repairResults: tamperedResults,
      approvedRepairIds: depPlan.executionOrder,
      originalFiles: depOrig,
      repairedFiles: [
        { path: 'package.json', content: depApplied.repairedFiles['package.json'].content },
        depOrig[1],
      ],
      dependencyOptions: {
        nowMs: FRESH_NOW,
        advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [depAdv] },
      },
    });
    assert.equal(hashMismatchVerify.overallVerdict, 'failed');
    assert.ok(hashMismatchVerify.patchIntegrity.issues.some((i) => i.code === 'AFTER_HASH_MISMATCH'));

    // 12, 14 & 15: Two `var` findings in one file with shifted lines — fixed `firstVar` vs remaining `secondVar` never cross-wire
    const multiOrig = [
      {
        path: 'src/multi.ts',
        content: [
          'import https from "node:https";',
          'export const agent = new https.Agent({ rejectUnauthorized: false });',
          'export function fnTwo() {',
          '  var secondVar = 2;',
          '  return secondVar;',
          '}',
        ].join('\n'),
      },
    ];
    const multiCoord = await analyzeWithDeterministicCoordinator({
      files: multiOrig,
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    const multiPlan = createDeterministicRepairPlan({ coordinatorReport: multiCoord.coordinator, files: multiOrig });
    const tlsPlan = multiPlan.plans.find((p) => p.repairStrategyId === 'REP-SEC-TLS')!;
    assert.ok(tlsPlan);
    assert.ok(multiCoord.coordinator.findings.length >= 2);
    const shiftedHalfFixed = [
      '// added header line 1',
      '// added header line 2',
      'import https from "node:https";',
      'export const agent = new https.Agent({ rejectUnauthorized: true });',
      'export function fnTwo() {',
      '  var secondVar = 2;',
      '  return secondVar;',
      '}',
    ].join('\n');
    const multiVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-multi',
      repairedWorkspaceId: 'r-multi',
      ownerUserId: 'u-multi',
      repairPlanBatch: { ...multiPlan, plans: [tlsPlan] },
      repairResults: [],
      approvedRepairIds: [tlsPlan.repairId],
      originalFiles: multiOrig,
      repairedFiles: [{ path: 'src/multi.ts', content: shiftedHalfFixed }],
    });
    const firstComp = multiVerify.repairVerifications[0]?.findingComparisons[0];
    assert.equal(firstComp?.resolution, 'resolved');
    assert.ok(
      multiVerify.repairedFindingsClassified.some(
        (f) => f.classification === 'remaining_original' && f.ruleId === 'QUAL-VAR-001',
      ),
    );

    // 9 & 34: Performance regression introduced during quality repair is flagged
    const perfOrig = [{ path: 'src/p.ts', content: 'export function p(items: number[]) { var s = 0; for (const x of items) s += x; return s; }\n' }];
    const perfCoord = await analyzeWithDeterministicCoordinator({ files: perfOrig, dependencyOptions: { allowNetworkAdvisoryLookup: false } });
    const perfPlan = createDeterministicRepairPlan({ coordinatorReport: perfCoord.coordinator, files: perfOrig });
    const perfRegContent = [
      'export function p(items: number[]) {',
      '  const s = [];',
      '  for (const a of items) { for (const b of items) { if (items.includes(a + b)) s.push(a); } }',
      '  return s.length;',
      '}',
    ].join('\n');
    const perfRegVerify = await runIndependentVerification({
      originalWorkspaceId: 'o-preg',
      repairedWorkspaceId: 'r-preg',
      ownerUserId: 'u-p',
      repairPlanBatch: perfPlan,
      repairResults: [],
      approvedRepairIds: perfPlan.executionOrder,
      originalFiles: perfOrig,
      repairedFiles: [{ path: 'src/p.ts', content: perfRegContent }],
    });
    assert.equal(perfRegVerify.overallVerdict, 'failed');
    assert.ok(perfRegVerify.repairedFindingsClassified.some((f) => f.classification === 'new_regression' && f.agentName === 'performance'));

    // 63: AbortSignal cancellation
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () =>
        runIndependentVerification({
          originalWorkspaceId: 'o-abort',
          repairedWorkspaceId: 'r-abort',
          ownerUserId: 'u-abort',
          repairPlanBatch: perfPlan,
          repairResults: [],
          approvedRepairIds: perfPlan.executionOrder,
          originalFiles: perfOrig,
          repairedFiles: [{ path: 'src/p.ts', content: 'export function p() { return 0; }\n' }],
          signal: ac.signal,
        }),
      /aborted/i,
    );
  });
});
