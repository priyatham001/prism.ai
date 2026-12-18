import type {
  CoordinatedDeterministicReport,
  CoordinatorAgentId,
  UnifiedCoordinatorFinding,
} from '../coordinator/types.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import type {
  FindingComparisonItem,
  OriginalFindingResolution,
  RepairPlanBatch,
  VerificationFinding,
} from './types.ts';

function normalizeEvidenceKey(f: UnifiedCoordinatorFinding): string {
  const pathPart = f.filePath || f.packageName || 'workspace';
  const symbolHint =
    f.packageName ||
    f.title
      .replace(/`[^`]+`/g, '')
      .replace(/line \d+/gi, '')
      .trim()
      .slice(0, 60);
  const redactedSnippet = redactSecretsInText(f.evidence || '')
    .text.replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${f.ruleId}::${pathPart}::${f.category}::${symbolHint.toLowerCase()}::${redactedSnippet.toLowerCase()}`;
}

export function buildPositionIndependentFingerprint(f: UnifiedCoordinatorFinding): string {
  return normalizeEvidenceKey(f);
}

function areExactEvidenceMatch(a: UnifiedCoordinatorFinding, b: UnifiedCoordinatorFinding): boolean {
  if (a.filePath !== b.filePath) return false;
  if (a.ruleId !== b.ruleId) return false;
  if (a.packageName && b.packageName && a.packageName !== b.packageName) return false;
  if (a.advisoryId && b.advisoryId && a.advisoryId !== b.advisoryId) return false;
  const evA = redactSecretsInText(a.evidence || '').text.trim();
  const evB = redactSecretsInText(b.evidence || '').text.trim();
  return Boolean(evA && evB && evA === evB);
}

function areSameLogicalFinding(a: UnifiedCoordinatorFinding, b: UnifiedCoordinatorFinding): boolean {
  if (a.filePath !== b.filePath) return false;
  if (a.ruleId !== b.ruleId) {
    // Allow matching same vulnerability family when rule sub-ID shifts cleanly (e.g., SEC-SQLI-001 vs SEC-SQLI-002)
    if (a.category !== b.category || a.primaryAgent !== b.primaryAgent) return false;
  }
  if (a.packageName && b.packageName && a.packageName !== b.packageName) return false;
  if (a.advisoryId && b.advisoryId && a.advisoryId !== b.advisoryId) return false;

  // Match identical normalized evidence OR matching title/package identity when distinct snippets do not conflict
  const evA = redactSecretsInText(a.evidence || '').text.trim();
  const evB = redactSecretsInText(b.evidence || '').text.trim();
  if (evA && evB) {
    if (evA === evB) return true;
    // Different concrete evidence on the same rule must stay distinct unless same line neighborhood after small shift
    if (
      a.ruleId === b.ruleId &&
      a.startLine !== null &&
      b.startLine !== null &&
      Math.abs(a.startLine - b.startLine) > 1
    ) {
      return false;
    }
  }

  if (a.packageName && a.packageName === b.packageName) return true;

  // If line numbers shifted slightly after earlier repairs, match same rule + category + shared title keywords
  const normA = a.title.toLowerCase().replace(/\d+/g, '');
  const normB = b.title.toLowerCase().replace(/\d+/g, '');
  return normA === normB;
}

