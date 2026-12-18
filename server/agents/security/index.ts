import type { CodeFindingSeverity } from '../../../src/types/contracts.ts';
import {
  analyzeRepositoryDirectory,
  analyzeWorkspaceFiles,
  type RepositoryIntelligenceResult,
  type ScannedFileEntry,
} from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import { SECURITY_ENGINE_VERSION, SECURITY_RULES } from './rules.ts';
import { scanEntryForSecrets } from './secretScanner.ts';
import { runTaintAndAstSecurityAnalysis } from './taintAnalyzer.ts';
import type {
  SecurityAnalysisOptions,
  SecurityFinding,
  SecurityScanMetrics,
  SecurityScanReport,
  SourceSinkTrace,
} from './types.ts';

export * from './types.ts';
export { SECURITY_ENGINE_VERSION, SECURITY_RULES, SECURITY_RULES_BY_ID, getSecurityRule } from './rules.ts';
export { maskSecretForEvidence, scanEntryForSecrets } from './secretScanner.ts';

const SEVERITY_ORDER: Record<CodeFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function deduplicateAndPrioritizeFindings(rawFindings: SecurityFinding[]): SecurityFinding[] {
  // Prefer higher-confidence ast_taint_flow (SEC-SQLI-001) over pattern rule (SEC-SQLI-002) on identical file+line
  const sqliConfirmedLines = new Set(
    rawFindings
      .filter((f) => f.ruleId === 'SEC-SQLI-001')
      .map((f) => `${f.filePath}::${f.startLine}`),
  );

  const uniqueMap = new Map<string, SecurityFinding>();

  for (const finding of rawFindings) {
    if (
      finding.ruleId === 'SEC-SQLI-002' &&
      sqliConfirmedLines.has(`${finding.filePath}::${finding.startLine}`)
    ) {
      continue;
    }

    const dedupKey = `${finding.ruleId}::${finding.filePath}::${finding.startLine}`;
    const existing = uniqueMap.get(dedupKey);
    if (!existing) {
      uniqueMap.set(dedupKey, finding);
      continue;
    }

    // Retain stronger finding (higher severity -> higher confidence -> confirmed sourceSinkTrace)
    const sevDiff = SEVERITY_ORDER[finding.severity] - SEVERITY_ORDER[existing.severity];
    if (
      sevDiff < 0 ||
      (sevDiff === 0 && finding.confidence > existing.confidence) ||
      (sevDiff === 0 && !existing.sourceSinkTrace && Boolean(finding.sourceSinkTrace))
    ) {
      uniqueMap.set(dedupKey, finding);
    }
  }

  return Array.from(uniqueMap.values()).sort((a, b) => {
    const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (s !== 0) return s;
    const fCmp = a.filePath.localeCompare(b.filePath);
    if (fCmp !== 0) return fCmp;
    return a.startLine - b.startLine || a.ruleId.localeCompare(b.ruleId);
  });
}

