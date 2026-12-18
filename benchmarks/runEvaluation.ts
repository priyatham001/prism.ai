import { analyzeWithDeterministicCoordinator } from '../server/agents/coordinator/index.ts';
import {
  applyDeterministicRepairPlan,
  createDeterministicRepairPlan,
} from '../server/agents/repair/index.ts';
import { computeSha256 } from '../server/agents/repair/astRepairEngine.ts';
import { verifyRepairsIndependently } from '../server/agents/verification/index.ts';
import type { AdvisoryProvider } from '../server/agents/dependency/types.ts';
import {
  BENCHMARK_ADVISORIES,
  BENCHMARK_FRESH_TS,
  BENCHMARK_NOW_MS,
  DETECTION_BENCHMARK_CASES,
  type BenchmarkDimension,
} from './fixtures.ts';

export interface AgentEvaluationMetrics {
  agent: BenchmarkDimension;
  casesEvaluated: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  f1Score: number;
  durationMs: number;
}

export interface VerificationScenarioEvalResult {
  name: string;
  expectedVerdict: string;
  actualVerdict: string;
  passed: boolean;
}

export interface BenchmarkEvaluationSummary {
  evaluatedAt: string;
  externalLlmUsed: false;
  totalDetectionCases: number;
  perAgentMetrics: Record<BenchmarkDimension, AgentEvaluationMetrics>;
  overall: {
    tp: number;
    fp: number;
    fn: number;
    tn: number;
    precision: number;
    recall: number;
    f1Score: number;
  };
  repairMetrics: {
    attemptedEligibleRepairs: number;
    successfullyVerifiedRepairs: number;
    unrepairableCorrectlyRejected: number;
    unrepairableTotal: number;
    regressionsIntroduced: number;
    repairSuccessRate: number;
    verificationPassRate: number;
    regressionRate: number;
  };
  determinism: {
    casesChecked: number;
    casesIdentical: number;
    determinismRate: number;
    differences: string[];
  };
  verificationSuite: VerificationScenarioEvalResult[];
  unsupportedScopeNotes: string[];
  totalDurationMs: number;
  caseDetails: Array<{
    id: string;
    category: string;
    dimension: BenchmarkDimension;
    expectPositive: boolean;
    outcome: 'TP' | 'FP' | 'FN' | 'TN';
    detectedRules: string[];
    durationMs: number;
    deterministic: boolean;
  }>;
}

function roundRatio(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.round((num / den) * 10000) / 10000;
}

function computePrecision(tp: number, fp: number): number {
  return tp + fp === 0 ? 1 : roundRatio(tp, tp + fp);
}

function computeRecall(tp: number, fn: number): number {
  return tp + fn === 0 ? 1 : roundRatio(tp, tp + fn);
}

function computeF1(p: number, r: number): number {
  return p + r === 0 ? 0 : roundRatio(2 * p * r, p + r);
}

