import fs from 'node:fs/promises';
import path from 'node:path';
import { detectLanguage, normalizePosixPath } from '../../intelligence/index.ts';
import { computeSha256 } from './astRepairEngine.ts';
import {
  applyOperationsToContent,
  validatePostApplication,
  validatePreApplication,
} from './patchValidator.ts';
import type {
  DeterministicRepairApplyRequest,
  DeterministicRepairApplyResponse,
  RepairExecutionLogEntry,
  RepairPlan,
  RepairResult,
  RepairWorkspaceFile,
  RepairWorkspaceState,
} from './types.ts';

// Isolated user-scoped repair workspace store (original repositories are NEVER touched)
const workspaceStore = new Map<string, RepairWorkspaceState>();

function makeWorkspaceKey(ownerUserId: string, workspaceId: string): string {
  return `${ownerUserId}::${workspaceId}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function getRepairWorkspaceStatus(
  ownerUserId: string,
  workspaceId: string,
): RepairWorkspaceState | null {
  return workspaceStore.get(makeWorkspaceKey(ownerUserId, workspaceId)) ?? null;
}

export function applyDeterministicRepairPlan(
  request: DeterministicRepairApplyRequest,
): DeterministicRepairApplyResponse {
  const { workspaceId, ownerUserId, planBatch, approvedRepairIds, explicitApproval, originalFiles } = request;
  const warnings: string[] = [];
  const executionLog: RepairExecutionLogEntry[] = [];

  const origRecord: Record<string, RepairWorkspaceFile> = {};
  const workingRecord: Record<string, RepairWorkspaceFile> = {};
  const workspacePaths = new Set<string>();

  for (const raw of originalFiles) {
    if (!raw || typeof raw.path !== 'string' || typeof raw.content !== 'string') continue;
    const norm = normalizePosixPath(raw.path);
    if (!norm) {
      warnings.push(`Rejected unsafe path "${raw.path}" outside workspace.`);
      continue;
    }
    const language = raw.language || detectLanguage(norm, raw.content).language;
    const sha256 = computeSha256(raw.content);
    const wf: RepairWorkspaceFile = { path: norm, content: raw.content, sha256, language };
    origRecord[norm] = { ...wf };
    workingRecord[norm] = { ...wf };
    workspacePaths.add(norm);
  }

  if (!explicitApproval || approvedRepairIds.length === 0) {
    const blockedResults: RepairResult[] = planBatch.plans.map((p) => ({
      repairId: p.repairId,
      findingIds: p.sourceFindingIds,
      filePath: p.targetFile,
      strategyId: p.repairStrategyId,
      status: 'awaiting_approval',
      appliedOperations: [],
      beforeHash: p.originalFileHash,
      afterHash: null,
      validation: {
        preChecksPassed: false,
        postChecksPassed: false,
        syntaxValid: false,
        postconditionPassed: false,
        checks: [],
        errors: ['Explicit human approval is required before applying deterministic patches.'],
        warnings: [],
      },
      preconditions: p.preconditionChecks,
      postconditions: p.postconditionChecks,
      failureReason: 'Human approval required before applying repair patches.',
      reversible: false,
      approvalStatus: 'awaiting_approval',
      executionLog: [],
    }));
    return {
      externalLlmUsed: false,
      workspaceId,
      status: 'blocked',
      results: blockedResults,
      repairedFiles: workingRecord,
      originalFiles: origRecord,
      executionLog: [],
      warnings: ['Repair application blocked: explicit human approval is required.'],
    };
  }

  const approvedSet = new Set(approvedRepairIds);
  const selectedPlans: RepairPlan[] = [];
  const results: RepairResult[] = [];

  for (const plan of planBatch.plans) {
    if (!approvedSet.has(plan.repairId)) {
      results.push({
        repairId: plan.repairId,
        findingIds: plan.sourceFindingIds,
        filePath: plan.targetFile,
        strategyId: plan.repairStrategyId,
        status: 'rejected',
        appliedOperations: [],
        beforeHash: plan.originalFileHash,
        afterHash: null,
        validation: {
          preChecksPassed: false,
          postChecksPassed: false,
          syntaxValid: false,
          postconditionPassed: false,
          checks: [],
          errors: [],
          warnings: ['Excluded from approved batch selection by reviewer.'],
        },
        preconditions: plan.preconditionChecks,
        postconditions: plan.postconditionChecks,
        reversible: false,
        approvalStatus: 'rejected',
        executionLog: [
          {
            timestamp: nowIso(),
            repairId: plan.repairId,
            filePath: plan.targetFile,
            action: 'rejected',
            detail: 'Not included in explicit approved plan list.',
          },
        ],
      });
      continue;
    }

    if (plan.status === 'conflict') {
      results.push({
        repairId: plan.repairId,
        findingIds: plan.sourceFindingIds,
        filePath: plan.targetFile,
        strategyId: plan.repairStrategyId,
        status: 'conflict',
        appliedOperations: [],
        beforeHash: plan.originalFileHash,
        afterHash: null,
        validation: {
          preChecksPassed: false,
          postChecksPassed: false,
          syntaxValid: false,
          postconditionPassed: false,
          checks: [],
          errors: [`Conflicts with plans: ${plan.conflictsWithRepairIds.join(', ')}`],
          warnings: [],
        },
        preconditions: plan.preconditionChecks,
        postconditions: plan.postconditionChecks,
        failureReason: 'Conflicting patch ranges cannot be applied safely.',
        reversible: false,
        approvalStatus: 'approved',
        executionLog: [],
      });
      continue;
    }

    selectedPlans.push(plan);
  }

  // Group approved non-conflicting plans by targetFile for transactional per-file application
  const byFile = new Map<string, RepairPlan[]>();
  for (const p of selectedPlans) {
    const normTarget = normalizePosixPath(p.targetFile) ?? p.targetFile;
    const list = byFile.get(normTarget) ?? [];
    list.push(p);
    byFile.set(normTarget, list);
  }

  const appliedMap: Record<string, RepairResult> = {};

  for (const [targetFile, filePlans] of byFile.entries()) {
    if (request.signal?.aborted) break;

    const currentFileObj = workingRecord[targetFile];
    const snapshotContent = currentFileObj?.content;

    // 1. Pre-checks for EVERY approved plan targeting this file
    const validPlansForFile: RepairPlan[] = [];
    for (const plan of filePlans) {
      const pre = validatePreApplication({
        plan,
        currentContent: snapshotContent,
        workspacePaths,
      });
      if (!pre.ok) {
        const failLog: RepairExecutionLogEntry = {
          timestamp: nowIso(),
          repairId: plan.repairId,
          filePath: targetFile,
          action: 'rolled_back',
          detail: pre.errors.join(' '),
        };
        executionLog.push(failLog);
        results.push({
          repairId: plan.repairId,
          findingIds: plan.sourceFindingIds,
          filePath: targetFile,
          strategyId: plan.repairStrategyId,
          status: 'validation_failed',
          appliedOperations: [],
          beforeHash: currentFileObj?.sha256 ?? plan.originalFileHash,
          afterHash: null,
          validation: {
            preChecksPassed: false,
            postChecksPassed: false,
            syntaxValid: false,
            postconditionPassed: false,
            checks: pre.checks,
            errors: pre.errors,
            warnings: [],
          },
          preconditions: plan.preconditionChecks,
          postconditions: plan.postconditionChecks,
          failureReason: pre.errors[0],
          reversible: false,
          approvalStatus: 'approved',
          executionLog: [failLog],
        });
      } else {
        validPlansForFile.push(plan);
      }
    }

    if (validPlansForFile.length === 0 || typeof snapshotContent !== 'string' || !currentFileObj) {
      continue;
    }

    // 2. Apply all non-conflicting operations bottom-to-top in isolated repaired workspace buffer
    const combinedOps = validPlansForFile.flatMap((p) => p.operations);
    const modifiedContent = applyOperationsToContent(snapshotContent, combinedOps);
    const afterHash = computeSha256(modifiedContent);

    let fileAllValid = true;
    const perPlanValidations = new Map<string, ReturnType<typeof validatePostApplication>>();

    for (const plan of validPlansForFile) {
      const post = validatePostApplication({
        plan,
        originalContent: snapshotContent,
        modifiedContent,
        language: currentFileObj.language,
      });
      perPlanValidations.set(plan.repairId, post);
      if (!post.postChecksPassed) {
        fileAllValid = false;
      }
    }

    if (!fileAllValid) {
      // Transactional rollback on this file: workingRecord[targetFile] remains untouched!
      warnings.push(`Rolled back patch batch on "${targetFile}" after post-application validation failure.`);
      for (const plan of validPlansForFile) {
        const post = perPlanValidations.get(plan.repairId)!;
        const logEntry: RepairExecutionLogEntry = {
          timestamp: nowIso(),
          repairId: plan.repairId,
          filePath: targetFile,
          action: 'rolled_back',
          detail: post.errors.join(' ') || 'Post-application validation failed; file left clean.',
        };
        executionLog.push(logEntry);
        results.push({
          repairId: plan.repairId,
          findingIds: plan.sourceFindingIds,
          filePath: targetFile,
          strategyId: plan.repairStrategyId,
          status: 'validation_failed',
          appliedOperations: [],
          beforeHash: currentFileObj.sha256,
          afterHash: null,
          validation: post,
          preconditions: plan.preconditionChecks,
          postconditions: plan.postconditionChecks,
          failureReason: post.errors[0] || 'Post-application validation failed.',
          reversible: false,
          approvalStatus: 'approved',
          executionLog: [logEntry],
        });
      }
      continue;
    }

    // Commit strictly to workingRecord (separate from origRecord!)
    workingRecord[targetFile] = {
      ...currentFileObj,
      content: modifiedContent,
      sha256: afterHash,
    };

    for (const plan of validPlansForFile) {
      const post = perPlanValidations.get(plan.repairId)!;
      const logEntry: RepairExecutionLogEntry = {
        timestamp: nowIso(),
        repairId: plan.repairId,
        filePath: targetFile,
        action: 'applied',
        detail: `Applied ${plan.repairStrategyId} (${plan.operations.length} op) inside isolated repair workspace.`,
      };
      executionLog.push(logEntry);
      const resItem: RepairResult = {
        repairId: plan.repairId,
        findingIds: plan.sourceFindingIds,
        filePath: targetFile,
        strategyId: plan.repairStrategyId,
        status: 'applied_to_repair_workspace',
        appliedOperations: plan.operations,
        beforeHash: currentFileObj.sha256,
        afterHash,
        validation: post,
        preconditions: plan.preconditionChecks,
        postconditions: plan.postconditionChecks,
        reversible: true,
        approvalStatus: 'approved',
        executionLog: [logEntry],
      };
      results.push(resItem);
      appliedMap[plan.repairId] = resItem;
    }
  }

  const wsState: RepairWorkspaceState = {
    workspaceId,
    ownerUserId,
    createdAt: workspaceStore.get(makeWorkspaceKey(ownerUserId, workspaceId))?.createdAt ?? nowIso(),
    updatedAt: nowIso(),
    originalFiles: origRecord,
    repairedFiles: workingRecord,
    appliedRepairs: appliedMap,
    executionHistory: [
      ...(workspaceStore.get(makeWorkspaceKey(ownerUserId, workspaceId))?.executionHistory ?? []),
      ...executionLog,
    ],
  };
  workspaceStore.set(makeWorkspaceKey(ownerUserId, workspaceId), wsState);

  const appliedCount = results.filter((r) => r.status === 'applied_to_repair_workspace').length;
  const failedCount = results.filter((r) => r.status === 'validation_failed' || r.status === 'conflict').length;
  const overallStatus: DeterministicRepairApplyResponse['status'] =
    appliedCount > 0 && failedCount === 0
      ? 'applied'
      : appliedCount > 0
        ? 'partial'
        : 'rolled_back';

  return {
    externalLlmUsed: false,
    workspaceId,
    status: overallStatus,
    results,
    repairedFiles: workingRecord,
    originalFiles: origRecord,
    executionLog,
    warnings,
  };
}

export function revertDeterministicRepair(params: {
  ownerUserId: string;
  workspaceId: string;
  repairId: string;
  currentFileContent?: string;
}):
  | {
      ok: true;
      filePath: string;
      restoredContent: string;
      restoredHash: string;
      workspace: RepairWorkspaceState;
    }
  | {
      ok: false;
      code: 'NOT_FOUND' | 'HASH_MISMATCH' | 'NOT_REVERSIBLE';
      error: string;
    } {
  const key = makeWorkspaceKey(params.ownerUserId, params.workspaceId);
  const ws = workspaceStore.get(key);
  if (!ws) {
    return { ok: false, code: 'NOT_FOUND', error: 'Repair workspace not found for active user.' };
  }

  const targetRepair = ws.appliedRepairs[params.repairId];
  if (!targetRepair) {
    return { ok: false, code: 'NOT_FOUND', error: `Applied repair "${params.repairId}" not found in workspace.` };
  }

  if (!targetRepair.reversible || !targetRepair.afterHash) {
    return { ok: false, code: 'NOT_REVERSIBLE', error: 'Repair record cannot be automatically reverted.' };
  }

  const curFile = ws.repairedFiles[targetRepair.filePath];
  const contentToVerify =
    typeof params.currentFileContent === 'string' ? params.currentFileContent : curFile?.content;
  if (typeof contentToVerify !== 'string') {
    return { ok: false, code: 'NOT_FOUND', error: `File "${targetRepair.filePath}" missing in repair workspace.` };
  }

  const currentHash = computeSha256(contentToVerify);
  if (currentHash !== targetRepair.afterHash) {
    return {
      ok: false,
      code: 'HASH_MISMATCH',
      error: 'Revert blocked: file content has been modified outside expected post-repair state.',
    };
  }

  const origFile = ws.originalFiles[targetRepair.filePath];
  if (!origFile) {
    return { ok: false, code: 'NOT_FOUND', error: `Original snapshot missing for "${targetRepair.filePath}".` };
  }

  // Restore exact original snapshot for single-plan file or reverse exact applied ops cleanly
  const otherAppliedOnSameFile = Object.values(ws.appliedRepairs).filter(
    (r) =>
      r.repairId !== params.repairId &&
      r.filePath === targetRepair.filePath &&
      r.status === 'applied_to_repair_workspace',
  );

  let restoredContent: string;
  if (otherAppliedOnSameFile.length === 0) {
    restoredContent = origFile.content;
  } else {
    restoredContent = applyOperationsToContent(
      origFile.content,
      otherAppliedOnSameFile.flatMap((r) => r.appliedOperations),
    );
  }

  const restoredHash = computeSha256(restoredContent);
  ws.repairedFiles[targetRepair.filePath] = {
    ...origFile,
    content: restoredContent,
    sha256: restoredHash,
  };
  targetRepair.status = 'rejected';
  targetRepair.approvalStatus = 'rejected';
  const revertLog: RepairExecutionLogEntry = {
    timestamp: nowIso(),
    repairId: params.repairId,
    filePath: targetRepair.filePath,
    action: 'reverted',
    detail: `Reverted repair "${params.repairId}" cleanly back to verified baseline.`,
  };
  targetRepair.executionLog.push(revertLog);
  ws.executionHistory.push(revertLog);
  ws.updatedAt = nowIso();

  return {
    ok: true,
    filePath: targetRepair.filePath,
    restoredContent,
    restoredHash,
    workspace: ws,
  };
}

/**
 * Safely writes isolated repaired workspace files ONLY inside an explicit separate disk directory
 * after verifying strict containment and rejecting any symlink or traversal escape. Never writes
 * into original repository paths.
 */
export async function writeIsolatedRepairFilesToDisk(params: {
  originalRootDir: string;
  repairOutputDir: string;
  repairedFiles: Record<string, RepairWorkspaceFile>;
}): Promise<{ ok: true; writtenPaths: string[] } | { ok: false; error: string }> {
  const realOrig = await fs.realpath(params.originalRootDir).catch(() => path.resolve(params.originalRootDir));
  await fs.mkdir(params.repairOutputDir, { recursive: true });
  const realRepairRoot = await fs.realpath(params.repairOutputDir);

  if (
    realRepairRoot === realOrig ||
    realRepairRoot.startsWith(`${realOrig}${path.sep}`) ||
    realOrig.startsWith(`${realRepairRoot}${path.sep}`)
  ) {
    return {
      ok: false,
      error: 'Refused to write repairs inside or overlapping the original repository directory.',
    };
  }

  const normPrefix = realRepairRoot.endsWith(path.sep) ? realRepairRoot : `${realRepairRoot}${path.sep}`;
  const writtenPaths: string[] = [];

  for (const [relPath, fileObj] of Object.entries(params.repairedFiles)) {
    const cleanRel = normalizePosixPath(relPath);
    if (!cleanRel) {
      return { ok: false, error: `Rejected unsafe relative repair path "${relPath}".` };
    }
    const targetAbs = path.resolve(realRepairRoot, cleanRel);
    if (!targetAbs.startsWith(normPrefix)) {
      return { ok: false, error: `Blocked path traversal escape for "${relPath}".` };
    }

    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    // Verify parent directory symlink resolution remains strictly confined inside realRepairRoot
    const realParent = await fs.realpath(path.dirname(targetAbs));
    if (realParent !== realRepairRoot && !realParent.startsWith(normPrefix)) {
      return { ok: false, error: `Blocked symlink directory escape for "${relPath}".` };
    }

    await fs.writeFile(targetAbs, fileObj.content, 'utf8');
    writtenPaths.push(cleanRel);
  }

  return { ok: true, writtenPaths };
}
