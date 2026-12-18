import type { DependencyScanReport } from '../dependency/types.ts';
import type { DomainCheckResult, FindingComparisonItem, VerificationFinding } from './types.ts';

export function verifyDependencyForRepair(params: {
  filePath: string;
  repairedDependency: DependencyScanReport | null;
  comparisonsForFile: FindingComparisonItem[];
  regressionsForFile: VerificationFinding[];
}): DomainCheckResult {
  const evidence: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!params.repairedDependency) {
    return {
      checked: false,
      passed: false,
      inconclusive: true,
      evidence,
      warnings: ['Independent Dependency Agent report unavailable during verification.'],
      errors: [],
    };
  }

  const depComps = params.comparisonsForFile.filter((c) => c.agent === 'dependency');
  const unresolvedVulns = depComps.filter(
    (c) => c.resolution === 'still_present' || c.resolution === 'partially_resolved',
  );
  if (unresolvedVulns.length > 0) {
    errors.push(
      `Dependency vulnerability/defect still present after repair: ${unresolvedVulns.map((u) => u.ruleId).join(', ')}.`,
    );
  }

  // Catch Scenario 40: package.json updated while package-lock.json still resolves old vulnerable version!
  const mismatchesInRepaired = params.repairedDependency.findings.filter(
    (f) =>
      f.ruleId === 'DEP-VERSION-001' &&
      (f.manifestPath === params.filePath || f.lockfilePath === params.filePath),
  );
  if (mismatchesInRepaired.length > 0) {
    errors.push(
      `Manifest and lockfile out of sync after repair (${mismatchesInRepaired[0].title}); lockfile may still pin vulnerable release.`,
    );
  }

  // Also check if ANY transitive or direct vulnerability remains on repaired lockfiles
  const remainingLockVulns = params.repairedDependency.findings.filter(
    (f) => f.category === 'vulnerability' && (f.manifestPath === params.filePath || f.lockfilePath === params.filePath || f.ruleId === 'DEP-TRANSITIVE-001'),
  );
  if (remainingLockVulns.length > 0 && unresolvedVulns.length === 0) {
    errors.push(
      `Repaired workspace still resolves vulnerable dependency: ${remainingLockVulns.map((v) => `${v.packageName}@${v.resolvedVersion}`).join(', ')}.`,
    );
  }

  const depRegressions = params.regressionsForFile.filter((r) => r.agentName === 'dependency');
  if (depRegressions.length > 0) {
    errors.push(
      `Repair introduced new dependency finding(s): ${depRegressions.map((r) => r.ruleId).join(', ')}.`,
    );
  }

  let inconclusive = false;
  if (params.repairedDependency.unsupportedFiles.length > 0) {
    inconclusive = true;
    warnings.push(
      `Dependency lockfile format unsupported for full verification: ${params.repairedDependency.unsupportedFiles.map((u) => u.path).join(', ')}.`,
    );
  }
  if (
    params.repairedDependency.advisoryStatus === 'unavailable' ||
    params.repairedDependency.advisoryStatus === 'stale'
  ) {
    inconclusive = true;
    warnings.push(
      `Advisory feed status is "${params.repairedDependency.advisoryStatus}"; vulnerability resolution could not be freshly confirmed against current advisories.`,
    );
  }

  if (errors.length === 0 && !inconclusive && depComps.some((c) => c.resolution === 'resolved')) {
    evidence.push(
      `Fresh Dependency Agent re-analysis confirms manifest & lockfile consistency and zero remaining advisory matches.`,
    );
  }

  return {
    checked: true,
    passed: errors.length === 0 && !inconclusive,
    inconclusive,
    evidence,
    warnings,
    errors,
  };
}
