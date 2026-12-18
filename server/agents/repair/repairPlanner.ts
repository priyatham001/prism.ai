import { computeSha256 } from './astRepairEngine.ts';
import { evaluateFindingForDeterministicRepair } from './repairEligibility.ts';
import { applyOperationsToContent } from './patchValidator.ts';
import { REPAIR_ENGINE_VERSION } from './repairRules.ts';
import type {
  DeterministicRepairPlanRequest,
  RepairCandidate,
  RepairConflictDetail,
  RepairPatchOperation,
  RepairPlan,
  RepairPlanBatch,
} from './types.ts';
import { detectLanguage, normalizePosixPath } from '../../intelligence/index.ts';

function opsOverlap(a: RepairPatchOperation, b: RepairPatchOperation): boolean {
  if (a.filePath !== b.filePath) return false;
  // Treat zero-length deletions/insertions at exact same byte offset OR overlapping byte intervals OR identical single line (for multi-node AST safety) as conflict unless distinct offsets on non-overlapping lines
  const byteOverlap = a.startOffset < b.endOffset && b.startOffset < a.endOffset;
  const sameZeroAnchor = a.startOffset === b.startOffset && (a.startOffset === a.endOffset || b.startOffset === b.endOffset);
  return byteOverlap || sameZeroAnchor;
}

function stableRepairId(targetFile: string, strategyId: string, ops: RepairPatchOperation[]): string {
  const sig = ops
    .map((o) => `${o.startOffset}:${o.endOffset}:${o.originalTextSha256}=>${computeSha256(o.replacementText)}`)
    .sort()
    .join('|');
  return `rep-${computeSha256(`${targetFile}::${strategyId}::${sig}`).slice(0, 14)}`;
}

