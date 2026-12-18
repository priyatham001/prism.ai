import type {
  CodeFinding,
  CodeFindingSeverity,
  CodeFixItemState,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewReport,
  RepairEligibility,
  RepairVerificationOutcome,
} from '../../types/contracts';

export function computeContentDigest(content: string): string {
  // Fast deterministic 64-bit hex digest (two 32-bit FNV-1a lanes) for synchronous UI conflict detection
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const normalized = content.replace(/\r\n/g, '\n');
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${normalized.length}`;
}

export function classifyFindingForRepair(
  finding: CodeFinding,
  files: CodeProjectFile[],
): { eligibility: RepairEligibility; reason: string } {
  if (finding.verificationStatus === 'false_positive') {
    return {
      eligibility: 'manual_review',
      reason: 'Dismissed or marked false positive; excluded from automatic code modification.',
    };
  }

  const targetFile = files.find((f) => f.path === finding.filePath);
  if (!targetFile) {
    return {
      eligibility: 'manual_review',
      reason: `Target file "${finding.filePath}" is not present in the active workspace.`,
    };
  }

  if (
    finding.agent === 'dependencies' ||
    finding.ruleId.startsWith('GHSA-') ||
    finding.ruleId.startsWith('CVE-') ||
    finding.ruleId.startsWith('DEP-')
  ) {
    return {
      eligibility: 'manual_review',
      reason: 'Dependency vulnerability requires package version resolution and compatibility testing.',
    };
  }

  if (finding.ruleId === 'QUAL-SIZE-006') {
    return {
      eligibility: 'manual_review',
      reason: 'Module-level architectural split affects imports and callers across multiple files.',
    };
  }

  if (finding.ruleId === 'QUAL-DUP-005') {
    return {
      eligibility: 'manual_review',
      reason: 'Cross-block deduplication requires extracting shared utilities safely across call sites.',
    };
  }

  const hasSourceEvidence =
    Boolean((finding.snippet || '').trim()) || Boolean((finding.evidence || '').trim());
  if (!Number.isFinite(finding.startLine) || finding.startLine < 1 || !hasSourceEvidence) {
    return {
      eligibility: 'manual_review',
      reason: 'Finding lacks exact source line range or code evidence for safe automated patching.',
    };
  }

  const lineCount = targetFile.content.split(/\r?\n/).length;
  if (finding.startLine > lineCount) {
    return {
      eligibility: 'manual_review',
      reason: `Line ${finding.startLine} exceeds current file length (${lineCount} lines).`,
    };
  }

  return {
    eligibility: 'auto_fixable',
    reason: 'Bounded single-file finding with verifiable line evidence.',
  };
}

export function normalizeFindingLines(content: string): string[] {
  return content.replace(/\r\n/g, '\n').split('\n');
}

export function rangesOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  const s1 = Math.min(aStart, aEnd);
  const e1 = Math.max(aStart, aEnd);
  const s2 = Math.min(bStart, bEnd);
  const e2 = Math.max(bStart, bEnd);
  return s1 <= e2 && s2 <= e1;
}

export interface PatchConflictMap {
  byFindingId: Record<string, string>;
  conflictingIds: Set<string>;
}

export function detectPatchConflicts(
  fixes: CodeFixSuggestion[],
  currentFiles: CodeProjectFile[],
  dirtyPaths: string[],
  fixLedger: Record<string, CodeFixItemState>,
): PatchConflictMap {
  const byFindingId: Record<string, string> = {};
  const conflictingIds = new Set<string>();
  const fileMap = new Map(currentFiles.map((f) => [f.path, f]));
  const dirtySet = new Set(dirtyPaths);
  const byFile = new Map<string, CodeFixSuggestion[]>();

  for (const fix of fixes) {
    const file = fileMap.get(fix.filePath);
    if (!file) {
      byFindingId[fix.findingId] = 'Target file no longer exists in workspace.';
      conflictingIds.add(fix.findingId);
      continue;
    }

    const ledgerEntry = fixLedger[fix.findingId];
    const currentDigest = computeContentDigest(file.content);
    if (ledgerEntry?.baseContentSha && ledgerEntry.baseContentSha !== currentDigest) {
      const currentLines = normalizeFindingLines(file.content);
      const sliceAtRange = currentLines
        .slice(Math.max(0, fix.startLine - 1), Math.min(currentLines.length, fix.endLine))
        .join('\n')
        .trim();
      if (sliceAtRange !== fix.originalSnippet.replace(/\r\n/g, '\n').trim()) {
        byFindingId[fix.findingId] = dirtySet.has(fix.filePath)
          ? 'File has unsaved user edits that alter the target line range.'
          : 'File content changed since this patch was generated.';
        conflictingIds.add(fix.findingId);
        continue;
      }
    } else {
      const currentLines = normalizeFindingLines(file.content);
      const sliceAtRange = currentLines
        .slice(Math.max(0, fix.startLine - 1), Math.min(currentLines.length, fix.endLine))
        .join('\n')
        .trim();
      if (
        fix.originalSnippet.trim().length > 0 &&
        sliceAtRange !== fix.originalSnippet.replace(/\r\n/g, '\n').trim()
      ) {
        byFindingId[fix.findingId] = dirtySet.has(fix.filePath)
          ? 'Target lines no longer match due to local editor modifications.'
          : 'Target lines shifted or were modified externally.';
        conflictingIds.add(fix.findingId);
        continue;
      }
    }

    const list = byFile.get(fix.filePath) || [];
    list.push(fix);
    byFile.set(fix.filePath, list);
  }

  for (const [, fileFixes] of byFile.entries()) {
    if (fileFixes.length < 2) continue;
    const sortedAsc = [...fileFixes].sort((a, b) => a.startLine - b.startLine);
    let activeWindowEnd = -1;
    let activeOwnerTitle = '';

    for (const patch of sortedAsc) {
      if (patch.startLine <= activeWindowEnd) {
        byFindingId[patch.findingId] = `Overlaps line range with earlier patch (${activeOwnerTitle}).`;
        conflictingIds.add(patch.findingId);
      } else {
        activeWindowEnd = patch.endLine;
        activeOwnerTitle = `lines ${patch.startLine}-${patch.endLine}`;
      }
    }
  }

  return { byFindingId, conflictingIds };
}

export function applyNonConflictingPatches(params: {
  fixes: CodeFixSuggestion[];
  currentFiles: CodeProjectFile[];
  dirtyPaths: string[];
  fixLedger: Record<string, CodeFixItemState>;
}): {
  nextFiles: CodeProjectFile[];
  appliedIds: string[];
  conflictReasons: Record<string, string>;
  modifiedFilePaths: string[];
} {
  const { byFindingId, conflictingIds } = detectPatchConflicts(
    params.fixes,
    params.currentFiles,
    params.dirtyPaths,
    params.fixLedger,
  );

  const nonConflicting = params.fixes.filter(
    (f) => !conflictingIds.has(f.findingId) && f.validation?.valid !== false,
  );
  const conflictReasons: Record<string, string> = { ...byFindingId };
  for (const f of params.fixes) {
    if (f.validation?.valid === false && !conflictReasons[f.findingId]) {
      conflictReasons[f.findingId] =
        f.validation.errors.join('; ') || 'Patch failed syntax validation.';
    }
  }

  const byFile = new Map<string, CodeFixSuggestion[]>();
  for (const f of nonConflicting) {
    const list = byFile.get(f.filePath) || [];
    list.push(f);
    byFile.set(f.filePath, list);
  }

  const appliedIds: string[] = [];
  const modifiedFilePaths: string[] = [];

  const nextFiles = params.currentFiles.map((file) => {
    const fileFixes = byFile.get(file.path);
    if (!fileFixes || fileFixes.length === 0) return file;

    // Sort bottom-to-top so line numbers remain invariant for earlier lines
    const sortedDesc = [...fileFixes].sort((a, b) => b.startLine - a.startLine);
    const lines = normalizeFindingLines(file.content);
    let lastAppliedStart = Number.POSITIVE_INFINITY;
    let fileChanged = false;

    for (const patch of sortedDesc) {
      if (patch.endLine >= lastAppliedStart) {
        conflictReasons[patch.findingId] = 'Overlaps another patch in the same file.';
        continue;
      }
      const sIdx = Math.max(0, Math.min(lines.length, patch.startLine - 1));
      const eIdx = Math.max(sIdx + 1, Math.min(lines.length, patch.endLine));
      const replacementLines = patch.fixedSnippet.replace(/\r\n/g, '\n').split('\n');
      lines.splice(sIdx, eIdx - sIdx, ...replacementLines);
      lastAppliedStart = patch.startLine;
      appliedIds.push(patch.findingId);
      fileChanged = true;
    }

    if (!fileChanged) return file;
    const nextContent = lines.join('\n');
    modifiedFilePaths.push(file.path);
    return {
      ...file,
      content: nextContent,
      size: nextContent.length,
      changed: nextContent !== file.content || file.changed,
    };
  });

  return { nextFiles, appliedIds, conflictReasons, modifiedFilePaths };
}

export interface RepairDashboardMetrics {
  totalFindings: number;
  resolvedCount: number;
  unresolvedCounts: Record<CodeFindingSeverity, number>;
  totalUnresolved: number;
  eligibleCount: number;
  manualReviewCount: number;
  generatedCount: number;
  approvedCount: number;
  appliedCount: number;
  verifiedFixedCount: number;
  appliedNotVerifiedCount: number;
  failedCount: number;
  conflictCount: number;
  rejectedCount: number;
  modifiedFilesCount: number;
}

export function computeRepairDashboardMetrics(
  report: CodeReviewReport | null,
  fixLedger: Record<string, CodeFixItemState>,
  repairedFilePaths: Set<string>,
  files: CodeProjectFile[],
): RepairDashboardMetrics {
  const findings = report?.findings || [];
  const unresolvedCounts: Record<CodeFindingSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };

  let resolvedCount = 0;
  let eligibleCount = 0;
  let manualReviewCount = 0;
  let generatedCount = 0;
  let approvedCount = 0;
  let appliedCount = 0;
  let verifiedFixedCount = 0;
  let appliedNotVerifiedCount = 0;
  let failedCount = 0;
  let conflictCount = 0;
  let rejectedCount = 0;

  for (const finding of findings) {
    const entry = fixLedger[finding.id];
    const classification = entry?.eligibility
      ? { eligibility: entry.eligibility }
      : classifyFindingForRepair(finding, files);

    if (classification.eligibility === 'manual_review' || entry?.status === 'manual_review') {
      manualReviewCount += 1;
    } else {
      eligibleCount += 1;
    }

    const outcome = entry?.verificationOutcome || finding.repairStatus;

    if (entry?.fix) {
      generatedCount += 1;
      if (entry.approved !== false && entry.status === 'ready') {
        approvedCount += 1;
      }
    }

    if (outcome === 'verified_fixed' || entry?.status === 'verified_fixed') {
      verifiedFixedCount += 1;
      resolvedCount += 1;
      appliedCount += 1;
    } else {
      unresolvedCounts[finding.severity] += 1;
      if (outcome === 'applied_not_verified' || entry?.status === 'applied_not_verified' || entry?.status === 'applied') {
        appliedCount += 1;
        appliedNotVerifiedCount += 1;
      } else if (outcome === 'conflict' || entry?.status === 'conflict') {
        conflictCount += 1;
      } else if (outcome === 'failed' || entry?.status === 'error') {
        failedCount += 1;
      } else if (entry?.status === 'rejected') {
        rejectedCount += 1;
      }
    }
  }

  const totalUnresolved =
    unresolvedCounts.critical +
    unresolvedCounts.high +
    unresolvedCounts.medium +
    unresolvedCounts.low;

  return {
    totalFindings: findings.length,
    resolvedCount,
    unresolvedCounts,
    totalUnresolved,
    eligibleCount,
    manualReviewCount,
    generatedCount,
    approvedCount,
    appliedCount,
    verifiedFixedCount,
    appliedNotVerifiedCount,
    failedCount,
    conflictCount,
    rejectedCount,
    modifiedFilesCount: repairedFilePaths.size,
  };
}

export function getEffectiveRepairStatus(
  finding: CodeFinding,
  entry?: CodeFixItemState,
): RepairVerificationOutcome {
  if (entry?.verificationOutcome) return entry.verificationOutcome;
  if (entry?.status === 'verified_fixed') return 'verified_fixed';
  if (entry?.status === 'applied_not_verified' || entry?.status === 'applied') return 'applied_not_verified';
  if (entry?.status === 'conflict') return 'conflict';
  if (entry?.status === 'manual_review') return 'manual_review_required';
  if (entry?.status === 'error') return 'failed';
  if (finding.repairStatus) return finding.repairStatus;
  return 'unverified';
}

export function formatRepairOutcomeLabel(outcome: RepairVerificationOutcome): string {
  switch (outcome) {
    case 'verified_fixed':
      return 'VERIFIED FIXED';
    case 'applied_not_verified':
      return 'APPLIED – NOT VERIFIED';
    case 'failed':
      return 'FAILED';
    case 'manual_review_required':
      return 'MANUAL REVIEW REQUIRED';
    case 'conflict':
      return 'CONFLICT';
    default:
      return 'UNVERIFIED';
  }
}
