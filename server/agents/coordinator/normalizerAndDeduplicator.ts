import type { ScannedFileEntry } from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import type { DependencyFinding, DependencyScanReport } from '../dependency/types.ts';
import type { PerformanceFinding, PerformanceScanReport } from '../performance/types.ts';
import type { QualityFinding, QualityScanReport } from '../quality/types.ts';
import type { SecurityFinding, SecurityScanReport } from '../security/types.ts';
import type {
  CoordinatorAgentId,
  CoordinatorSeverity,
  CoordinatorVerificationStatus,
  UnifiedCoordinatorFinding,
} from './types.ts';

export const COORDINATOR_ENGINE_VERSION = '2026.12-coord-v6';

const SEVERITY_RANK: Record<CoordinatorSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

function clampConfidence(v: number): number {
  if (!Number.isFinite(v)) return 0.7;
  return Math.min(0.99, Math.max(0.1, Math.round(v * 100) / 100));
}

function redactSafe(value: string): string {
  return redactSecretsInText(value || '').text;
}

function resolveLineStatus(
  fileEntry: ScannedFileEntry | undefined,
  startLine: number | null,
  endLine: number | null,
): {
  validPath: boolean;
  validLineRange: boolean;
  isChangedLine: boolean;
  note: string;
} {
  if (!fileEntry) {
    return {
      validPath: false,
      validLineRange: false,
      isChangedLine: false,
      note: 'Reported file path does not exist in scanned repository inventory.',
    };
  }

  const maxLines = Math.max(1, fileEntry.lineCount || (fileEntry.content ? fileEntry.content.split(/\r?\n/).length : 1));
  if (startLine !== null) {
    if (startLine < 1 || startLine > maxLines) {
      return {
        validPath: true,
        validLineRange: false,
        isChangedLine: false,
        note: `Line ${startLine} falls outside actual file length (${maxLines} line(s)).`,
      };
    }
    const clampedEnd = endLine !== null ? endLine : startLine;
    if (clampedEnd < startLine || clampedEnd > maxLines) {
      return {
        validPath: true,
        validLineRange: false,
        isChangedLine: false,
        note: `Line range ${startLine}-${clampedEnd} exceeds file length (${maxLines} line(s)).`,
      };
    }
  }

  let isChangedLine = Boolean(fileEntry.changed);
  if (
    startLine !== null &&
    fileEntry.changedLines &&
    fileEntry.changedLines.length > 0
  ) {
    const effEnd = endLine ?? startLine;
    isChangedLine = fileEntry.changedLines.some((ln) => ln >= startLine && ln <= effEnd);
  }

  return {
    validPath: true,
    validLineRange: true,
    isChangedLine,
    note: 'Verified against scanned repository file inventory and source line bounds.',
  };
}

function normalizeSecurityFinding(
  f: SecurityFinding,
  filesByPath: ReadonlyMap<string, ScannedFileEntry>,
): UnifiedCoordinatorFinding {
  const check = resolveLineStatus(filesByPath.get(f.filePath), f.startLine, f.endLine);

  let status: CoordinatorVerificationStatus = 'needs_human_verification';
  let note = check.note;

  if (!check.validPath || !check.validLineRange) {
    status = 'rejected';
  } else if (f.sourceSinkTrace?.status === 'confirmed_flow' || f.detectionMethod === 'context_secret_scan') {
    status = f.confidence >= 0.9 ? 'confirmed' : 'likely';
    note =
      f.sourceSinkTrace?.status === 'confirmed_flow'
        ? 'Verified deterministic source-to-sink taint flow in scanned AST.'
        : 'Verified secret pattern grounded in scanned source.';
  } else if (f.detectionMethod === 'ast_pattern' && f.confidence >= 0.85) {
    status = 'likely';
  }

  return {
    findingId: f.findingId,
    ruleId: f.ruleId,
    ruleVersion: f.ruleVersion,
    primaryAgent: 'security',
    contributingAgents: ['security'],
    corroborationCount: 1,
    mergedFindingIds: [f.findingId],
    scope: 'file',
    title: f.title,
    category: f.category,
    severity: f.severity,
    confidence: clampConfidence(f.confidence),
    verificationStatus: status,
    verificationNote: note,
    filePath: f.filePath,
    startLine: f.startLine,
    endLine: f.endLine,
    ...(typeof f.startColumn === 'number' ? { startColumn: f.startColumn } : {}),
    ...(typeof f.endColumn === 'number' ? { endColumn: f.endColumn } : {}),
    isChangedLine: check.isChangedLine,
    evidence: redactSafe(f.evidence),
    explanation: redactSafe(f.explanation),
    remediationGuidance: f.remediationGuidance,
    repairEligible: f.repairEligible,
    repairRisk: f.repairEligible ? 'medium' : 'manual_only',
    manualReviewRequired: !f.repairEligible,
    detectionMethod: f.detectionMethod,
    ...(f.sourceSinkTrace?.crossFile
      ? {
          relatedFiles: Array.from(
            new Set([f.sourceSinkTrace.source.filePath, f.sourceSinkTrace.sink.filePath]),
          ),
        }
      : {}),
  };
}

