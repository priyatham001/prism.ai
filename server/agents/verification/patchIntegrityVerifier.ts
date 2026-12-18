import { normalizePosixPath } from '../../intelligence/index.ts';
import type { RepairPlanBatch, RepairResult } from '../repair/types.ts';
import type {
  NormalizedWorkspaceMap,
  PatchIntegrityIssue,
  PatchIntegrityResult,
  SnapshotComparisonResult,
} from './types.ts';

export function verifyPatchIntegrity(params: {
  ownerUserId: string;
  requestOwnerUserId?: string;
  approvedRepairIds: string[];
  planBatch: RepairPlanBatch;
  repairResults: RepairResult[];
  originalMap: NormalizedWorkspaceMap;
  repairedMap: NormalizedWorkspaceMap;
  snapshotComparison: SnapshotComparisonResult;
}): PatchIntegrityResult {
  const issues: PatchIntegrityIssue[] = [];
  const ownershipValid =
    !params.requestOwnerUserId || params.requestOwnerUserId === params.ownerUserId;

  if (!ownershipValid) {
    issues.push({
      repairId: 'workspace',
      filePath: '*',
      code: 'OWNER_MISMATCH',
      message: 'Workspace ownership verification failed; cross-user verification blocked.',
    });
  }

  const approvedSet = new Set(params.approvedRepairIds);
  const plansById = new Map(params.planBatch.plans.map((p) => [p.repairId, p]));
  let verifiedRepairCount = 0;

  for (const res of params.repairResults) {
    const normPath = normalizePosixPath(res.filePath) ?? res.filePath;
    const plan = plansById.get(res.repairId);

    if (!plan) {
      issues.push({
        repairId: res.repairId,
        filePath: normPath,
        code: 'MISSING_PLAN',
        message: `Repair result "${res.repairId}" has no corresponding plan in the Phase 7 repair batch.`,
      });
      continue;
    }

    if (res.status === 'applied_to_repair_workspace') {
      if (!approvedSet.has(res.repairId) || res.approvalStatus !== 'approved') {
        issues.push({
          repairId: res.repairId,
          filePath: normPath,
          code: 'UNAPPROVED_REPAIR',
          message: `Repair "${res.repairId}" appears applied without explicit human approval record.`,
        });
      }

      const actualBeforeHash = params.originalMap.hashesByPath.get(normPath);
      if (!actualBeforeHash || actualBeforeHash !== res.beforeHash || actualBeforeHash !== plan.originalFileHash) {
        issues.push({
          repairId: res.repairId,
          filePath: normPath,
          code: 'BEFORE_HASH_MISMATCH',
          message: `Recorded beforeHash does not match independent SHA-256 hash of original "${normPath}".`,
        });
      }

      const actualAfterHash = params.repairedMap.hashesByPath.get(normPath);
      if (!actualAfterHash || !res.afterHash || actualAfterHash !== res.afterHash) {
        issues.push({
          repairId: res.repairId,
          filePath: normPath,
          code: 'AFTER_HASH_MISMATCH',
          message: `Recorded afterHash does not match independent SHA-256 hash of repaired "${normPath}".`,
        });
      }

      const missingFindingMap = plan.sourceFindingIds.some((fid) => !res.findingIds.includes(fid));
      if (missingFindingMap || res.findingIds.length === 0) {
        issues.push({
          repairId: res.repairId,
          filePath: normPath,
          code: 'FINDING_MAPPING_MISMATCH',
          message: `Repair "${res.repairId}" finding mapping mismatches its planned source finding IDs.`,
        });
      }

      verifiedRepairCount += 1;
    }
  }

  for (const unexp of [
    ...params.snapshotComparison.unexpectedModifiedFiles,
    ...params.snapshotComparison.unexpectedAddedFiles,
    ...params.snapshotComparison.unexpectedDeletedFiles,
  ]) {
    issues.push({
      repairId: 'untracked',
      filePath: unexp,
      code: 'UNEXPECTED_FILE_CHANGE',
      message: `Unplanned workspace change detected in "${unexp}" outside approved repair plan.`,
    });
  }

  return {
    passed: ownershipValid && issues.length === 0,
    ownershipValid,
    trustedPhase7Metadata: false,
    issues,
    verifiedRepairCount,
  };
}
