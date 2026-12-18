import { runIndependentVerification } from './verificationEngine.ts';
import type { VerificationReport, VerificationRequest } from './types.ts';

export * from './types.ts';
export {
  VERIFICATION_ENGINE_VERSION,
  VERIFICATION_RULES,
  VERIFICATION_VERDICT_RULE_VERSION,
  getVerificationRuleById,
  getVerificationRulesForTargetRule,
} from './verificationRules.ts';
export {
  buildNormalizedWorkspaceMap,
  compareWorkspaceSnapshots,
  verifyDirectorySymlinkSafety,
} from './snapshotComparator.ts';
export { verifyPatchIntegrity } from './patchIntegrityVerifier.ts';
export {
  buildPositionIndependentFingerprint,
  compareBaselineAndRepairedFindings,
} from './findingReanalyzer.ts';
export { verifySecurityForRepair } from './securityVerifier.ts';
export {
  verifyPerformanceForRepair,
  verifyQualityForRepair,
} from './performanceAndQualityVerifier.ts';
export { verifyDependencyForRepair } from './dependencyAndRegressionVerifier.ts';
export {
  checkFilesSyntaxIndependently,
  runIsolatedVerificationTests,
} from './testRunner.ts';
export { runIndependentVerification } from './verificationEngine.ts';

interface StoredVerificationEntry {
  ownerUserId: string;
  report: VerificationReport;
}

// Owner-scoped verification report registry (uses existing backend memory/store pattern without adding another DB)
const verificationLedger = new Map<string, StoredVerificationEntry>();

export async function verifyRepairsIndependently(
  request: VerificationRequest,
): Promise<VerificationReport> {
  const report = await runIndependentVerification(request);
  verificationLedger.set(report.verificationId, {
    ownerUserId: request.ownerUserId,
    report,
  });
  return report;
}

export function getStoredVerificationReport(
  ownerUserId: string,
  verificationId: string,
): VerificationReport | null {
  const rec = verificationLedger.get(verificationId);
  if (!rec || rec.ownerUserId !== ownerUserId) {
    return null;
  }
  return rec.report;
}
