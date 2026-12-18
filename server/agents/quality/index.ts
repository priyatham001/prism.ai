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
  QualityFinding,
  QualityScanMetrics,
  QualityScanReport,
  QualitySeverity,
} from './types.ts';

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
  signal?: AbortSignal;
}): QualityScanReport {
  const startedAt = Date.now();
  const warnings = [...params.intelligence.repository.warnings];

  if (params.signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  const astEntries: Array<{
    filePath: string;
    language: string;
    content: string;
    program?: AstNode;
  }> = [];

  let filesAnalyzed = 0;
  let filesSkippedOrFailed = 0;

  for (const entry of params.intelligence.files as ScannedFileEntry[]) {
    if (params.signal?.aborted) {
      return buildCancelledReport(startedAt, warnings);
    }
    if (entry.skipped) {
      filesSkippedOrFailed += 1;
      continue;
    }

    const content = entry.content ?? params.rawContentsByPath?.get(entry.path);
    if (typeof content !== 'string') {
      filesSkippedOrFailed += 1;
      continue;
    }

    if (
      entry.language === 'typescript' ||
      entry.language === 'tsx' ||
      entry.language === 'javascript' ||
      entry.language === 'jsx'
    ) {
      filesAnalyzed += 1;
      const { program, syntaxErrors } = parseRawAstProgram(entry.language, content, entry.path);
      if (program) {
        astEntries.push({ filePath: entry.path, language: entry.language, content, program });
      }
      if (syntaxErrors.length > 0) {
        warnings.push(`Quality AST fallback warning for ${entry.path}: ${syntaxErrors[0].message}`);
      }
    } else if (entry.language === 'python') {
      filesAnalyzed += 1;
      astEntries.push({ filePath: entry.path, language: entry.language, content });
    } else {
      filesSkippedOrFailed += 1;
    }
  }

  const analysisRes = runAstQualityAnalysis(astEntries, params.intelligence, params.signal);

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

  return {
    agentId: 'quality',
    engineVersion: QUALITY_ENGINE_VERSION,
    externalLlmUsed: false,
    status: params.intelligence.metrics.failedFiles > 0 ? 'partial' : 'completed',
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
        rawContentsByPath.set(f.path.replace(/\\/g, '/').replace(/^\/+/, ''), f.content);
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
    signal: options.signal,
  });

  return { intelligence, quality };
}