function normalizePerformanceFinding(
  f: PerformanceFinding,
  filesByPath: ReadonlyMap<string, ScannedFileEntry>,
): UnifiedCoordinatorFinding {
  const check = resolveLineStatus(filesByPath.get(f.filePath), f.startLine, f.endLine);
  let status: CoordinatorVerificationStatus = 'needs_human_verification';
  let note = check.note;

  if (!check.validPath || !check.validLineRange) {
    status = 'rejected';
  } else if (f.detectionMethod === 'ast_call_graph' || (f.confidence >= 0.88 && !f.manualReviewRequired)) {
    status = 'likely';
  } else if (f.estimatedComplexity?.certainty === 'confirmed_structural') {
    status = 'confirmed';
  }

  return {
    findingId: f.findingId,
    ruleId: f.ruleId,
    ruleVersion: f.ruleVersion,
    primaryAgent: 'performance',
    contributingAgents: ['performance'],
    corroborationCount: 1,
    mergedFindingIds: [f.findingId],
    scope: 'file',
    title: f.title,
    category: f.category,
    severity: f.severity,
    confidence: clampConfidence(f.confidence),
    verificationStatus: status,
    verificationNote: note,
    filePath: f.filePath,
    startLine: f.startLine,
    endLine: f.endLine,
    ...(typeof f.startColumn === 'number' ? { startColumn: f.startColumn } : {}),
    ...(typeof f.endColumn === 'number' ? { endColumn: f.endColumn } : {}),
    isChangedLine: check.isChangedLine,
    evidence: redactSafe(f.evidence),
    explanation: redactSafe(f.explanation),
    remediationGuidance: f.remediationGuidance,
    repairEligible: f.repairEligible,
    repairRisk: f.repairRisk,
    manualReviewRequired: f.manualReviewRequired,
    detectionMethod: f.detectionMethod,
  };
}

function normalizeQualityFinding(
  f: QualityFinding,
  filesByPath: ReadonlyMap<string, ScannedFileEntry>,
): UnifiedCoordinatorFinding {
  const check = resolveLineStatus(filesByPath.get(f.filePath), f.startLine, f.endLine);
  let status: CoordinatorVerificationStatus = 'needs_human_verification';
  const note = check.note;

  if (!check.validPath || !check.validLineRange) {
    status = 'rejected';
  } else if (
    (f.detectionMethod === 'graph_coupling' || f.detectionMethod === 'ast_duplication') &&
    f.confidence >= 0.9
  ) {
    status = 'confirmed';
  } else if (f.confidence >= 0.88 && !f.manualReviewRequired) {
    status = 'likely';
  }

  return {
    findingId: f.findingId,
    ruleId: f.ruleId,
    ruleVersion: f.ruleVersion,
    primaryAgent: 'quality',
    contributingAgents: ['quality'],
    corroborationCount: 1,
    mergedFindingIds: [f.findingId],
    scope: 'file',
    title: f.title,
    category: f.category,
    severity: f.severity,
    confidence: clampConfidence(f.confidence),
    verificationStatus: status,
    verificationNote: note,
    filePath: f.filePath,
    startLine: f.startLine,
    endLine: f.endLine,
    ...(typeof f.startColumn === 'number' ? { startColumn: f.startColumn } : {}),
    ...(typeof f.endColumn === 'number' ? { endColumn: f.endColumn } : {}),
    isChangedLine: check.isChangedLine,
    evidence: redactSafe(f.evidence),
    explanation: redactSafe(f.explanation),
    remediationGuidance: f.remediationGuidance,
    repairEligible: f.repairEligible,
    repairRisk: f.repairRisk,
    manualReviewRequired: f.manualReviewRequired,
    detectionMethod: f.detectionMethod,
    ...(f.relatedFiles ? { relatedFiles: f.relatedFiles } : {}),
  };
}

