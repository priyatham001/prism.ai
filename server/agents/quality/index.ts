import {
  analyzeRepositoryDirectory,
  analyzeWorkspaceFiles,
  parseRawAstProgram,
  type AstNode,
  type RepositoryIntelligenceResult,
  type ScannedFileEntry,
} from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import { runAstQualityAnalysis } from './astQualityAnalyzer.ts';
import { QUALITY_ENGINE_VERSION, QUALITY_RULES } from './rules.ts';
import type {
  QualityAnalysisOptions,
  QualityDiagnostics,
  QualityFinding,
  QualityScanMetrics,
  QualityScanReport,
  QualitySeverity,
} from './types.ts';

function normalizeLookupPath(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
}

export * from './types.ts';
export {
  QUALITY_ENGINE_VERSION,
  QUALITY_RULES,
  QUALITY_RULES_BY_ID,
  getQualityRule,
} from './rules.ts';

const SEVERITY_ORDER: Record<QualitySeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

function deduplicateAndSortFindings(raw: QualityFinding[]): QualityFinding[] {
  const uniqueMap = new Map<string, QualityFinding>();

  for (const f of raw) {
    const key = `${f.ruleId}::${f.filePath}::${f.startLine}::${f.startColumn ?? 0}::${f.title}`;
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

function redactFinding(f: QualityFinding): QualityFinding {
  return {
    ...f,
    evidence: redactSecretsInText(f.evidence).text,
    explanation: redactSecretsInText(f.explanation).text,
  };
}

function buildCancelledReport(startedAt: number, warnings: string[]): QualityScanReport {
  return {
    agentId: 'quality',
    engineVersion: QUALITY_ENGINE_VERSION,
    externalLlmUsed: false,
    status: 'cancelled',
    findings: [],
    functionMetrics: [],
    moduleProfiles: [],
    rulesEvaluated: QUALITY_RULES.length,
    filesAnalyzed: 0,
    filesSkippedOrFailed: 0,
    warnings: [...warnings, 'Code quality analysis cancelled before completion.'],
    metrics: {
      totalFindings: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0, informational: 0 },
      byCategory: {},
      functionsProfiled: 0,
      averageCyclomaticComplexity: 0,
      maxCyclomaticComplexity: 0,
      duplicateClustersFound: 0,
      circularDependencyCount: 0,
      deadLocalFunctionCount: 0,
      explicitAnyTotal: 0,
      durationMs: Math.max(1, Date.now() - startedAt),
    },
  };
}

function computeQualityMetrics(
  findings: QualityFinding[],
  functionsProfiled: number,
  avgCc: number,
  maxCc: number,
  duplicateClustersFound: number,
  circularDependencyCount: number,
  deadLocalFunctionCount: number,
  explicitAnyTotal: number,
  startedAt: number,
): QualityScanMetrics {
  const bySeverity: Record<QualitySeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
  };
  const byCategory: Record<string, number> = {};

  for (const f of findings) {
    bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
    byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
  }

  return {
    totalFindings: findings.length,
    bySeverity,
    byCategory,
    functionsProfiled,
    averageCyclomaticComplexity: avgCc,
    maxCyclomaticComplexity: maxCc,
    duplicateClustersFound,
    circularDependencyCount,
    deadLocalFunctionCount,
    explicitAnyTotal,
    durationMs: Math.max(1, Date.now() - startedAt),
  };
}

