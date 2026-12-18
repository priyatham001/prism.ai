import type { CodeFixSuggestion } from '../../../src/types/contracts.ts';
import { detectLanguage, normalizePosixPath } from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import { applyOperationsToContent, validatePostApplication } from './patchValidator.ts';
import {
  applyDeterministicRepairPlan,
  getRepairWorkspaceStatus,
  revertDeterministicRepair,
  writeIsolatedRepairFilesToDisk,
} from './repairExecutor.ts';
import { planDeterministicRepairs } from './repairPlanner.ts';
import type { DeterministicRepairPlanRequest, RepairPlanBatch } from './types.ts';

export * from './types.ts';
export {
  DETERMINISTIC_REPAIR_STRATEGIES,
  REPAIR_ENGINE_VERSION,
  REPAIR_STRATEGY_BY_ID,
} from './repairRules.ts';
export { computeSha256 } from './astRepairEngine.ts';
export {
  buildDeterministicOperationsForFinding,
  findStrategiesForRule,
} from './repairRegistry.ts';
export { evaluateFindingForDeterministicRepair } from './repairEligibility.ts';
export {
  applyOperationsToContent,
  validatePostApplication,
  validatePreApplication,
} from './patchValidator.ts';
export { planDeterministicRepairs } from './repairPlanner.ts';
export {
  applyDeterministicRepairPlan,
  getRepairWorkspaceStatus,
  revertDeterministicRepair,
  writeIsolatedRepairFilesToDisk,
} from './repairExecutor.ts';

export function createDeterministicRepairPlan(
  request: DeterministicRepairPlanRequest,
): RepairPlanBatch {
  return planDeterministicRepairs(request);
}

/**
 * Adapts deterministic Phase 7 RepairPlan items into the existing frontend `CodeFixSuggestion`
 * contract so PRISM's existing LineDiffViewer, FixAllPreviewModal (explicit approval),
 * separated originalCodeFiles/codeFiles workspace, and ZIP export operate seamlessly.
 */
export function toLegacyCodeFixSuggestions(
  planBatch: RepairPlanBatch,
  files: Array<{ path: string; content: string; language?: string }>,
): CodeFixSuggestion[] {
  const filesByPath = new Map<string, { content: string; language: string }>();
  for (const f of files) {
    const norm = normalizePosixPath(f.path);
    if (!norm) continue;
    filesByPath.set(norm, {
      content: f.content,
      language: f.language || detectLanguage(norm, f.content).language,
    });
  }

  const suggestions: CodeFixSuggestion[] = [];
  for (const plan of planBatch.plans) {
    if (plan.status === 'conflict') continue;
    const fObj = filesByPath.get(plan.targetFile);
    if (!fObj || plan.operations.length === 0) continue;

    const fixedFileContent = applyOperationsToContent(fObj.content, plan.operations);
    const val = validatePostApplication({
      plan,
      originalContent: fObj.content,
      modifiedContent: fixedFileContent,
      language: fObj.language,
    });

    const firstOp = plan.operations[0];
    const lastOp = plan.operations[plan.operations.length - 1];
    const startLine = Math.min(...plan.operations.map((o) => o.startLine));
    const endLine = Math.max(...plan.operations.map((o) => o.endLine));
    const origLines = fObj.content.split(/\r?\n/);
    const originalSnippet = origLines.slice(startLine - 1, endLine).join('\n');

    // Compute slice delta around repaired lines for readable line diff
    const lineDelta =
      plan.operations.reduce(
        (acc, o) => acc + (o.replacementText.split(/\r?\n/).length - o.originalText.split(/\r?\n/).length),
        0,
      );
    const fixedLines = fixedFileContent.split(/\r?\n/);
    const fixedEnd = Math.max(startLine, endLine + lineDelta);
    const fixedSnippet = fixedLines.slice(startLine - 1, fixedEnd).join('\n');

    const whatChanged = plan.operations.map((op) => {
      const beforePreview = op.originalText.trim().replace(/\s+/g, ' ').slice(0, 70);
      const afterPreview = op.replacementText.trim().replace(/\s+/g, ' ').slice(0, 70);
      return op.replacementText.trim().length === 0
        ? `Lines ${op.startLine}–${op.endLine}: removed \`${beforePreview}\``
        : `Lines ${op.startLine}–${op.endLine}: replaced \`${beforePreview}\` with \`${afterPreview}\``;
    });
    const whyFixWorks = plan.postconditionChecks.length > 0
      ? plan.postconditionChecks.join(' ')
      : `Eliminates the detected issue pattern under ${plan.repairStrategyId} while keeping surrounding AST semantics intact.`;

    for (const findingId of plan.sourceFindingIds) {
      suggestions.push({
        findingId,
        filePath: plan.targetFile,
        startLine: firstOp ? startLine : 1,
        endLine: lastOp ? endLine : 1,
        explanation: `[${plan.repairStrategyId}] ${redactSecretsInText(plan.explanation).text}`,
        whyFixWorks: redactSecretsInText(whyFixWorks).text,
        whatChanged: whatChanged.map((c) => redactSecretsInText(c).text),
        originalSnippet: redactSecretsInText(originalSnippet).text,
        fixedSnippet: redactSecretsInText(fixedSnippet).text,
        fixedFileContent,
        model: plan.repairStrategyId,
        provider: 'prism-deterministic',
        attempt: 1,
        durationMs: 1,
        validation: {
          valid: val.postChecksPassed,
          language: fObj.language,
          checks: val.checks,
          warnings: val.warnings,
          errors: val.errors,
        },
      });
    }
  }

  return suggestions;
}