function normalizeDependencyFinding(
  f: DependencyFinding,
  filesByPath: ReadonlyMap<string, ScannedFileEntry>,
): UnifiedCoordinatorFinding {
  const targetPath = f.manifestPath || f.lockfilePath;
  const scope: UnifiedCoordinatorFinding['scope'] = targetPath ? 'manifest' : 'repository';

  let status: CoordinatorVerificationStatus = 'needs_human_verification';
  let note = 'Repository-level dependency/advisory metadata observation.';
  let isChangedLine = false;

  if (targetPath) {
    const check = resolveLineStatus(
      filesByPath.get(targetPath),
      f.startLine ?? null,
      f.endLine ?? null,
    );
    note = check.note;
    isChangedLine = check.isChangedLine;
    if (!check.validPath || !check.validLineRange) {
      status = 'rejected';
    } else if (f.category === 'vulnerability' && f.advisoryId && f.confidence >= 0.9) {
      status = 'confirmed';
      note = `Verified range match against advisory ${f.advisoryId}.`;
    } else if (f.confidence >= 0.9) {
      status = 'likely';
    }
  } else if (f.category === 'advisory_coverage') {
    status = 'needs_human_verification';
  }

  return {
    findingId: f.findingId,
    ruleId: f.ruleId,
    ruleVersion: f.ruleVersion,
    primaryAgent: 'dependency',
    contributingAgents: ['dependency'],
    corroborationCount: 1,
    mergedFindingIds: [f.findingId],
    scope,
    title: f.title,
    category: f.category,
    severity: f.severity,
    confidence: clampConfidence(f.confidence),
    verificationStatus: status,
    verificationNote: note,
    filePath: targetPath,
    startLine: f.startLine ?? null,
    endLine: f.endLine ?? null,
    isChangedLine,
    evidence: redactSafe(f.evidence),
    explanation: redactSafe(f.explanation),
    remediationGuidance: f.remediationGuidance,
    repairEligible: f.repairEligible,
    repairRisk: f.repairRisk,
    manualReviewRequired: f.manualReviewRequired,
    detectionMethod: f.detectionMethod,
    packageName: f.packageName,
    ...(f.resolvedVersion ? { installedVersion: f.resolvedVersion } : {}),
    ...(f.declaredVersion ? { declaredConstraint: f.declaredVersion } : {}),
    ...(f.affectedRange ? { affectedRange: f.affectedRange } : {}),
    ...(f.advisoryId ? { advisoryId: f.advisoryId } : {}),
    ...(f.advisorySource ? { advisorySource: f.advisorySource } : {}),
    ...(f.advisoryUrl ? { advisoryUrl: f.advisoryUrl } : {}),
    ...(f.cveIds && f.cveIds.length > 0 ? { cveIds: f.cveIds } : {}),
    ...(f.cweIds && f.cweIds.length > 0 ? { cweIds: f.cweIds } : {}),
    ...(typeof f.cvssScore === 'number' ? { cvssScore: f.cvssScore } : {}),
    ...(f.cvssVersion ? { cvssVersion: f.cvssVersion } : {}),
    ...(f.cvssVector ? { cvssVector: f.cvssVector } : {}),
    ...(f.fixedVersion ? { fixedVersion: f.fixedVersion } : {}),
    ...(f.dependencyPath.length > 0 ? { dependencyPath: f.dependencyPath } : {}),
    ...(f.lockfilePath ? { lockfilePath: f.lockfilePath } : {}),
  };
}

