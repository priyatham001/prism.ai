import {
  analyzeRepositoryDirectory,
  analyzeWorkspaceFiles,
  type RepositoryIntelligenceResult,
  type ScannedFileEntry,
} from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import { runAstPerformanceAnalysis } from './astAnalyzer.ts';
import { PERFORMANCE_ENGINE_VERSION, PERFORMANCE_RULES } from './rules.ts';
import type {
  PerformanceAnalysisOptions,
  PerformanceFinding,
  PerformanceScanMetrics,
  PerformanceScanReport,
  PerformanceSeverity,
  UnresolvedLoopCall,
} from './types.ts';

export * from './types.ts';
export {
  PERFORMANCE_ENGINE_VERSION,
  PERFORMANCE_RULES,
  PERFORMANCE_RULES_BY_ID,
  getPerformanceRule,
} from './rules.ts';
export {
  analyzeFunctionAstComplexity,
  extractAllFunctionScopes,
  profileFileComplexities,
} from './complexityAnalyzer.ts';

const SEVERITY_ORDER: Record<PerformanceSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

function deduplicateAndSortFindings(raw: PerformanceFinding[]): PerformanceFinding[] {
  const uniqueMap = new Map<string, PerformanceFinding>();

  for (const f of raw) {
    const key = `${f.ruleId}::${f.filePath}::${f.startLine}`;
    const existing = uniqueMap.get(key);
    if (!existing) {
      uniqueMap.set(key, f);
      continue;
    }
    const sevDiff = SEVERITY_ORDER[f.severity] - SEVERITY_ORDER[existing.severity];
    if (sevDiff < 0 || (sevDiff === 0 && f.confidence > existing.confidence)) {
      uniqueMap.set(key, f);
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

function deduplicateUnresolved(raw: UnresolvedLoopCall[]): UnresolvedLoopCall[] {
  const seen = new Set<string>();
  const out: UnresolvedLoopCall[] = [];
  for (const u of raw) {
    const k = `${u.filePath}:${u.line}:${u.callee}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(u);
  }
  return out.sort((a, b) =>
    a.filePath !== b.filePath ? a.filePath.localeCompare(b.filePath) : a.line - b.line,
  );
}

function redactFinding(f: PerformanceFinding): PerformanceFinding {
  return {
    ...f,
    evidence: redactSecretsInText(f.evidence).text,
    explanation: redactSecretsInText(f.explanation).text,
  };
}

function buildCancelledReport(startedAt: number, warnings: string[]): PerformanceScanReport {
  return {
    agentId: 'performance',
    engineVersion: PERFORMANCE_ENGINE_VERSION,
    externalLlmUsed: false,
    status: 'cancelled',
    findings: [],
    functionComplexities: [],
    unresolvedLoopCalls: [],
    rulesEvaluated: PERFORMANCE_RULES.length,
    filesAnalyzed: 0,
    filesSkippedOrFailed: 0,
    warnings: [...warnings, 'Performance analysis cancelled before completion.'],
    metrics: {
      totalFindings: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0, informational: 0 },
      byCategory: {},
      functionsProfiled: 0,
      crossFileFindings: 0,
      unresolvedLoopCalls: 0,
      durationMs: Math.max(0, Date.now() - startedAt),
    },
  };
}

export function analyzePerformanceWithIntelligence(params: {
  intelligence: RepositoryIntelligenceResult;
  rawContentsByPath?: ReadonlyMap<string, string>;
  signal?: AbortSignal;
}): PerformanceScanReport {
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

  const astResult = runAstPerformanceAnalysis({
    intelligence: params.intelligence,
    filesByPath,
    signal: params.signal,
  });

  if (astResult.cancelled) {
    return buildCancelledReport(startedAt, warnings);
  }

  const findings = deduplicateAndSortFindings(astResult.findings).map(redactFinding);
  const unresolvedLoopCalls = deduplicateUnresolved(astResult.unresolvedLoopCalls);

  const bySeverity: Record<PerformanceSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
  };
  const byCategory: Record<string, number> = {};
  let crossFileFindings = 0;

  for (const f of findings) {
    bySeverity[f.severity] += 1;
    byCategory[f.category] = (byCategory[f.category] || 0) + 1;
    if (f.crossFileCallChain && f.crossFileCallChain.length > 0) {
      crossFileFindings += 1;
    }
  }

  const filesSkippedOrFailed =
    params.intelligence.metrics.failedFiles +
    params.intelligence.metrics.binaryFilesSkipped +
    params.intelligence.metrics.oversizedFilesSkipped +
    params.intelligence.metrics.unreadableFiles;

  if (params.intelligence.metrics.failedFiles > 0) {
    warnings.push(
      `${params.intelligence.metrics.failedFiles} file(s) had syntax errors; partial performance AST profiling applied.`,
    );
  }

  const metrics: PerformanceScanMetrics = {
    totalFindings: findings.length,
    bySeverity,
    byCategory,
    functionsProfiled: astResult.functionComplexities.length,
    crossFileFindings,
    unresolvedLoopCalls: unresolvedLoopCalls.length,
    durationMs: Math.max(0, Date.now() - startedAt),
  };

  return {
    agentId: 'performance',
    engineVersion: PERFORMANCE_ENGINE_VERSION,
    externalLlmUsed: false,
    status: params.intelligence.metrics.failedFiles > 0 ? 'partial' : 'completed',
    findings,
    functionComplexities: astResult.functionComplexities,
    unresolvedLoopCalls,
    rulesEvaluated: PERFORMANCE_RULES.length,
    filesAnalyzed: astResult.filesAnalyzed,
    filesSkippedOrFailed,
    warnings,
    metrics,
  };
}

export async function analyzePerformance(
  options: PerformanceAnalysisOptions,
): Promise<{ intelligence: RepositoryIntelligenceResult; performance: PerformanceScanReport }> {
  if (options.intelligence) {
    const rawMap = new Map<string, string>();
    if (options.files) {
      for (const f of options.files) {
        if (typeof f.path === 'string' && typeof f.content === 'string') {
          rawMap.set(f.path.trim().replace(/\\/g, '/').replace(/^\/+/, ''), f.content);
        }
      }
    }
    const performance = analyzePerformanceWithIntelligence({
      intelligence: options.intelligence,
      rawContentsByPath: rawMap,
      signal: options.signal,
    });
    return { intelligence: options.intelligence, performance };
  }

  if (options.rootDir) {
    const intelligence = await analyzeRepositoryDirectory(options.rootDir, {
      rootLabel: options.rootLabel,
      includeContentInInventory: true,
    });
    const performance = analyzePerformanceWithIntelligence({
      intelligence,
      signal: options.signal,
    });
    return { intelligence, performance };
  }

  const intelligence = analyzeWorkspaceFiles(options.files || [], {
    rootLabel: options.rootLabel || 'workspace',
    includeContentInInventory: true,
  });
  const performance = analyzePerformanceWithIntelligence({
    intelligence,
    signal: options.signal,
  });
  return { intelligence, performance };
}