export function compareBaselineAndRepairedFindings(params: {
  baselineReport: CoordinatedDeterministicReport;
  repairedReport: CoordinatedDeterministicReport;
  planBatch: RepairPlanBatch;
  approvedRepairIds: string[];
  modifiedPaths: ReadonlySet<string>;
  parseFailedInRepairedPaths: ReadonlySet<string>;
}): {
  comparisons: FindingComparisonItem[];
  repairedClassified: VerificationFinding[];
  newRegressions: VerificationFinding[];
  perAgentSummaries: Record<
    CoordinatorAgentId,
    {
      originalCount: number;
      repairedCount: number;
      resolvedCount: number;
      remainingCount: number;
      newRegressionCount: number;
    }
  >;
} {
  const approvedSet = new Set(params.approvedRepairIds);
  const repairIdsByFindingId = new Map<string, string[]>();
  const repairIdsByFile = new Map<string, string[]>();

  for (const plan of params.planBatch.plans) {
    if (!approvedSet.has(plan.repairId)) continue;
    for (const fid of plan.sourceFindingIds) {
      const l = repairIdsByFindingId.get(fid) ?? [];
      l.push(plan.repairId);
      repairIdsByFindingId.set(fid, l);
    }
    const lf = repairIdsByFile.get(plan.targetFile) ?? [];
    lf.push(plan.repairId);
    repairIdsByFile.set(plan.targetFile, lf);
  }

  const repairedMatchedIndices = new Set<number>();
  const exactMatchedOrigIndices = new Map<number, number>();
  // Pass 1: exact redacted evidence match prevents same-rule collisions within one file
  params.baselineReport.findings.forEach((orig, oIdx) => {
    const exactIdx = params.repairedReport.findings.findIndex(
      (rep, rIdx) => !repairedMatchedIndices.has(rIdx) && areExactEvidenceMatch(orig, rep),
    );
    if (exactIdx >= 0) {
      repairedMatchedIndices.add(exactIdx);
      exactMatchedOrigIndices.set(oIdx, exactIdx);
    }
  });

  const comparisons: FindingComparisonItem[] = [];

  params.baselineReport.findings.forEach((orig, oIdx) => {
    const fingerprint = buildPositionIndependentFingerprint(orig);
    const presetIdx = exactMatchedOrigIndices.get(oIdx);
    const matchIdx =
      presetIdx !== undefined
        ? presetIdx
        : params.repairedReport.findings.findIndex(
            (rep, idx) => !repairedMatchedIndices.has(idx) && areSameLogicalFinding(orig, rep),
          );

    if (matchIdx >= 0) {
      repairedMatchedIndices.add(matchIdx);
      const repMatch = params.repairedReport.findings[matchIdx];
      comparisons.push({
        originalFindingId: orig.findingId,
        ruleId: orig.ruleId,
        agent: orig.primaryAgent,
        filePath: orig.filePath,
        originalLine: orig.startLine,
        repairedLine: repMatch.startLine,
        fingerprint,
        resolution: 'still_present',
        reason: `Independent re-analysis on repaired workspace still detects ${repMatch.ruleId} at line ${repMatch.startLine ?? 'n/a'}.`,
        matchedRepairedFindingId: repMatch.findingId,
      });
      return;
    }

    if (orig.filePath && params.parseFailedInRepairedPaths.has(orig.filePath)) {
      comparisons.push({
        originalFindingId: orig.findingId,
        ruleId: orig.ruleId,
        agent: orig.primaryAgent,
        filePath: orig.filePath,
        originalLine: orig.startLine,
        repairedLine: null,
        fingerprint,
        resolution: 'inconclusive',
        reason: `Repaired file "${orig.filePath}" failed AST/syntax parsing; cannot confirm finding resolution.`,
      });
      return;
    }

    // Also check if another rule in same category/file still indicates partial mitigation
    const partialIdx = params.repairedReport.findings.findIndex(
      (rep, idx) =>
        !repairedMatchedIndices.has(idx) &&
        rep.filePath === orig.filePath &&
        rep.primaryAgent === orig.primaryAgent &&
        rep.category === orig.category,
    );
    if (partialIdx >= 0) {
      comparisons.push({
        originalFindingId: orig.findingId,
        ruleId: orig.ruleId,
        agent: orig.primaryAgent,
        filePath: orig.filePath,
        originalLine: orig.startLine,
        repairedLine: params.repairedReport.findings[partialIdx].startLine,
        fingerprint,
        resolution: 'partially_resolved',
        reason: `Original rule ${orig.ruleId} disappeared, but related ${orig.category} finding (${params.repairedReport.findings[partialIdx].ruleId}) remains in "${orig.filePath}".`,
        matchedRepairedFindingId: params.repairedReport.findings[partialIdx].findingId,
      });
      return;
    }

    const resolution: OriginalFindingResolution =
      orig.filePath && !params.modifiedPaths.has(orig.filePath)
        ? 'not_reproducible'
        : 'resolved';

    comparisons.push({
      originalFindingId: orig.findingId,
      ruleId: orig.ruleId,
      agent: orig.primaryAgent,
      filePath: orig.filePath,
      originalLine: orig.startLine,
      repairedLine: null,
      fingerprint,
      resolution,
      reason:
        resolution === 'resolved'
          ? `Fresh independent ${orig.primaryAgent} re-analysis confirmed ${orig.ruleId} is no longer detected in modified "${orig.filePath}".`
          : `Unmodified file "${orig.filePath}" no longer exhibits finding under baseline/repaired comparison.`,
    });
  });

  const repairedClassified: VerificationFinding[] = [];
  const newRegressions: VerificationFinding[] = [];

  params.repairedReport.findings.forEach((rep, idx) => {
    const matchedComp = comparisons.find((c) => c.matchedRepairedFindingId === rep.findingId);
    const isMatchedRemaining = repairedMatchedIndices.has(idx);
    const isInModifiedFile = Boolean(rep.filePath && params.modifiedPaths.has(rep.filePath));
    const relatedRepairIds = rep.filePath ? repairIdsByFile.get(rep.filePath) ?? [] : [];

    let classification: VerificationFinding['classification'];
    if (isMatchedRemaining) {
      classification = 'remaining_original';
    } else if (isInModifiedFile) {
      classification = 'new_regression';
    } else {
      classification = 'unrelated_new_finding';
    }

    const vf: VerificationFinding = {
      findingId: rep.findingId,
      agentName: rep.primaryAgent,
      ruleId: rep.ruleId,
      filePath: rep.filePath,
      startLine: rep.startLine,
      endLine: rep.endLine,
      severity: rep.severity,
      confidence: rep.confidence,
      evidence: redactSecretsInText(rep.evidence).text,
      findingStatus: rep.verificationStatus === 'unverified' ? 'inconclusive' : 'open',
      classification,
      relatedRepairIds,
      relatedOriginalFindingIds: matchedComp ? [matchedComp.originalFindingId] : [],
    };
    repairedClassified.push(vf);
    if (classification === 'new_regression') {
      newRegressions.push(vf);
    }
  });

  const agents: CoordinatorAgentId[] = ['security', 'performance', 'quality', 'dependency'];
  const perAgentSummaries = {
    security: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
    performance: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
    quality: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
    dependency: { originalCount: 0, repairedCount: 0, resolvedCount: 0, remainingCount: 0, newRegressionCount: 0 },
  };

  for (const a of agents) {
    perAgentSummaries[a].originalCount = params.baselineReport.findings.filter((f) => f.primaryAgent === a).length;
    perAgentSummaries[a].repairedCount = params.repairedReport.findings.filter((f) => f.primaryAgent === a).length;
    perAgentSummaries[a].resolvedCount = comparisons.filter((c) => c.agent === a && c.resolution === 'resolved').length;
    perAgentSummaries[a].remainingCount = comparisons.filter((c) => c.agent === a && c.resolution === 'still_present').length;
    perAgentSummaries[a].newRegressionCount = newRegressions.filter((r) => r.agentName === a).length;
  }

  return {
    comparisons,
    repairedClassified,
    newRegressions,
    perAgentSummaries,
  };
}
