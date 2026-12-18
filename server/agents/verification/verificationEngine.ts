import { createHash } from 'node:crypto';
import {
  analyzeWithDeterministicCoordinator,
  type CoordinatedDeterministicReport,
} from '../coordinator/index.ts';
import type { DependencyScanReport } from '../dependency/types.ts';
import type { PerformanceScanReport } from '../performance/types.ts';
import type { QualityScanReport } from '../quality/types.ts';
import type { SecurityScanReport } from '../security/types.ts';
import { verifyDependencyForRepair } from './dependencyAndRegressionVerifier.ts';
import { compareBaselineAndRepairedFindings } from './findingReanalyzer.ts';
import { verifyPatchIntegrity } from './patchIntegrityVerifier.ts';
import {
  verifyPerformanceForRepair,
  verifyQualityForRepair,
} from './performanceAndQualityVerifier.ts';
import { verifySecurityForRepair } from './securityVerifier.ts';
import {
  buildNormalizedWorkspaceMap,
  compareWorkspaceSnapshots,
  verifyDirectorySymlinkSafety,
} from './snapshotComparator.ts';
import {
  checkFilesSyntaxIndependently,
  runIsolatedVerificationTests,
} from './testRunner.ts';
import type {
  DomainCheckResult,
  RepairVerificationItemResult,
  VerificationReport,
  VerificationRequest,
  VerificationVerdict,
} from './types.ts';
import {
  VERIFICATION_ENGINE_VERSION,
  VERIFICATION_VERDICT_RULE_VERSION,
} from './verificationRules.ts';

function computeDeterministicVerificationId(req: VerificationRequest): string {
  const sig = [
    req.ownerUserId,
    req.originalWorkspaceId,
    req.repairedWorkspaceId,
    req.repairPlanBatch.workspaceId,
    ...req.approvedRepairIds.slice().sort(),
  ].join('::');
  return `ver-${createHash('sha256').update(sig).digest('hex').slice(0, 12)}`;
}

function defaultEmptyDomain(): DomainCheckResult {
  return {
    checked: false,
    passed: true,
    inconclusive: false,
    evidence: [],
    warnings: [],
    errors: [],
  };
}

function determineItemVerdict(params: {
  integrityFailed: boolean;
  syntaxInvalid: boolean;
  anyStillPresentOrPartial: boolean;
  anyInconclusive: boolean;
  hasRegressions: boolean;
  checks: DomainCheckResult[];
  testRequested: boolean;
  testStatus?: string;
  newlyFailingTest: boolean;
  fileUnchangedWhenRepairApproved: boolean;
}): { verdict: VerificationVerdict; reasons: string[] } {
  const reasons: string[] = [];

  if (params.integrityFailed) {
    reasons.push('Patch provenance or workspace integrity check failed.');
  }
  if (params.syntaxInvalid) {
    reasons.push('Repaired file failed independent syntax parsing.');
  }
  if (params.anyStillPresentOrPartial) {
    reasons.push('Original finding remains present or only partially mitigated in fresh re-scan.');
  }
  if (params.hasRegressions) {
    reasons.push('Repair introduced one or more new regressions in modified file.');
  }
  if (params.newlyFailingTest || params.testStatus === 'failed' || params.testStatus === 'timed_out') {
    reasons.push(`Isolated test execution ${params.testStatus === 'timed_out' ? 'timed out' : 'failed'}.`);
  }
  for (const ch of params.checks) {
    if (ch.checked && ch.errors.length > 0) reasons.push(...ch.errors);
  }

  if (reasons.length > 0) {
    return { verdict: 'failed', reasons };
  }

  const domainInconclusive = params.checks.some((c) => c.checked && c.inconclusive);
  if (params.fileUnchangedWhenRepairApproved || params.anyInconclusive || domainInconclusive) {
    const incReasons = params.checks.flatMap((c) => c.warnings);
    if (params.fileUnchangedWhenRepairApproved) {
      incReasons.push('Approved repair did not produce a content change in the repaired snapshot.');
    }
    return {
      verdict: 'inconclusive',
      reasons:
        incReasons.length > 0
          ? incReasons
          : ['Available static evidence cannot conclusively verify resolution.'],
    };
  }

  const partialReasons: string[] = [];
  for (const ch of params.checks) {
    if (ch.checked && ch.warnings.length > 0) {
      partialReasons.push(...ch.warnings);
    }
  }
  if (params.testRequested && (params.testStatus === 'blocked' || params.testStatus === 'not_requested')) {
    partialReasons.push('Requested test suite could not be executed inside isolated sandbox.');
  }

  if (partialReasons.length > 0) {
    return { verdict: 'partially_verified', reasons: partialReasons };
  }

  return {
    verdict: 'verified',
    reasons: ['All independent static, structural, integrity, regression, and syntax checks passed.'],
  };
}