export function analyzeCodeQualityWithIntelligence(params: {
  intelligence: RepositoryIntelligenceResult;
  rawContentsByPath?: ReadonlyMap<string, string>;
  importSource?: 'github' | 'local' | 'workspace';
  signal?: AbortSignal;
}): QualityScanReport {
  const startedAt = Date.now();
  const warnings = [...params.intelligence.repository.warnings];
  const importSource = params.importSource ?? 'workspace';

  if (params.signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  const normalizedRawMap = new Map<string, string>();
  if (params.rawContentsByPath) {
    for (const [k, v] of params.rawContentsByPath.entries()) {
      normalizedRawMap.set(normalizeLookupPath(k), v);
    }
  }

  const astEntries: Array<{
    filePath: string;
    language: string;
    content: string;
    program?: AstNode;
  }> = [];

  const supportedLanguageCounts: Record<string, number> = {};
  const skippedReasons: Array<{ filePath: string; reason: string }> = [];
  const pushSkipped = (filePath: string, reason: string) => {
    if (skippedReasons.length < 40) {
      skippedReasons.push({ filePath, reason });
    }
  };

  let filesAnalyzed = 0;
  let eligibleSourceFiles = 0;
  let filesParsedAst = 0;
  let filesFallbackAnalyzed = 0;
  let filesSkippedOrFailed = 0;
  let syntaxErrorsCount = 0;

  for (const entry of params.intelligence.files as ScannedFileEntry[]) {
    if (params.signal?.aborted) {
      return buildCancelledReport(startedAt, warnings);
    }
    const normEntryPath = normalizeLookupPath(entry.path);
    if (entry.skipped) {
      filesSkippedOrFailed += 1;
      pushSkipped(normEntryPath, entry.skipReason || (entry.isBinary ? 'binary_file' : 'skipped'));
      continue;
    }

    const content =
      entry.content ??
      params.rawContentsByPath?.get(entry.path) ??
      normalizedRawMap.get(normEntryPath);
    if (typeof content !== 'string') {
      filesSkippedOrFailed += 1;
      pushSkipped(normEntryPath, 'missing_content');
      continue;
    }

    if (
      entry.language === 'typescript' ||
      entry.language === 'tsx' ||
      entry.language === 'javascript' ||
      entry.language === 'jsx'
    ) {
      eligibleSourceFiles += 1;
      supportedLanguageCounts[entry.language] = (supportedLanguageCounts[entry.language] ?? 0) + 1;
      filesAnalyzed += 1;
      if (content.trim().length === 0) {
        pushSkipped(normEntryPath, 'empty_file');
        continue;
      }
      const { program, syntaxErrors } = parseRawAstProgram(entry.language, content, entry.path);
      if (syntaxErrors.length > 0) {
        syntaxErrorsCount += syntaxErrors.length;
        warnings.push(`Quality AST fallback warning for ${entry.path}: ${syntaxErrors[0].message}`);
      }
      if (program) {
        filesParsedAst += 1;
        astEntries.push({ filePath: entry.path, language: entry.language, content, program });
      } else {
        filesFallbackAnalyzed += 1;
        astEntries.push({ filePath: entry.path, language: entry.language, content });
      }
    } else if (entry.language === 'python') {
      eligibleSourceFiles += 1;
      supportedLanguageCounts[entry.language] = (supportedLanguageCounts[entry.language] ?? 0) + 1;
      filesAnalyzed += 1;
      if (content.trim().length === 0) {
        pushSkipped(normEntryPath, 'empty_file');
        continue;
      }
      filesFallbackAnalyzed += 1;
      astEntries.push({ filePath: entry.path, language: entry.language, content });
    } else {
      filesSkippedOrFailed += 1;
      pushSkipped(normEntryPath, `unsupported_language:${entry.language || 'unknown'}`);
    }
  }

  const analysisRes = runAstQualityAnalysis(astEntries, params.intelligence, params.signal);

  if (analysisRes.fileErrors.length > 0) {
    filesSkippedOrFailed += analysisRes.fileErrors.length;
    for (const fe of analysisRes.fileErrors) {
      warnings.push(`Code Quality skipped ${fe.filePath}: ${fe.reason}`);
      pushSkipped(fe.filePath, `analysis_error: ${fe.reason}`);
    }
  }

  if (params.signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  const findings = deduplicateAndSortFindings(analysisRes.findings).map(redactFinding);

  const fnCount = analysisRes.functionMetrics.length;
  const sumCc = analysisRes.functionMetrics.reduce((acc, f) => acc + f.cyclomaticComplexity, 0);
  const maxCc = analysisRes.functionMetrics.reduce(
    (max, f) => Math.max(max, f.cyclomaticComplexity),
    0,
  );
  const avgCc = fnCount > 0 ? Math.round((sumCc / fnCount) * 100) / 100 : 0;
  const isPartial =
    params.intelligence.metrics.failedFiles > 0 ||
    analysisRes.fileErrors.length > 0 ||
    syntaxErrorsCount > 0;
  const status: 'completed' | 'partial' = isPartial ? 'partial' : 'completed';

  const diagnostics: QualityDiagnostics = {
    importSource,
    discoveredFiles: params.intelligence.files.length,
    eligibleSourceFiles,
    supportedLanguageCounts,
    filesParsedAst,
    filesFallbackAnalyzed,
    filesSkipped: filesSkippedOrFailed,
    skippedReasons,
    syntaxErrorsCount,
    executionStatus: status,
    findingsGenerated: findings.length,
    ...(analysisRes.fileErrors.length > 0
      ? { failureReason: analysisRes.fileErrors.map((e) => `${e.filePath}: ${e.reason}`).join('; ').slice(0, 260) }
      : {}),
  };

  return {
    agentId: 'quality',
    engineVersion: QUALITY_ENGINE_VERSION,
    externalLlmUsed: false,
    status,
    findings,
    functionMetrics: analysisRes.functionMetrics,
    moduleProfiles: analysisRes.moduleProfiles,
    rulesEvaluated: QUALITY_RULES.length,
    filesAnalyzed,
    filesSkippedOrFailed,
    warnings: Array.from(new Set(warnings)),
    metrics: computeQualityMetrics(
      findings,
      fnCount,
      avgCc,
      maxCc,
      analysisRes.duplicateClustersFound,
      analysisRes.circularDependencyCount,
      analysisRes.deadLocalFunctionCount,
      analysisRes.explicitAnyTotal,
      startedAt,
    ),
    diagnostics,
  };
}

export async function analyzeCodeQuality(
  options: QualityAnalysisOptions,
): Promise<{ intelligence: RepositoryIntelligenceResult; quality: QualityScanReport }> {
  let intelligence = options.intelligence;
  const rawContentsByPath = new Map<string, string>();

  if (options.files) {
    for (const f of options.files) {
      if (typeof f.path === 'string' && typeof f.content === 'string') {
        rawContentsByPath.set(normalizeLookupPath(f.path), f.content);
      }
    }
  }

  if (!intelligence) {
    if (options.files) {
      intelligence = analyzeWorkspaceFiles(options.files, {
        rootLabel: options.rootLabel ?? 'workspace',
        includeContentInInventory: true,
      });
    } else if (options.rootDir) {
      intelligence = await analyzeRepositoryDirectory(options.rootDir, {
        rootLabel: options.rootLabel ?? 'repository',
        includeContentInInventory: true,
      });
    } else {
      throw new Error('Quality Agent requires either intelligence, files[], or rootDir.');
    }
  }

  const quality = analyzeCodeQualityWithIntelligence({
    intelligence,
    rawContentsByPath,
    importSource: options.importSource,
    signal: options.signal,
  });

  return { intelligence, quality };
}