function deduplicateUnresolvedFlows(flows: SourceSinkTrace[]): SourceSinkTrace[] {
  const seen = new Set<string>();
  const out: SourceSinkTrace[] = [];
  for (const flow of flows) {
    const k = `${flow.source.filePath}:${flow.source.line}->${flow.sink.filePath}:${flow.sink.line}:${flow.sink.symbol || ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(flow);
  }
  return out;
}

function redactFindingText(finding: SecurityFinding): SecurityFinding {
  return {
    ...finding,
    evidence: redactSecretsInText(finding.evidence).text,
    explanation: redactSecretsInText(finding.explanation).text,
  };
}

export function analyzeSecurityWithIntelligence(params: {
  intelligence: RepositoryIntelligenceResult;
  rawContentsByPath?: ReadonlyMap<string, string>;
  signal?: AbortSignal;
  includeDocumentationAndFixtures?: boolean;
}): SecurityScanReport {
  const startedAt = Date.now();
  const warnings: string[] = [...params.intelligence.repository.warnings];

  const filesByPath = new Map<string, ScannedFileEntry>();
  for (const entry of params.intelligence.files) {
    const suppliedContent =
      typeof entry.content === 'string'
        ? entry.content
        : params.rawContentsByPath?.get(entry.path);
    filesByPath.set(entry.path, {
      ...entry,
      ...(typeof suppliedContent === 'string' ? { content: suppliedContent } : {}),
    });
  }

  if (params.signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  const secretFindings: SecurityFinding[] = [];
  let filesScannedForSecrets = 0;

  for (const entry of filesByPath.values()) {
    if (params.signal?.aborted) {
      return buildCancelledReport(startedAt, warnings);
    }
    if (entry.skipped || typeof entry.content !== 'string') continue;
    filesScannedForSecrets += 1;
    secretFindings.push(
      ...scanEntryForSecrets(entry, {
        includeDocumentationAndFixtures: params.includeDocumentationAndFixtures,
      }),
    );
  }

  const taintResult = runTaintAndAstSecurityAnalysis({
    intelligence: params.intelligence,
    filesByPath,
    signal: params.signal,
  });

  if (taintResult.cancelled) {
    return buildCancelledReport(startedAt, warnings);
  }

  const combined = deduplicateAndPrioritizeFindings([
    ...secretFindings,
    ...taintResult.findings,
  ]).map(redactFindingText);

  const unresolvedFlows = deduplicateUnresolvedFlows(taintResult.unresolvedFlows);

  const bySeverity: Record<CodeFindingSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  const byCategory: Record<string, number> = {};
  let confirmedFlows = 0;
  let potentialFlows = 0;

  for (const f of combined) {
    bySeverity[f.severity] += 1;
    byCategory[f.category] = (byCategory[f.category] || 0) + 1;
    if (f.sourceSinkTrace?.status === 'confirmed_flow') confirmedFlows += 1;
    else if (f.sourceSinkTrace?.status === 'potential_flow') potentialFlows += 1;
  }

  const filesSkippedOrFailed =
    params.intelligence.metrics.failedFiles +
    params.intelligence.metrics.binaryFilesSkipped +
    params.intelligence.metrics.oversizedFilesSkipped +
    params.intelligence.metrics.unreadableFiles;

  if (params.intelligence.metrics.failedFiles > 0) {
    warnings.push(
      `${params.intelligence.metrics.failedFiles} file(s) had syntax errors; partial AST analysis was applied where recoverable.`,
    );
  }

  const metrics: SecurityScanMetrics = {
    totalFindings: combined.length,
    bySeverity,
    byCategory,
    confirmedFlows,
    potentialFlows,
    unresolvedFlows: unresolvedFlows.length,
    durationMs: Math.max(0, Date.now() - startedAt),
  };

  return {
    agentId: 'security',
    engineVersion: SECURITY_ENGINE_VERSION,
    externalLlmUsed: false,
    status: params.intelligence.metrics.failedFiles > 0 ? 'partial' : 'completed',
    findings: combined,
    unresolvedFlows,
    rulesEvaluated: SECURITY_RULES.length,
    filesAnalyzed: Math.max(filesScannedForSecrets, taintResult.filesAnalyzed),
    filesSkippedOrFailed,
    warnings,
    metrics,
  };
}

function buildCancelledReport(startedAt: number, warnings: string[]): SecurityScanReport {
  return {
    agentId: 'security',
    engineVersion: SECURITY_ENGINE_VERSION,
    externalLlmUsed: false,
    status: 'cancelled',
    findings: [],
    unresolvedFlows: [],
    rulesEvaluated: SECURITY_RULES.length,
    filesAnalyzed: 0,
    filesSkippedOrFailed: 0,
    warnings: [...warnings, 'Security analysis cancelled before completion.'],
    metrics: {
      totalFindings: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
      byCategory: {},
      confirmedFlows: 0,
      potentialFlows: 0,
      unresolvedFlows: 0,
      durationMs: Math.max(0, Date.now() - startedAt),
    },
  };
}

export async function analyzeSecurity(
  options: SecurityAnalysisOptions,
): Promise<{ intelligence: RepositoryIntelligenceResult; security: SecurityScanReport }> {
  if (options.intelligence) {
    const rawMap = new Map<string, string>();
    if (options.files) {
      for (const f of options.files) {
        if (typeof f.path === 'string' && typeof f.content === 'string') {
          rawMap.set(f.path.trim().replace(/\\/g, '/').replace(/^\/+/, ''), f.content);
        }
      }
    }
    const security = analyzeSecurityWithIntelligence({
      intelligence: options.intelligence,
      rawContentsByPath: rawMap,
      signal: options.signal,
      includeDocumentationAndFixtures: options.includeDocumentationAndFixtures,
    });
    return { intelligence: options.intelligence, security };
  }

  if (options.rootDir) {
    const intelligence = await analyzeRepositoryDirectory(options.rootDir, {
      rootLabel: options.rootLabel,
      includeContentInInventory: true,
    });
    const security = analyzeSecurityWithIntelligence({
      intelligence,
      signal: options.signal,
      includeDocumentationAndFixtures: options.includeDocumentationAndFixtures,
    });
    return { intelligence, security };
  }

  const intelligence = analyzeWorkspaceFiles(options.files || [], {
    rootLabel: options.rootLabel || 'workspace',
    includeContentInInventory: true,
  });
  const security = analyzeSecurityWithIntelligence({
    intelligence,
    signal: options.signal,
    includeDocumentationAndFixtures: options.includeDocumentationAndFixtures,
  });
  return { intelligence, security };
}