// Explicit semantic concept buckets so distinct bugs on adjacent lines are NEVER blindly merged,
// whereas genuine overlapping problems across agents corroborate cleanly.
function getSemanticConcept(f: UnifiedCoordinatorFinding): string {
  const text = `${f.ruleId} ${f.category} ${f.title}`.toLowerCase();
  if (/secret|credential|token|apikey/.test(text)) return 'hardcoded_secret';
  if (/sqli|sql_injection/.test(text)) return 'sql_injection';
  if (/xss|innerhtml/.test(text)) return 'xss';
  if (/command_injection|exec|shell/.test(text)) return 'command_injection';
  if (/path_traversal|traversal/.test(text)) return 'path_traversal';
  if (/complexity|nesting|cyclomatic|cmplx/.test(text)) return 'complexity';
  if (/duplicate|dup-001|copy/.test(text)) return 'duplication';
  if (/catch|swallow|err-001/.test(text)) return 'error_handling';
  if (/cycle|circular/.test(text)) return 'circular_dependency';
  if (f.advisoryId) return `adv:${f.packageName}:${f.advisoryId}`;
  return `${f.primaryAgent}:${f.ruleId}`;
}

function tokenJaccard(a: string, b: string): number {
  const tokA = new Set(a.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
  const tokB = new Set(b.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let inter = 0;
  for (const w of tokA) if (tokB.has(w)) inter += 1;
  return inter / Math.min(tokA.size, tokB.size);
}

function shouldMergeUnified(a: UnifiedCoordinatorFinding, b: UnifiedCoordinatorFinding): boolean {
  if (a.scope !== b.scope) return false;
  if (a.filePath !== b.filePath) {
    // Dependency same-advisory + same package/version across workspace lockfile vs manifest
    if (
      a.primaryAgent === 'dependency' &&
      b.primaryAgent === 'dependency' &&
      a.advisoryId &&
      a.advisoryId === b.advisoryId &&
      a.packageName === b.packageName
    ) {
      return true;
    }
    return false;
  }

  if (a.packageName && b.packageName && a.packageName !== b.packageName) {
    return false;
  }
  if (a.advisoryId && b.advisoryId && a.advisoryId !== b.advisoryId) {
    return false;
  }

  // Exact same file & rule on close lines
  const sA = a.startLine ?? 0;
  const eA = a.endLine ?? sA;
  const sB = b.startLine ?? 0;
  const eB = b.endLine ?? sB;
  const gap = Math.max(0, Math.max(sA, sB) - Math.min(eA, eB));

  if (a.ruleId === b.ruleId && gap <= 2) {
    return true;
  }

  const conceptA = getSemanticConcept(a);
  const conceptB = getSemanticConcept(b);
  if (conceptA === conceptB && gap <= 3) {
    return true;
  }

  if (a.primaryAgent !== b.primaryAgent && gap <= 1 && tokenJaccard(a.title, b.title) >= 0.6) {
    return true;
  }

  return false;
}

function mergeUnifiedPair(
  primary: UnifiedCoordinatorFinding,
  secondary: UnifiedCoordinatorFinding,
): UnifiedCoordinatorFinding {
  const higherSev =
    SEVERITY_RANK[primary.severity] <= SEVERITY_RANK[secondary.severity]
      ? primary.severity
      : secondary.severity;

  const contributingAgents = Array.from(
    new Set([...primary.contributingAgents, ...secondary.contributingAgents]),
  ) as CoordinatorAgentId[];

  const mergedFindingIds = Array.from(
    new Set([...primary.mergedFindingIds, ...secondary.mergedFindingIds]),
  );

  // Boost confidence modestly ONLY when multiple independent specialist agents corroborate
  const independentCorroboration = contributingAgents.length > primary.contributingAgents.length;
  const nextConfidence = clampConfidence(
    Math.max(primary.confidence, secondary.confidence) + (independentCorroboration ? 0.05 : 0.01),
  );

  const nextStatus: CoordinatorVerificationStatus =
    independentCorroboration ||
    primary.verificationStatus === 'confirmed' ||
    secondary.verificationStatus === 'confirmed'
      ? 'confirmed'
      : primary.verificationStatus === 'likely' || secondary.verificationStatus === 'likely'
        ? 'likely'
        : 'needs_human_verification';

  const startLine =
    primary.startLine !== null && secondary.startLine !== null
      ? Math.min(primary.startLine, secondary.startLine)
      : primary.startLine ?? secondary.startLine;
  const endLine =
    primary.endLine !== null && secondary.endLine !== null
      ? Math.max(primary.endLine, secondary.endLine)
      : primary.endLine ?? secondary.endLine;

  return {
    ...primary,
    contributingAgents,
    corroborationCount: contributingAgents.length,
    mergedFindingIds,
    severity: higherSev,
    confidence: nextConfidence,
    verificationStatus: nextStatus,
    verificationNote: independentCorroboration
      ? `Corroborated across ${contributingAgents.length} independent deterministic agents (${contributingAgents.join(' + ')}).`
      : primary.verificationNote,
    startLine,
    endLine,
    isChangedLine: primary.isChangedLine || secondary.isChangedLine,
    explanation:
      secondary.explanation.length > primary.explanation.length && independentCorroboration
        ? `${primary.explanation} | Cross-agent corroboration (${secondary.primaryAgent}): ${secondary.explanation}`
        : primary.explanation,
    remediationGuidance:
      secondary.remediationGuidance.length > primary.remediationGuidance.length
        ? secondary.remediationGuidance
        : primary.remediationGuidance,
  };
}

export function normalizeAndConsolidateFindings(params: {
  filesByPath: ReadonlyMap<string, ScannedFileEntry>;
  security?: SecurityScanReport | null;
  performance?: PerformanceScanReport | null;
  quality?: QualityScanReport | null;
  dependency?: DependencyScanReport | null;
}): {
  rawCount: number;
  consolidated: UnifiedCoordinatorFinding[];
  rejected: UnifiedCoordinatorFinding[];
  deduplicatedCount: number;
} {
  const normalized: UnifiedCoordinatorFinding[] = [];

  for (const f of params.security?.findings ?? []) {
    normalized.push(normalizeSecurityFinding(f, params.filesByPath));
  }
  for (const f of params.performance?.findings ?? []) {
    normalized.push(normalizePerformanceFinding(f, params.filesByPath));
  }
  for (const f of params.quality?.findings ?? []) {
    normalized.push(normalizeQualityFinding(f, params.filesByPath));
  }
  for (const f of params.dependency?.findings ?? []) {
    normalized.push(normalizeDependencyFinding(f, params.filesByPath));
  }

  const rejected = normalized.filter((f) => f.verificationStatus === 'rejected');
  const valid = normalized.filter((f) => f.verificationStatus !== 'rejected');

  // Anchor higher severity first so reconciled severity/primary attribution stays deterministic
  valid.sort((a, b) => {
    const sCmp = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sCmp !== 0) return sCmp;
    const cCmp = b.confidence - a.confidence;
    if (cCmp !== 0) return cCmp;
    return (a.filePath ?? '').localeCompare(b.filePath ?? '') || (a.startLine ?? 0) - (b.startLine ?? 0);
  });

  const merged: UnifiedCoordinatorFinding[] = [];
  for (const cand of valid) {
    const idx = merged.findIndex((existing) => shouldMergeUnified(existing, cand));
    if (idx >= 0) {
      merged[idx] = mergeUnifiedPair(merged[idx], cand);
    } else {
      merged.push(cand);
    }
  }

  merged.sort((a, b) => {
    const sCmp = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sCmp !== 0) return sCmp;
    const chCmp = Number(b.isChangedLine) - Number(a.isChangedLine);
    if (chCmp !== 0) return chCmp;
    return (
      (a.filePath ?? '').localeCompare(b.filePath ?? '') ||
      (a.startLine ?? 0) - (b.startLine ?? 0) ||
      a.findingId.localeCompare(b.findingId)
    );
  });

  return {
    rawCount: normalized.length,
    consolidated: merged,
    rejected,
    deduplicatedCount: valid.length - merged.length,
  };
}