function aggregateOverallVerdict(items: RepairVerificationItemResult[], integrityPassed: boolean, regressionsCount: number): VerificationVerdict {
  if (!integrityPassed) return 'failed';
  if (items.some((i) => i.verdict === 'blocked')) return 'blocked';
  if (items.some((i) => i.verdict === 'failed') || regressionsCount > 0) return 'failed';
  if (items.length === 0) return 'inconclusive';
  if (items.some((i) => i.verdict === 'partially_verified')) return 'partially_verified';
  if (items.some((i) => i.verdict === 'inconclusive')) {
    return items.some((i) => i.verdict === 'verified') ? 'partially_verified' : 'inconclusive';
  }
  return 'verified';
}

export async function runIndependentVerification(
  request: VerificationRequest,
): Promise<VerificationReport> {
  const startedAt = Date.now();
  const verificationId = request.verificationId?.trim() || computeDeterministicVerificationId(request);
  const warnings: string[] = [];
  const limitations: string[] = [
    'Deterministic static and AST re-analysis verifies structural properties and known patterns; it cannot guarantee full production runtime correctness without comprehensive integration testing.',
  ];

  // 1. Pre-check snapshots & workspace ownership BEFORE analyzing anything
  const originalMap = buildNormalizedWorkspaceMap(request.originalFiles, 'original');
  const repairedMap = buildNormalizedWorkspaceMap(request.repairedFiles, 'repaired');

  const extraBoundaryErrors: string[] = [];
  if (request.originalRootDir) {
    extraBoundaryErrors.push(
      ...(await verifyDirectorySymlinkSafety(
        request.originalRootDir,
        Array.from(originalMap.filesByPath.keys()),
      )),
    );
  }
  if (request.repairedRootDir) {
    extraBoundaryErrors.push(
      ...(await verifyDirectorySymlinkSafety(
        request.repairedRootDir,
        Array.from(repairedMap.filesByPath.keys()),
      )),
    );
  }

  // Record read-only baseline SHA-256 maps to verify neither snapshot is ever mutated
  const initialOrigHashes = new Map(originalMap.hashesByPath);
  const initialRepHashes = new Map(repairedMap.hashesByPath);

  const snapshotComparison = compareWorkspaceSnapshots({
    originalMap,
    repairedMap,
    approvedRepairIds: request.approvedRepairIds,
    planBatch: request.repairPlanBatch,
    repairResults: request.repairResults,
    extraBoundaryErrors,
  });

  const patchIntegrity = verifyPatchIntegrity({
    ownerUserId: request.ownerUserId,
    requestOwnerUserId: request.requestOwnerUserId,
    approvedRepairIds: request.approvedRepairIds,
    planBatch: request.repairPlanBatch,
    repairResults: request.repairResults,
    originalMap,
    repairedMap,
    snapshotComparison,
  });

  // Block immediately on invalid ownership, boundary violations, symlink escapes, or missing workspace snapshots
  if (
    !patchIntegrity.ownershipValid ||
    snapshotComparison.boundaryErrors.length > 0 ||
    repairedMap.filesByPath.size === 0
  ) {
    const emptySummaries = {
      security: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
      performance: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
      quality: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
      dependency: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
    };
    const blockReason = !patchIntegrity.ownershipValid
      ? 'Verification blocked: workspace ownership mismatch.'
      : snapshotComparison.boundaryErrors[0] || 'Verification blocked: repaired workspace snapshot is empty.';
    return {
      verificationId,
      engineVersion: VERIFICATION_ENGINE_VERSION,
      verdictRuleVersion: VERIFICATION_VERDICT_RULE_VERSION,
      externalLlmUsed: false,
      readOnlyVerified: true,
      status: 'blocked',
      overallVerdict: 'blocked',
      repositoryId: request.repairPlanBatch.workspaceId,
      originalWorkspaceId: request.originalWorkspaceId,
      repairedWorkspaceId: request.repairedWorkspaceId,
      repairPlanId: request.repairPlanBatch.workspaceId,
      createdAt: request.requestedAt || new Date().toISOString(),
      totalRepairsExamined: 0,
      verifiedRepairs: 0,
      partiallyVerifiedRepairs: 0,
      failedRepairs: 0,
      inconclusiveRepairs: 0,
      blockedRepairs: Math.max(1, request.approvedRepairIds.length),
      regressionsDetected: 0,
      findingsResolved: 0,
      findingsRemaining: 0,
      newFindingsIntroduced: 0,
      snapshotComparison,
      patchIntegrity,
      repairVerifications: [],
      repairedFindingsClassified: [],
      syntaxResults: [],
      testResults: {
        requested: Boolean(request.executeTests),
        newlyPassing: false,
        stillFailing: false,
        newlyFailing: false,
        summary: blockReason,
      },
      perAgentSummaries: emptySummaries,
      limitations,
      warnings: [blockReason, ...snapshotComparison.boundaryErrors],
      durationMs: Math.max(1, Date.now() - startedAt),
    };
  }

  if (request.signal?.aborted) {
    throw new Error('Verification aborted via AbortSignal.');
  }

  const origInputList = Array.from(originalMap.filesByPath.values()).map((f) => ({
    path: f.path,
    content: f.content,
    language: f.language,
  }));
  const repInputList = Array.from(repairedMap.filesByPath.values()).map((f) => ({
    path: f.path,
    content: f.content,
    language: f.language,
  }));

  const depOpts = request.dependencyOptions ?? { allowNetworkAdvisoryLookup: false };

  // 2. Always execute fresh independent multi-agent analysis on repaired workspace (and baseline if not supplied)
  const baselineCoordPromise: Promise<CoordinatedDeterministicReport> = request.baselineCoordinatorReport
    ? Promise.resolve(request.baselineCoordinatorReport)
    : analyzeWithDeterministicCoordinator({
        files: origInputList,
        rootLabel: `${request.originalWorkspaceId}-baseline`,
        dependencyOptions: depOpts,
        signal: request.signal,
      }).then((r) => r.coordinator);

  const repairedCoordPromise = analyzeWithDeterministicCoordinator({
    files: repInputList,
    rootLabel: `${request.repairedWorkspaceId}-repaired`,
    dependencyOptions: depOpts,
    signal: request.signal,
  });

  const [baselineReport, repairedCoordOut] = await Promise.all([
    baselineCoordPromise,
    repairedCoordPromise,
  ]);

  if (request.signal?.aborted) {
    throw new Error('Verification aborted via AbortSignal.');
  }

  const repairedReport = repairedCoordOut.coordinator;
  const repSecurity: SecurityScanReport | null = repairedCoordOut.security;
  const repPerformance: PerformanceScanReport | null = repairedCoordOut.performance;
  const repQuality: QualityScanReport | null = repairedCoordOut.quality;
  const repDependency: DependencyScanReport | null = repairedCoordOut.dependency;

  // Also independently inspect baseline perf for Big-O regression checks
  let baselinePerf: PerformanceScanReport | null = null;
  if (snapshotComparison.modifiedFiles.length > 0) {
    const basePerfCoord = await analyzeWithDeterministicCoordinator({
      files: origInputList,
      enabledAgents: { security: false, performance: true, quality: false, dependency: false },
      signal: request.signal,
    });
    baselinePerf = basePerfCoord.performance;
  }

  // 3. Independent syntax re-parse on all modified & added repaired files (or all supported if none modified)
  const targetSyntaxPaths =
    snapshotComparison.modifiedFiles.length > 0
      ? snapshotComparison.modifiedFiles
      : Array.from(repairedMap.filesByPath.keys());
  const filesForSyntax = targetSyntaxPaths
    .map((p) => repairedMap.filesByPath.get(p))
    .filter((f): f is NonNullable<typeof f> => Boolean(f));
  const syntaxResults = checkFilesSyntaxIndependently(filesForSyntax);
  const syntaxByPath = new Map(syntaxResults.map((s) => [s.filePath, s]));

  const parseFailedPaths = new Set<string>(
    syntaxResults.filter((s) => s.supported && !s.valid).map((s) => s.filePath),
  );
  for (const perr of repairedCoordOut.intelligence.parsingErrors) {
    if (perr.fatal) parseFailedPaths.add(perr.filePath);
  }

  // 4. Independent finding comparison & regression detection
  const modifiedSet = new Set(snapshotComparison.modifiedFiles);
  const comparisonOut = compareBaselineAndRepairedFindings({
    baselineReport,
    repairedReport,
    planBatch: request.repairPlanBatch,
    approvedRepairIds: request.approvedRepairIds,
    modifiedPaths: modifiedSet,
    parseFailedInRepairedPaths: parseFailedPaths,
  });

  // 5. Optional safe isolated test execution
  const testResults = await runIsolatedVerificationTests({
    executeTests: Boolean(request.executeTests),
    originalFiles: origInputList,
    repairedFiles: repInputList,
    testFiles: request.isolatedTestFiles ?? [],
    requestedCommand: request.requestedTestCommand,
    timeoutMs: request.testTimeoutMs,
    maxOutputBytes: request.maxTestOutputBytes,
    signal: request.signal,
  });

  // 6. Build per-repair independent verification results
  const repairVerifications: RepairVerificationItemResult[] = [];
  const plansToVerify = request.repairPlanBatch.plans.filter(
    (p) => request.approvedRepairIds.includes(p.repairId) || request.repairResults.some((r) => r.repairId === p.repairId),
  );

  for (const plan of plansToVerify) {
    const filePath = plan.targetFile;
    const origHash = originalMap.hashesByPath.get(filePath) ?? null;
    const repFile = repairedMap.filesByPath.get(filePath);
    const repHash = repFile?.sha256 ?? null;

    const compsForRepair = comparisonOut.comparisons.filter((c) =>
      plan.sourceFindingIds.includes(c.originalFindingId),
    );
    const regressionsForFile = comparisonOut.newRegressions.filter((r) => r.filePath === filePath);
    const syntaxRes = syntaxByPath.get(filePath) ?? null;

    const relevantContent = repFile?.content ?? '';
    const relevantLang = repFile?.language ?? 'unknown';

    const secCheck = compsForRepair.some((c) => c.agent === 'security')
      ? verifySecurityForRepair({
          filePath,
          repairedContent: relevantContent,
          language: relevantLang,
          strategyId: plan.repairStrategyId,
          repairedSecurityReport: repSecurity,
          comparisonsForFile: compsForRepair,
          regressionsForFile,
        })
      : defaultEmptyDomain();

    const perfCheck = compsForRepair.some((c) => c.agent === 'performance')
      ? verifyPerformanceForRepair({
          filePath,
          baselinePerf,
          repairedPerf: repPerformance,
          comparisonsForFile: compsForRepair,
          regressionsForFile,
        })
      : defaultEmptyDomain();

    const qualCheck = compsForRepair.some((c) => c.agent === 'quality')
      ? verifyQualityForRepair({
          filePath,
          repairedContent: relevantContent,
          language: relevantLang,
          repairedQuality: repQuality,
          comparisonsForFile: compsForRepair,
          regressionsForFile,
        })
      : defaultEmptyDomain();

    const depCheck = compsForRepair.some((c) => c.agent === 'dependency')
      ? verifyDependencyForRepair({
          filePath,
          repairedDependency: repDependency,
          comparisonsForFile: compsForRepair,
          regressionsForFile,
        })
      : defaultEmptyDomain();

    const itemIntegrityIssues = patchIntegrity.issues.filter(
      (i) => i.repairId === plan.repairId || i.filePath === filePath,
    );

    const anyStillPresentOrPartial = compsForRepair.some(
      (c) => c.resolution === 'still_present' || c.resolution === 'partially_resolved',
    );
    const anyInconclusive =
      compsForRepair.length === 0 || compsForRepair.some((c) => c.resolution === 'inconclusive');

    const { verdict, reasons } = determineItemVerdict({
      integrityFailed: itemIntegrityIssues.length > 0,
      syntaxInvalid: Boolean(syntaxRes && syntaxRes.supported && !syntaxRes.valid),
      anyStillPresentOrPartial,
      anyInconclusive,
      hasRegressions: regressionsForFile.length > 0,
      checks: [secCheck, perfCheck, qualCheck, depCheck],
      testRequested: Boolean(request.executeTests),
      testStatus: testResults.repairedRun?.executionStatus,
      newlyFailingTest: testResults.newlyFailing,
      fileUnchangedWhenRepairApproved: snapshotComparison.approvedRepairsWithoutFileChange.includes(plan.repairId),
    });

    const itemLimitations: string[] = [];
    if (!request.executeTests) {
      itemLimitations.push('Dynamic unit/integration test execution was not run; verified through fresh static AST & rule scans.');
    }
    if (depCheck.checked && depCheck.inconclusive) {
      itemLimitations.push(...depCheck.warnings);
    }

    repairVerifications.push({
      repairId: plan.repairId,
      originalFindingIds: plan.sourceFindingIds,
      repairStrategyId: plan.repairStrategyId,
      filePath,
      originalFileHash: origHash,
      repairedFileHash: repHash,
      findingComparisons: compsForRepair,
      syntaxValidation: syntaxRes,
      securityCheck: secCheck,
      performanceCheck: perfCheck,
      qualityCheck: qualCheck,
      dependencyCheck: depCheck,
      regressions: regressionsForFile,
      testSummary: testResults,
      evidenceReferences: [
        ...secCheck.evidence,
        ...perfCheck.evidence,
        ...qualCheck.evidence,
        ...depCheck.evidence,
        ...compsForRepair.map((c) => c.reason),
      ],
      verdict,
      explanation: reasons.join(' '),
      limitations: itemLimitations,
    });
  }

  // Read-only invariant proof: verify SHA-256 maps identical before & after
  let readOnlyVerified = true;
  for (const [k, h] of initialOrigHashes.entries()) {
    const cur = originalMap.filesByPath.get(k);
    if (!cur || computeHashCheck(cur.content) !== h) readOnlyVerified = false;
  }
  for (const [k, h] of initialRepHashes.entries()) {
    const cur = repairedMap.filesByPath.get(k);
    if (!cur || computeHashCheck(cur.content) !== h) readOnlyVerified = false;
  }

  const verifiedRepairs = repairVerifications.filter((r) => r.verdict === 'verified').length;
  const partiallyVerifiedRepairs = repairVerifications.filter((r) => r.verdict === 'partially_verified').length;
  const failedRepairs = repairVerifications.filter((r) => r.verdict === 'failed').length;
  const inconclusiveRepairs = repairVerifications.filter((r) => r.verdict === 'inconclusive').length;
  const blockedRepairs = repairVerifications.filter((r) => r.verdict === 'blocked').length;

  const overallVerdict = aggregateOverallVerdict(
    repairVerifications,
    patchIntegrity.passed,
    comparisonOut.newRegressions.length,
  );

  const findingsResolved = comparisonOut.comparisons.filter((c) => c.resolution === 'resolved').length;
  const findingsRemaining = comparisonOut.comparisons.filter(
    (c) => c.resolution === 'still_present' || c.resolution === 'partially_resolved',
  ).length;

  return {
    verificationId,
    engineVersion: VERIFICATION_ENGINE_VERSION,
    verdictRuleVersion: VERIFICATION_VERDICT_RULE_VERSION,
    externalLlmUsed: false,
    readOnlyVerified,
    status: overallVerdict === 'blocked' ? 'blocked' : 'completed',
    overallVerdict,
    repositoryId: request.repairPlanBatch.workspaceId,
    originalWorkspaceId: request.originalWorkspaceId,
    repairedWorkspaceId: request.repairedWorkspaceId,
    repairPlanId: request.repairPlanBatch.workspaceId,
    createdAt: request.requestedAt || new Date().toISOString(),
    totalRepairsExamined: repairVerifications.length,
    verifiedRepairs,
    partiallyVerifiedRepairs,
    failedRepairs,
    inconclusiveRepairs,
    blockedRepairs,
    regressionsDetected: comparisonOut.newRegressions.length,
    findingsResolved,
    findingsRemaining,
    newFindingsIntroduced: comparisonOut.repairedClassified.filter(
      (f) => f.classification === 'new_regression' || f.classification === 'unrelated_new_finding',
    ).length,
    snapshotComparison,
    patchIntegrity,
    repairVerifications,
    repairedFindingsClassified: comparisonOut.repairedClassified,
    syntaxResults,
    testResults,
    perAgentSummaries: comparisonOut.perAgentSummaries,
    limitations,
    warnings: Array.from(new Set(warnings)),
    durationMs: Math.max(1, Date.now() - startedAt),
  };
}

function computeHashCheck(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}