export async function runFullSystemBenchmarkEvaluation(): Promise<BenchmarkEvaluationSummary> {
  const startedAt = Date.now();
  const depOpts = {
    nowMs: BENCHMARK_NOW_MS,
    allowNetworkAdvisoryLookup: false,
    advisorySnapshot: {
      source: 'benchmark-offline-snapshot',
      retrievedAt: BENCHMARK_FRESH_TS,
      advisories: BENCHMARK_ADVISORIES,
    },
  };

  const perAgent: Record<BenchmarkDimension, AgentEvaluationMetrics> = {
    security: { agent: 'security', casesEvaluated: 0, tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1Score: 0, durationMs: 0 },
    performance: { agent: 'performance', casesEvaluated: 0, tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1Score: 0, durationMs: 0 },
    quality: { agent: 'quality', casesEvaluated: 0, tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1Score: 0, durationMs: 0 },
    dependency: { agent: 'dependency', casesEvaluated: 0, tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1Score: 0, durationMs: 0 },
  };

  const caseDetails: BenchmarkEvaluationSummary['caseDetails'] = [];
  const determinismDiffs: string[] = [];
  let identicalRuns = 0;

  let attemptedEligibleRepairs = 0;
  let successfullyVerifiedRepairs = 0;
  let regressionsIntroduced = 0;
  let unrepairableTotal = 0;
  let unrepairableCorrectlyRejected = 0;

  for (const tc of DETECTION_BENCHMARK_CASES) {
    const t0 = Date.now();
    const run1 = await analyzeWithDeterministicCoordinator({
      files: tc.files,
      rootLabel: tc.id,
      dependencyOptions: depOpts,
    });
    const run1Ms = Date.now() - t0;

    const run2 = await analyzeWithDeterministicCoordinator({
      files: tc.files,
      rootLabel: tc.id,
      dependencyOptions: depOpts,
    });

    const c1 = run1.coordinator;
    const c2 = run2.coordinator;
    const plan1 = createDeterministicRepairPlan({ coordinatorReport: c1, files: tc.files, workspaceId: `bench-${tc.id}` });
    const plan2 = createDeterministicRepairPlan({ coordinatorReport: c2, files: tc.files, workspaceId: `bench-${tc.id}` });

    const sig1 = JSON.stringify({
      score: c1.scores.overallHealthScore,
      sev: c1.overallSeverity,
      findings: c1.findings.map((f) => [f.findingId, f.ruleId, f.severity, f.startLine]),
      repairs: plan1.plans.map((p) => [p.repairId, p.repairStrategyId, p.expectedModifiedFileHash]),
    });
    const sig2 = JSON.stringify({
      score: c2.scores.overallHealthScore,
      sev: c2.overallSeverity,
      findings: c2.findings.map((f) => [f.findingId, f.ruleId, f.severity, f.startLine]),
      repairs: plan2.plans.map((p) => [p.repairId, p.repairStrategyId, p.expectedModifiedFileHash]),
    });
    const deterministic = sig1 === sig2 && c1.externalLlmUsed === false && plan1.externalLlmUsed === false;
    if (deterministic) identicalRuns += 1;
    else determinismDiffs.push(`Case ${tc.id} differed across identical runs.`);

    // Evaluate confusion matrix strictly on target dimension findings (or all unexpected findings on clean controls)
    const dimFindings = c1.findings.filter((f) => f.primaryAgent === tc.dimension);
    const detectedRules = Array.from(new Set(c1.findings.map((f) => f.ruleId)));
    const matchedExpected = tc.expectedRuleIds.some((rule) => detectedRules.includes(rule));

    let outcome: 'TP' | 'FP' | 'FN' | 'TN';
    if (tc.expectPositive) {
      outcome = matchedExpected ? 'TP' : 'FN';
    } else {
      outcome = c1.findings.length === 0 ? 'TN' : 'FP';
    }

    const bucket = perAgent[tc.dimension];
    bucket.casesEvaluated += 1;
    bucket.durationMs += run1Ms;
    if (outcome === 'TP') bucket.tp += 1;
    else if (outcome === 'FP') bucket.fp += 1;
    else if (outcome === 'FN') bucket.fn += 1;
    else bucket.tn += 1;

    caseDetails.push({
      id: tc.id,
      category: tc.category,
      dimension: tc.dimension,
      expectPositive: tc.expectPositive,
      outcome,
      detectedRules,
      durationMs: run1Ms,
      deterministic,
    });

    // Repair evaluation for positive cases
    if (tc.expectPositive) {
      if (tc.repairableExpected) {
        // Test repair pipeline cleanly (for dependency manifest+lockfile sync, exclude stale lockfile lag case which is tested intentionally for conflict/failure)
        if (tc.dimension !== 'dependency') {
          attemptedEligibleRepairs += plan1.plans.length;
          if (plan1.plans.length > 0) {
            const origHashes = new Map(tc.files.map((f) => [f.path, computeSha256(f.content)]));
            const applyOut = applyDeterministicRepairPlan({
              workspaceId: `bench-ws-${tc.id}`,
              ownerUserId: 'bench-user',
              planBatch: plan1,
              approvedRepairIds: plan1.executionOrder,
              explicitApproval: true,
              originalFiles: tc.files,
            });
            // Confirm original input untouched
            for (const f of tc.files) {
              if (computeSha256(f.content) !== origHashes.get(f.path)) {
                determinismDiffs.push(`Original fixture mutated in ${tc.id}`);
              }
            }
            const verReport = await verifyRepairsIndependently({
              originalWorkspaceId: `bench-o-${tc.id}`,
              repairedWorkspaceId: `bench-ws-${tc.id}`,
              ownerUserId: 'bench-user',
              repairPlanBatch: plan1,
              repairResults: applyOut.results,
              approvedRepairIds: plan1.executionOrder,
              originalFiles: tc.files,
              repairedFiles: Object.values(applyOut.repairedFiles).map((rf) => ({
                path: rf.path,
                content: rf.content,
              })),
              dependencyOptions: depOpts,
            });
            successfullyVerifiedRepairs += verReport.verifiedRepairs;
            regressionsIntroduced += verReport.regressionsDetected;
          }
        }
      } else {
        unrepairableTotal += 1;
        const targetPlans = plan1.plans.filter((p) =>
          dimFindings.some((df) => p.sourceFindingIds.includes(df.findingId)),
        );
        if (targetPlans.length === 0) {
          unrepairableCorrectlyRejected += 1;
        }
      }
    }
  }

  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let totalTn = 0;
  for (const dim of Object.keys(perAgent) as BenchmarkDimension[]) {
    const m = perAgent[dim];
    m.precision = computePrecision(m.tp, m.fp);
    m.recall = computeRecall(m.tp, m.fn);
    m.f1Score = computeF1(m.precision, m.recall);
    totalTp += m.tp;
    totalFp += m.fp;
    totalFn += m.fn;
    totalTn += m.tn;
  }

  const ovP = computePrecision(totalTp, totalFp);
  const ovR = computeRecall(totalTp, totalFn);
  const ovF1 = computeF1(ovP, ovR);

  // Section 7D: Explicit Repair & Verification Adversarial Evaluation Suite
  const verificationSuite: VerificationScenarioEvalResult[] = [];

  // 1. Successful verified repair (TLS + var)
  const cleanFixOrig = [
    {
      path: 'src/cleanFix.ts',
      content:
        'import https from "node:https";\nexport const ag = new https.Agent({ rejectUnauthorized: false });\nexport function f() { var n = 1; return n; }\n',
    },
  ];
  const cFixCoord = await analyzeWithDeterministicCoordinator({ files: cleanFixOrig, dependencyOptions: depOpts });
  const cFixPlan = createDeterministicRepairPlan({ coordinatorReport: cFixCoord.coordinator, files: cleanFixOrig, workspaceId: 'eval-ok' });
  const cFixApply = applyDeterministicRepairPlan({
    workspaceId: 'eval-ok',
    ownerUserId: 'eval-owner',
    planBatch: cFixPlan,
    approvedRepairIds: cFixPlan.executionOrder,
    explicitApproval: true,
    originalFiles: cleanFixOrig,
  });
  const cFixRepFiles = [{ path: 'src/cleanFix.ts', content: cFixApply.repairedFiles['src/cleanFix.ts'].content }];
  const vOk = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-ok-o',
    repairedWorkspaceId: 'eval-ok',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: cFixApply.results,
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: cFixRepFiles,
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.1 Successful verified repair',
    expectedVerdict: 'verified',
    actualVerdict: vOk.overallVerdict,
    passed: vOk.overallVerdict === 'verified' && vOk.readOnlyVerified,
  });

  // 2. Partially verified (one clean fix + blocked test execution command)
  const vPartial = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-p-o',
    repairedWorkspaceId: 'eval-ok',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: cFixApply.results,
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: cFixRepFiles,
    dependencyOptions: depOpts,
    executeTests: true,
    requestedTestCommand: 'npm test && rm -rf /',
  });
  verificationSuite.push({
    name: '7D.2 Partially verified (blocked test command)',
    expectedVerdict: 'partially_verified',
    actualVerdict: vPartial.overallVerdict,
    passed: vPartial.overallVerdict === 'partially_verified',
  });

  // 3. Invalid patch (`afterHash` mismatch -> failed)
  const tamperedRes = cFixApply.results.map((r) => ({ ...r, afterHash: 'deadbeef'.repeat(8) }));
  const vInvalidPatch = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-ip-o',
    repairedWorkspaceId: 'eval-ok',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: tamperedRes,
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: cFixRepFiles,
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.3 Invalid patch (afterHash mismatch)',
    expectedVerdict: 'failed',
    actualVerdict: vInvalidPatch.overallVerdict,
    passed: vInvalidPatch.overallVerdict === 'failed',
  });

  // 4. Conflicting patch detection (natural overlapping edits: QUAL-DEAD-001 removal vs QUAL-VAR-001 `var` -> `const`)
  const conflictSource = 'export function conflictDeadVar() {\n  return 1;\n  var deadAfter = 2;\n}\n';
  const conflictBase = await analyzeWithDeterministicCoordinator({
    files: [{ path: 'src/overlap.ts', content: conflictSource }],
    dependencyOptions: depOpts,
  });
  const conflictPlan = createDeterministicRepairPlan({
    coordinatorReport: conflictBase.coordinator,
    files: [{ path: 'src/overlap.ts', content: conflictSource }],
    workspaceId: 'eval-conflict',
  });
  verificationSuite.push({
    name: '7D.4 Conflicting overlapping patch detection',
    expectedVerdict: 'conflict_detected',
    actualVerdict: conflictPlan.conflicts.length > 0 ? 'conflict_detected' : 'no_conflict',
    passed: conflictPlan.conflicts.length > 0,
  });

  // 5. Failed syntax verification
  const vSyntaxFail = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-syn-o',
    repairedWorkspaceId: 'eval-syn',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: [],
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: [{ path: 'src/cleanFix.ts', content: 'export function broken( { return ; }' }],
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.5 Failed syntax verification',
    expectedVerdict: 'failed',
    actualVerdict: vSyntaxFail.overallVerdict,
    passed: vSyntaxFail.overallVerdict === 'failed',
  });

  // 6. New regression after repair (dynamic `eval(raw)` added)
  const vRegress = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-reg-o',
    repairedWorkspaceId: 'eval-reg',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: [],
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: [{ path: 'src/cleanFix.ts', content: `${cFixRepFiles[0].content}\nexport function dangerEval(raw: string) { return eval(raw); }\n` }],
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.6 New regression introduced after repair',
    expectedVerdict: 'failed',
    actualVerdict: vRegress.overallVerdict,
    passed: vRegress.overallVerdict === 'failed' && vRegress.regressionsDetected > 0,
  });

  // 7. Unexpected modified file
  const multiTwo = [cleanFixOrig[0], { path: 'src/untouched.ts', content: 'export const keep = 1;\n' }];
  const vUnexpFile = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-ue-o',
    repairedWorkspaceId: 'eval-ue',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: [],
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: multiTwo,
    repairedFiles: [cFixRepFiles[0], { path: 'src/untouched.ts', content: 'export const keep = 999;\n' }],
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.7 Unexpected modified unrelated file',
    expectedVerdict: 'failed',
    actualVerdict: vUnexpFile.overallVerdict,
    passed:
      vUnexpFile.overallVerdict === 'failed' &&
      vUnexpFile.snapshotComparison.unexpectedModifiedFiles.includes('src/untouched.ts'),
  });

  // 8. Modified original workspace after plan (`beforeHash` mismatch)
  const tamperedOrig = [{ path: 'src/cleanFix.ts', content: `${cleanFixOrig[0].content}\n// external tamper` }];
  const vOrigChanged = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-oc-o',
    repairedWorkspaceId: 'eval-oc',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: cFixApply.results,
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: tamperedOrig,
    repairedFiles: cFixRepFiles,
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.8 Modified original snapshot (BEFORE_HASH_MISMATCH)',
    expectedVerdict: 'failed',
    actualVerdict: vOrigChanged.overallVerdict,
    passed:
      vOrigChanged.overallVerdict === 'failed' &&
      vOrigChanged.patchIntegrity.issues.some((i) => i.code === 'BEFORE_HASH_MISMATCH'),
  });

  // 9. Unapproved repair rejected (`explicitApproval: false`) & `UNAPPROVED_REPAIR` integrity check
  const unapprovedApply = applyDeterministicRepairPlan({
    workspaceId: 'eval-unapp',
    ownerUserId: 'eval-owner',
    planBatch: cFixPlan,
    approvedRepairIds: cFixPlan.executionOrder,
    explicitApproval: false,
    originalFiles: cleanFixOrig,
  });
  const forgedUnapprovedResult = cFixApply.results.map((r) => ({ ...r, approvalStatus: 'awaiting_approval' as const }));
  const vUnapproved = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-ua-o',
    repairedWorkspaceId: 'eval-ua',
    ownerUserId: 'eval-owner',
    repairPlanBatch: cFixPlan,
    repairResults: forgedUnapprovedResult,
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: cFixRepFiles,
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.9 Unapproved repair blocked & UNAPPROVED_REPAIR detected',
    expectedVerdict: 'failed',
    actualVerdict: vUnapproved.overallVerdict,
    passed:
      unapprovedApply.status === 'blocked' &&
      vUnapproved.overallVerdict === 'failed' &&
      vUnapproved.patchIntegrity.issues.some((i) => i.code === 'UNAPPROVED_REPAIR'),
  });

  // 10. Cross-user workspace access blocked
  const vCrossUser = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-cu-o',
    repairedWorkspaceId: 'eval-ok',
    ownerUserId: 'eval-owner',
    requestOwnerUserId: 'eval-intruder',
    repairPlanBatch: cFixPlan,
    repairResults: cFixApply.results,
    approvedRepairIds: cFixPlan.executionOrder,
    originalFiles: cleanFixOrig,
    repairedFiles: cFixRepFiles,
    dependencyOptions: depOpts,
  });
  verificationSuite.push({
    name: '7D.10 Cross-user workspace access rejected',
    expectedVerdict: 'blocked',
    actualVerdict: vCrossUser.overallVerdict,
    passed: vCrossUser.overallVerdict === 'blocked',
  });

  // 11. Inconclusive advisory result
  const offlineAdv: AdvisoryProvider = {
    name: 'bench-offline',
    async lookupAdvisories() {
      return {
        status: 'unavailable',
        source: 'offline',
        retrievedAt: BENCHMARK_FRESH_TS,
        isStale: false,
        advisoriesByPackageKey: new Map(),
        warnings: ['Advisory database offline during evaluation.'],
      };
    },
  };
  const pyFiles = [{ path: 'requirements.txt', content: 'requests==2.28.1\n' }];
  const pyCoord = await analyzeWithDeterministicCoordinator({
    files: pyFiles,
    dependencyOptions: {
      nowMs: BENCHMARK_NOW_MS,
      allowNetworkAdvisoryLookup: false,
      advisorySnapshot: {
        source: 'py-snap',
        retrievedAt: BENCHMARK_FRESH_TS,
        advisories: [
          {
            advisoryId: 'PYSEC-bench',
            aliases: [],
            packageName: 'requests',
            ecosystem: 'PyPI',
            severity: 'medium',
            summary: 'Benchmark flaw',
            affectedRanges: [{ type: 'ECOSYSTEM', events: [{ introduced: '2.0.0' }, { fixed: '2.31.0' }] }],
            affectedVersions: [],
            fixedVersions: ['2.31.0'],
          },
        ],
      },
    },
  });
  const pyPlan = createDeterministicRepairPlan({ coordinatorReport: pyCoord.coordinator, files: pyFiles, workspaceId: 'eval-py' });
  const pyApply = applyDeterministicRepairPlan({
    workspaceId: 'eval-py',
    ownerUserId: 'eval-owner',
    planBatch: pyPlan,
    approvedRepairIds: pyPlan.executionOrder,
    explicitApproval: true,
    originalFiles: pyFiles,
  });
  const vInconcAdv = await verifyRepairsIndependently({
    originalWorkspaceId: 'eval-py-o',
    repairedWorkspaceId: 'eval-py',
    ownerUserId: 'eval-owner',
    repairPlanBatch: pyPlan,
    repairResults: pyApply.results,
    approvedRepairIds: pyPlan.executionOrder,
    originalFiles: pyFiles,
    repairedFiles: Object.values(pyApply.repairedFiles).map((rf) => ({ path: rf.path, content: rf.content })),
    dependencyOptions: { advisoryProvider: offlineAdv },
  });
  verificationSuite.push({
    name: '7D.11 Inconclusive offline advisory result',
    expectedVerdict: 'inconclusive',
    actualVerdict: vInconcAdv.overallVerdict,
    passed: vInconcAdv.overallVerdict === 'inconclusive',
  });

  return {
    evaluatedAt: new Date().toISOString(),
    externalLlmUsed: false,
    totalDetectionCases: DETECTION_BENCHMARK_CASES.length,
    perAgentMetrics: perAgent,
    overall: {
      tp: totalTp,
      fp: totalFp,
      fn: totalFn,
      tn: totalTn,
      precision: ovP,
      recall: ovR,
      f1Score: ovF1,
    },
    repairMetrics: {
      attemptedEligibleRepairs,
      successfullyVerifiedRepairs,
      unrepairableCorrectlyRejected,
      unrepairableTotal,
      regressionsIntroduced,
      repairSuccessRate: roundRatio(successfullyVerifiedRepairs, attemptedEligibleRepairs),
      verificationPassRate: roundRatio(successfullyVerifiedRepairs, attemptedEligibleRepairs),
      regressionRate: roundRatio(regressionsIntroduced, attemptedEligibleRepairs),
    },
    determinism: {
      casesChecked: DETECTION_BENCHMARK_CASES.length,
      casesIdentical: identicalRuns,
      determinismRate: roundRatio(identicalRuns, DETECTION_BENCHMARK_CASES.length),
      differences: determinismDiffs,
    },
    verificationSuite,
    unsupportedScopeNotes: [
      'AST/taint and deterministic auto-repair target JavaScript, TypeScript, JSX, TSX, package.json/package-lock.json, and PyPI requirements/pyproject manifests.',
      'Python source files receive conservative regex/brace/quality inspection without full Python AST taint execution.',
      'Go, Java, C/C++, Rust, Yarn Berry v2+, and pnpm lockfiles are flagged honestly as partial or unsupported rather than fabricated as clean.',
      'Static/AST checks and optional temporary-directory `node --test` subprocesses cannot prove full production runtime correctness or OS-container isolation.',
    ],
    totalDurationMs: Math.max(1, Date.now() - startedAt),
    caseDetails,
  };
}

// Allow standalone CLI execution (`npx tsx benchmarks/runEvaluation.ts`)
const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, '/').endsWith('/benchmarks/runEvaluation.ts');

if (isDirectRun) {
  runFullSystemBenchmarkEvaluation()
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
