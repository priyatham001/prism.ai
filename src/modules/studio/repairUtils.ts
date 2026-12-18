import type {
  CodeFinding,
  CodeFindingSeverity,
  CodeFixItemState,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewReport,
  DependencyAdvisory,
  IndependentVerificationReportUi,
  RepairEligibility,
  RepairVerificationOutcome,
} from '../../types/contracts';

export function normalizeWorkspacePath(filePath: string): string {
  return filePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '');
}

export function findWorkspaceFile(
  files: CodeProjectFile[],
  targetPath: string,
): CodeProjectFile | undefined {
  const exact = files.find((f) => f.path === targetPath);
  if (exact) return exact;
  const normalizedTarget = normalizeWorkspacePath(targetPath);
  return files.find((f) => normalizeWorkspacePath(f.path) === normalizedTarget);
}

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
  advisories?: DependencyAdvisory[],
): { eligibility: RepairEligibility; reason: string } {
  if (finding.verificationStatus === 'false_positive') {
    return {
      eligibility: 'manual_review',
      reason: 'Dismissed or marked false positive; excluded from automatic code modification.',
    };
  }
  if (finding.repairEligibility === 'manual_review') {
    return {
      eligibility: 'manual_review',
      reason:
        finding.repairEligibilityReason ||
        'Flagged by deterministic analyzer as requiring manual review or refactoring.',
    };
  }

  const targetFile = findWorkspaceFile(files, finding.filePath);
  if (!targetFile) {
    return {
      eligibility: 'manual_review',
      reason: `Target file "${finding.filePath}" is not present in the active workspace.`,
    };
  }

  const normPath = normalizeWorkspacePath(targetFile.path).toLowerCase();
  const isDependencyFinding =
    finding.agent === 'dependencies' ||
    finding.ruleId.startsWith('GHSA-') ||
    finding.ruleId.startsWith('CVE-') ||
    finding.ruleId.startsWith('DEP-');

  if (isDependencyFinding) {
    const isManifest = normPath.endsWith('package.json') || normPath.endsWith('requirements.txt');
    const upgradeMatch = (finding.recommendation || '').match(
      /Upgrade\s+([a-zA-Z0-9_.@\/-]+)\s+to\s+version\s+([^\s(),;]+)/i,
    );
    const matchingAdvisory = advisories?.find(
      (adv) =>
        Boolean(adv.fixedVersion?.trim()) &&
        (adv.advisoryId === finding.ruleId ||
          (finding.title || '').toLowerCase().includes(adv.packageName.toLowerCase())),
    );
    const fixedPkg = upgradeMatch?.[1]?.trim() || matchingAdvisory?.packageName || '';
    const fixedVer = upgradeMatch?.[2]?.trim() || matchingAdvisory?.fixedVersion?.trim() || '';
    if (
      isManifest &&
      fixedPkg &&
      fixedVer &&
      fixedVer.toLowerCase() !== 'latest' &&
      targetFile.content.toLowerCase().includes(fixedPkg.toLowerCase())
    ) {
      return {
        eligibility: 'auto_fixable',
        reason: `Verified safe dependency upgrade (${fixedPkg} -> ${fixedVer}) on manifest.`,
      };
    }
    return {
      eligibility: 'manual_review',
      reason: 'No verified non-breaking fixed version on manifest; requires manual compatibility review.',
    };
  }

  if (finding.ruleId === 'QUAL-SIZE-006') {
    return {
      eligibility: 'manual_review',
      reason: 'Module-level architectural split affects imports and callers across multiple files.',
    };
  }

  if (!Number.isFinite(finding.startLine) || finding.startLine < 1) {
    return {
      eligibility: 'manual_review',
      reason: 'Finding lacks valid starting source line number for safe automated patching.',
    };
  }

  const lines = targetFile.content.split(/\r?\n/);
  if (finding.startLine > lines.length) {
    return {
      eligibility: 'manual_review',
      reason: `Line ${finding.startLine} exceeds current file length (${lines.length} lines).`,
    };
  }

  const targetLine = lines[finding.startLine - 1] || '';
  if (targetLine.length > 15_000) {
    return {
      eligibility: 'manual_review',
      reason: 'Target appears minified or excessively long on a single line; requires manual inspection.',
    };
  }

  return {
    eligibility: 'auto_fixable',
    reason:
      finding.ruleId === 'QUAL-DUP-005'
        ? 'Single-file duplicated block eligible for safe helper extraction and syntax verification.'
        : 'Bounded single-file finding with verifiable workspace source lines.',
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
  const fileMap = new Map<string, CodeProjectFile>();
  for (const f of currentFiles) {
    fileMap.set(f.path, f);
    fileMap.set(normalizeWorkspacePath(f.path), f);
  }
  const dirtySet = new Set(dirtyPaths.map((p) => normalizeWorkspacePath(p)));
  const byFile = new Map<string, CodeFixSuggestion[]>();

  for (const fix of fixes) {
    const file = fileMap.get(fix.filePath) || fileMap.get(normalizeWorkspacePath(fix.filePath));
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
        byFindingId[fix.findingId] = dirtySet.has(normalizeWorkspacePath(fix.filePath))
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
        byFindingId[fix.findingId] = dirtySet.has(normalizeWorkspacePath(fix.filePath))
          ? 'Target lines no longer match due to local editor modifications.'
          : 'Target lines shifted or were modified externally.';
        conflictingIds.add(fix.findingId);
        continue;
      }
    }

    const canonicalKey = normalizeWorkspacePath(file.path);
    const list = byFile.get(canonicalKey) || [];
    list.push(fix);
    byFile.set(canonicalKey, list);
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

  const conflictReasons: Record<string, string> = { ...byFindingId };
  const nonConflicting = params.fixes.filter((f) => {
    if (conflictingIds.has(f.findingId)) return false;
    const preCheck = validatePatchBeforeApply({
      fix: f,
      currentFiles: params.currentFiles,
      dirtyPaths: params.dirtyPaths,
      baseContentSha: params.fixLedger[f.findingId]?.baseContentSha,
    });
    if (!preCheck.valid) {
      if (!conflictReasons[f.findingId]) {
        conflictReasons[f.findingId] = preCheck.errors.join('; ') || 'Patch failed validation.';
      }
      return false;
    }
    return true;
  });

  const byFile = new Map<string, CodeFixSuggestion[]>();
  for (const f of nonConflicting) {
    const canonicalKey = normalizeWorkspacePath(f.filePath);
    const list = byFile.get(canonicalKey) || [];
    list.push(f);
    byFile.set(canonicalKey, list);
  }

  const appliedIds: string[] = [];
  const modifiedFilePaths: string[] = [];

  const nextFiles = params.currentFiles.map((file) => {
    const fileFixes = byFile.get(normalizeWorkspacePath(file.path));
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
    const lineEnding = file.content.includes('\r\n') ? '\r\n' : '\n';
    const nextContent = lines.join(lineEnding);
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

export interface PreApplyValidationResult {
  valid: boolean;
  errors: string[];
  stale: boolean;
}

/**
 * Mandatory pre-apply gate validating finding-to-patch identity, workspace path safety,
 * source range bounds, exact original-snippet matching, staleness digest, and syntax checks.
 */
export function validatePatchBeforeApply(params: {
  fix: CodeFixSuggestion;
  finding?: CodeFinding | null;
  currentFiles: CodeProjectFile[];
  dirtyPaths?: string[];
  baseContentSha?: string | null;
}): PreApplyValidationResult {
  const errors: string[] = [];
  let stale = false;
  const { fix, finding, currentFiles } = params;

  if (finding && finding.id && fix.findingId && finding.id !== fix.findingId) {
    errors.push(
      `Finding-to-patch identity mismatch: patch references "${fix.findingId}" instead of "${finding.id}".`,
    );
  }

  const normalizedFixPath = normalizeWorkspacePath(fix.filePath || '');
  if (!normalizedFixPath || normalizedFixPath.includes('..') || (fix.filePath || '').startsWith('/')) {
    errors.push(`Invalid or unsafe workspace file path "${fix.filePath || '(empty)'}".`);
  } else if (finding && finding.filePath) {
    const normalizedFindingPath = normalizeWorkspacePath(finding.filePath);
    if (normalizedFindingPath !== normalizedFixPath) {
      errors.push(
        `File path mismatch: finding targets "${normalizedFindingPath}" but patch modifies "${normalizedFixPath}".`,
      );
    }
  }

  const targetFile = normalizedFixPath ? findWorkspaceFile(currentFiles, fix.filePath) : undefined;
  if (!targetFile) {
    errors.push(`Target file "${fix.filePath}" does not exist in the active workspace.`);
  } else {
    const lines = targetFile.content.replace(/\r\n/g, '\n').split('\n');
    const startLine = Number(fix.startLine);
    const endLine = Number(fix.endLine);
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine ||
      endLine > lines.length
    ) {
      errors.push(
        `Patch source range ${fix.startLine}-${fix.endLine} is out of bounds for "${fix.filePath}" (1-${lines.length}).`,
      );
    } else if (typeof fix.originalSnippet === 'string' && fix.originalSnippet.length > 0) {
      const currentSlice = lines.slice(startLine - 1, endLine).join('\n');
      const expectedSlice = fix.originalSnippet.replace(/\r\n/g, '\n');
      if (currentSlice !== expectedSlice) {
        stale = true;
        errors.push(
          `Stale source detected at lines ${startLine}-${endLine} of "${fix.filePath}": original snippet no longer matches active workspace content.`,
        );
      }
    }

    if (params.baseContentSha) {
      const liveSha = computeContentDigest(targetFile.content);
      if (liveSha !== params.baseContentSha) {
        stale = true;
        if (!errors.some((e) => e.includes('Stale source'))) {
          errors.push(
            `Source file "${fix.filePath}" changed since this patch was generated. Regenerate the fix before applying.`,
          );
        }
      }
    }
  }

  if (typeof fix.fixedSnippet !== 'string') {
    errors.push('Replacement code snippet is missing.');
  }

  if (fix.validation && fix.validation.valid === false) {
    if (fix.validation.errors.length > 0) {
      for (const err of fix.validation.errors) {
        if (!errors.includes(err)) errors.push(err);
      }
    } else {
      errors.push('Generated patch failed syntax and structural validation.');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    stale,
  };
}

export interface RepairDashboardMetrics {
  totalFindings: number;
  resolvedCount: number;
  unresolvedCounts: Record<CodeFindingSeverity, number>;
  totalUnresolved: number;
  eligibleCount: number;
  manualReviewCount: number;
  generatedCount: number;
  validationFailedCount: number;
  approvedCount: number;
  appliedCount: number;
  verifiedFixedCount: number;
  appliedNotVerifiedCount: number;
  failedCount: number;
  conflictCount: number;
  rejectedCount: number;
  skippedCount: number;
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
  let validationFailedCount = 0;
  let approvedCount = 0;
  let appliedCount = 0;
  let verifiedFixedCount = 0;
  let appliedNotVerifiedCount = 0;
  let failedCount = 0;
  let conflictCount = 0;
  let rejectedCount = 0;
  let skippedCount = 0;

  for (const finding of findings) {
    const entry = fixLedger[finding.id];
    const classification = entry?.eligibility
      ? { eligibility: entry.eligibility }
      : classifyFindingForRepair(finding, files, report?.dependencyAdvisories);

    if (classification.eligibility === 'manual_review' || entry?.status === 'manual_review') {
      manualReviewCount += 1;
    } else {
      eligibleCount += 1;
    }

    const outcome = entry?.verificationOutcome || finding.repairStatus;
    const isValidationInvalid = Boolean(entry?.fix?.validation && entry.fix.validation.valid === false);

    if (entry?.fix) {
      generatedCount += 1;
      if (isValidationInvalid) {
        validationFailedCount += 1;
      } else if (entry.approved !== false && entry.status === 'ready') {
        approvedCount += 1;
      }
    } else if (entry?.status === 'error' && /syntax|brace|delimiter|validation|stale/i.test(entry.error || '')) {
      validationFailedCount += 1;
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
      } else if (outcome === 'failed' || entry?.status === 'error' || isValidationInvalid) {
        failedCount += 1;
      } else if (entry?.status === 'rejected') {
        rejectedCount += 1;
      } else if (classification.eligibility === 'manual_review') {
        skippedCount += 1;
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
    validationFailedCount,
    approvedCount,
    appliedCount,
    verifiedFixedCount,
    appliedNotVerifiedCount,
    failedCount,
    conflictCount,
    rejectedCount,
    skippedCount,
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


export interface MatchedCandidateFix {
  candidateId: string;
  fix: CodeFixSuggestion;
  matchMode: 'exact_id' | 'strict_line_overlap';
}

/**
 * Deterministically pairs Phase 7 planned fixes with coordinator/review findings in two strict passes:
 * Pass 1 binds exact `findingId` matches across all candidates first so adjacent lines cannot hijack
 * an exact match. Pass 2 falls back only to unclaimed patches on the same file with strict range overlap.
 */
export function matchPlannedFixesToCandidates(params: {
  candidates: CodeFinding[];
  fixSuggestions: CodeFixSuggestion[];
}): {
  matchedByCandidateId: Record<string, MatchedCandidateFix>;
  matchedCandidateIds: string[];
  unmatchedCandidateIds: string[];
  unmatchedSuggestionsCount: number;
} {
  const matchedByCandidateId: Record<string, MatchedCandidateFix> = {};
  const matchedCandidateIds: string[] = [];
  const usedFixIndices = new Set<number>();

  // Pass 1: Exact findingId binding first
  for (const candidate of params.candidates) {
    const exactIdx = params.fixSuggestions.findIndex(
      (fx, idx) => !usedFixIndices.has(idx) && fx.findingId === candidate.id,
    );
    if (exactIdx >= 0) {
      usedFixIndices.add(exactIdx);
      matchedByCandidateId[candidate.id] = {
        candidateId: candidate.id,
        fix: { ...params.fixSuggestions[exactIdx], findingId: candidate.id },
        matchMode: 'exact_id',
      };
      matchedCandidateIds.push(candidate.id);
    }
  }

  // Pass 2: Strict same-file line-range intersection (no +/-1 neighbor bleeding) for remaining candidates
  const unmatchedCandidateIds: string[] = [];
  for (const candidate of params.candidates) {
    if (matchedByCandidateId[candidate.id]) continue;
    const cPath = normalizeWorkspacePath(candidate.filePath);
    const cEnd = candidate.endLine || candidate.startLine;

    const overlapIdx = params.fixSuggestions.findIndex((fx, idx) => {
      if (usedFixIndices.has(idx)) return false;
      if (normalizeWorkspacePath(fx.filePath) !== cPath) return false;
      return rangesOverlap(fx.startLine, fx.endLine, candidate.startLine, cEnd);
    });

    if (overlapIdx >= 0) {
      usedFixIndices.add(overlapIdx);
      matchedByCandidateId[candidate.id] = {
        candidateId: candidate.id,
        fix: { ...params.fixSuggestions[overlapIdx], findingId: candidate.id },
        matchMode: 'strict_line_overlap',
      };
      matchedCandidateIds.push(candidate.id);
    } else {
      unmatchedCandidateIds.push(candidate.id);
    }
  }

  return {
    matchedByCandidateId,
    matchedCandidateIds,
    unmatchedCandidateIds,
    unmatchedSuggestionsCount: params.fixSuggestions.length - usedFixIndices.size,
  };
}

export function selectApprovedDeterministicPlans<
  TPlan extends { repairId: string; sourceFindingIds: string[]; status?: string },
>(params: {
  plans: TPlan[];
  appliedFindingIds: string[];
  findingToPlanIdMap?: Record<string, string>;
}): TPlan[] {
  const appliedSet = new Set(params.appliedFindingIds);
  const directPlanIds = new Set<string>();
  if (params.findingToPlanIdMap) {
    for (const fid of params.appliedFindingIds) {
      const pid = params.findingToPlanIdMap[fid];
      if (pid) directPlanIds.add(pid);
    }
  }

  return params.plans.filter(
    (plan) =>
      plan.status !== 'conflict' &&
      (directPlanIds.has(plan.repairId) ||
        plan.sourceFindingIds.some((id) => appliedSet.has(id))),
  );
}

export interface BatchRepairSummaryCounts {
  planned: number;
  approved: number;
  applied: number;
  rejected: number;
  failed: number;
  conflicts: number;
  verified: number;
  partiallyVerified: number;
  inconclusive: number;
  blocked: number;
}

export function reconcileBatchVerificationOutcome(params: {
  counts: {
    planned: number;
    approved: number;
    applied: number;
    rejected: number;
    conflicts: number;
    legacyVerified: number;
    legacyUnverified: number;
    legacyFailed: number;
  };
  modifiedFilesCount: number;
  independentReport: IndependentVerificationReportUi | null;
}): {
  tone: 'success' | 'warning' | 'error';
  title: string;
  detail: string;
  summaryCounts: BatchRepairSummaryCounts;
} {
  const rep = params.independentReport;
  const verdict = rep?.overallVerdict ?? null;

  const verified = rep ? rep.verifiedRepairs : params.counts.legacyVerified;
  const failed = rep ? rep.failedRepairs : params.counts.legacyFailed;
  const inconclusive = rep ? rep.inconclusiveRepairs : 0;
  const partiallyVerified = rep ? rep.partiallyVerifiedRepairs : 0;
  const blocked = rep ? rep.blockedRepairs : 0;
  const unverified = rep
    ? partiallyVerified + inconclusive + blocked
    : params.counts.legacyUnverified;

  const isStrictlyVerified = rep
    ? verdict === 'verified' && verified > 0 && failed === 0 && unverified === 0
    : verified > 0 && unverified === 0 && failed === 0;

  const tone: 'success' | 'warning' | 'error' = isStrictlyVerified
    ? 'success'
    : verdict === 'failed' || verdict === 'blocked' || failed > 0 || blocked > 0
      ? 'error'
      : 'warning';

  const summaryCounts: BatchRepairSummaryCounts = {
    planned: params.counts.planned,
    approved: params.counts.approved,
    applied: params.counts.applied,
    rejected: params.counts.rejected,
    failed,
    conflicts: params.counts.conflicts,
    verified,
    partiallyVerified,
    inconclusive,
    blocked,
  };

  const parts = [
    `${summaryCounts.planned} Planned`,
    `${summaryCounts.approved} Approved`,
    `${summaryCounts.applied} Applied`,
    `${summaryCounts.verified} Verified`,
  ];
  if (summaryCounts.rejected > 0) parts.push(`${summaryCounts.rejected} Rejected`);
  if (summaryCounts.conflicts > 0) parts.push(`${summaryCounts.conflicts} Conflict(s)`);
  if (summaryCounts.partiallyVerified > 0) parts.push(`${summaryCounts.partiallyVerified} Partial`);
  if (summaryCounts.inconclusive > 0) parts.push(`${summaryCounts.inconclusive} Inconclusive`);
  if (summaryCounts.failed > 0) parts.push(`${summaryCounts.failed} Failed`);
  if (summaryCounts.blocked > 0) parts.push(`${summaryCounts.blocked} Blocked`);

  return {
    tone,
    title: `Applied ${summaryCounts.applied}/${summaryCounts.approved} approved repair(s) across ${params.modifiedFilesCount} file(s)${verdict ? ` · Independent verdict: ${verdict.toUpperCase()}` : ''}`,
    detail: parts.join(' · '),
    summaryCounts,
  };
}