export function planDeterministicRepairs(
  request: DeterministicRepairPlanRequest,
): RepairPlanBatch {
  const workspaceId = request.workspaceId?.trim() || `ws-${computeSha256(JSON.stringify(request.files.map((f) => f.path).sort())).slice(0, 10)}`;
  const snapshotCreatedAt = new Date().toISOString();

  const filesByPath = new Map<
    string,
    { path: string; content: string; language: string; sha256: string }
  >();
  const sourceFileHashes: Record<string, string> = {};

  for (const raw of request.files) {
    if (!raw || typeof raw.path !== 'string' || typeof raw.content !== 'string') continue;
    const norm = normalizePosixPath(raw.path);
    if (!norm) continue;
    const lang = raw.language || detectLanguage(norm, raw.content).language;
    const sha256 = computeSha256(raw.content);
    filesByPath.set(norm, { path: norm, content: raw.content, language: lang, sha256 });
    sourceFileHashes[norm] = sha256;
  }

  const allFindings = [
    ...request.coordinatorReport.findings,
    ...request.coordinatorReport.rejectedFindings,
  ];

  const candidates: RepairCandidate[] = [];
  const rawPlans: RepairPlan[] = [];
  const dedupeMap = new Map<string, RepairPlan>();

  for (const finding of allFindings) {
    if (request.signal?.aborted) break;

    const evaluated = evaluateFindingForDeterministicRepair({
      finding,
      filesByPath,
    });
    candidates.push(evaluated.candidate);

    if (
      evaluated.candidate.eligibility === 'auto_repair_eligible' &&
      evaluated.strategy &&
      evaluated.operations &&
      evaluated.operations.length > 0
    ) {
      const targetFile = evaluated.operations[0].filePath;
      const origContent = filesByPath.get(targetFile)!.content;
      const origHash = sourceFileHashes[targetFile];
      const repairId = stableRepairId(targetFile, evaluated.strategy.strategyId, evaluated.operations);

      const existing = dedupeMap.get(repairId);
      if (existing) {
        if (!existing.sourceFindingIds.includes(finding.findingId)) {
          existing.sourceFindingIds.push(finding.findingId);
        }
        continue;
      }

      const previewContent = applyOperationsToContent(origContent, evaluated.operations);
      const expectedModifiedFileHash = computeSha256(previewContent);

      const plan: RepairPlan = {
        repairId,
        sourceFindingIds: [finding.findingId],
        targetFile,
        originalFileHash: origHash,
        expectedModifiedFileHash,
        repairStrategyId: evaluated.strategy.strategyId,
        strategyName: evaluated.strategy.name,
        explanation: evaluated.planExplanation || evaluated.candidate.eligibilityExplanation,
        operations: evaluated.operations,
        preconditionChecks: evaluated.strategy.preconditions,
        postconditionChecks: evaluated.strategy.postconditions,
        dependsOnRepairIds: [],
        conflictsWithRepairIds: [],
        status: 'awaiting_approval',
        estimatedRisk: evaluated.strategy.riskLevel,
        humanApprovalRequired: evaluated.strategy.requiresHumanApproval,
      };
      dedupeMap.set(repairId, plan);
      rawPlans.push(plan);
    }
  }

  // Deterministic ordering by filePath then startOffset descending
  rawPlans.sort((a, b) => {
    const fCmp = a.targetFile.localeCompare(b.targetFile);
    if (fCmp !== 0) return fCmp;
    const offA = a.operations[0]?.startOffset ?? 0;
    const offB = b.operations[0]?.startOffset ?? 0;
    return offB - offA || a.repairId.localeCompare(b.repairId);
  });

  // Detect overlapping conflicts across plans targeting the same file (never pick arbitrarily!)
  const conflicts: RepairConflictDetail[] = [];
  const plansByFile = new Map<string, RepairPlan[]>();
  for (const p of rawPlans) {
    const list = plansByFile.get(p.targetFile) ?? [];
    list.push(p);
    plansByFile.set(p.targetFile, list);
  }

  const conflictingPlanIdSet = new Set<string>();
  for (const [filePath, list] of plansByFile.entries()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const pA = list[i];
        const pB = list[j];
        let hasOverlap = false;
        let overlapStart = Number.MAX_SAFE_INTEGER;
        let overlapEnd = 0;
        for (const opA of pA.operations) {
          for (const opB of pB.operations) {
            if (opsOverlap(opA, opB)) {
              hasOverlap = true;
              overlapStart = Math.min(overlapStart, opA.startLine, opB.startLine);
              overlapEnd = Math.max(overlapEnd, opA.endLine, opB.endLine);
            }
          }
        }
        if (hasOverlap) {
          pA.status = 'conflict';
          pB.status = 'conflict';
          if (!pA.conflictsWithRepairIds.includes(pB.repairId)) pA.conflictsWithRepairIds.push(pB.repairId);
          if (!pB.conflictsWithRepairIds.includes(pA.repairId)) pB.conflictsWithRepairIds.push(pA.repairId);
          conflictingPlanIdSet.add(pA.repairId);
          conflictingPlanIdSet.add(pB.repairId);

          conflicts.push({
            conflictId: `conf-${computeSha256(`${filePath}::${pA.repairId}::${pB.repairId}`).slice(0, 10)}`,
            filePath,
            reason: 'overlapping_range',
            conflictingPlanIds: [pA.repairId, pB.repairId],
            conflictingFindingIds: [...pA.sourceFindingIds, ...pB.sourceFindingIds],
            conflictingStrategyIds: [pA.repairStrategyId, pB.repairStrategyId],
            overlapStartLine: overlapStart === Number.MAX_SAFE_INTEGER ? 1 : overlapStart,
            overlapEndLine: Math.max(1, overlapEnd),
          });
        }
      }
    }
  }

  // Reflect conflicts cleanly back into candidates
  const conflictingFindingIds = new Set(
    rawPlans.filter((p) => p.status === 'conflict').flatMap((p) => p.sourceFindingIds),
  );
  for (const cand of candidates) {
    if (conflictingFindingIds.has(cand.findingId) && cand.eligibility === 'auto_repair_eligible') {
      cand.eligibility = 'blocked_by_conflict';
      cand.eligibilityExplanation =
        'Blocked by overlapping transformation on identical AST range; manual resolution required.';
    }
  }

  const executionOrder = rawPlans
    .filter((p) => p.status !== 'conflict')
    .map((p) => p.repairId);

  return {
    engineVersion: REPAIR_ENGINE_VERSION,
    externalLlmUsed: false,
    workspaceId,
    snapshotCreatedAt,
    sourceFileHashes,
    candidates,
    plans: rawPlans,
    conflicts,
    executionOrder,
    summary: {
      totalFindings: candidates.length,
      eligibleCount: candidates.filter((c) => c.eligibility === 'auto_repair_eligible').length,
      plannedCount: executionOrder.length,
      conflictCount: conflictingPlanIdSet.size,
      manualReviewCount: candidates.filter((c) => c.eligibility === 'manual_review_required').length,
      unsupportedCount: candidates.filter((c) => c.eligibility === 'unsupported_repair').length,
      blockedCount: candidates.filter(
        (c) =>
          c.eligibility === 'blocked_by_conflict' ||
          c.eligibility === 'blocked_by_dependency' ||
          c.eligibility === 'insufficient_evidence',
      ).length,
    },
  };
}
