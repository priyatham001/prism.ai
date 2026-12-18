import {
  analyzeRepositoryDirectory,
  analyzeWorkspaceFiles,
  scanDirectoryRepository,
  scanMemoryFiles,
  type RepositoryIntelligenceResult,
  type ScannedFileEntry,
} from '../../intelligence/index.ts';
import {
  analyzeDependenciesWithIntelligence,
  type DependencyScanReport,
} from '../dependency/index.ts';
import {
  analyzePerformanceWithIntelligence,
  type PerformanceScanReport,
} from '../performance/index.ts';
import {
  analyzeCodeQualityWithIntelligence,
  type QualityScanReport,
} from '../quality/index.ts';
import {
  analyzeSecurityWithIntelligence,
  type SecurityScanReport,
} from '../security/index.ts';
import {
  COORDINATOR_ENGINE_VERSION,
  normalizeAndConsolidateFindings,
} from './normalizerAndDeduplicator.ts';
import {
  buildDeterministicSummary,
  buildPriorityActions,
  computeDimensionHealthScores,
  computeHotspots,
  computeOverallSeverityAndConfidence,
  toLegacyCodeFindings,
} from './scoringAndHotspots.ts';
import type {
  AgentRunStatus,
  CoordinatedDeterministicReport,
  CoordinatorAgentId,
  CoordinatorAnalysisOptions,
  CoordinatorMetrics,
  CoordinatorSeverity,
  CoordinatorVerificationStatus,
} from './types.ts';

export * from './types.ts';
export { COORDINATOR_ENGINE_VERSION } from './normalizerAndDeduplicator.ts';
export { toLegacyCodeFindings } from './scoringAndHotspots.ts';

function buildCancelledCoordinatorReport(
  startedAt: number,
  intelligenceMetrics: RepositoryIntelligenceResult['metrics'],
  warnings: string[],
): CoordinatedDeterministicReport {
  return {
    agentId: 'coordinator',
    engineVersion: COORDINATOR_ENGINE_VERSION,
    externalLlmUsed: false,
    status: 'cancelled',
    overallSeverity: 'none',
    overallConfidence: 0,
    scores: {
      overallHealthScore: 0,
      securityScore: 0,
      performanceScore: 0,
      qualityScore: 0,
      dependencyScore: 0,
    },
    summary: 'Multi-agent coordination cancelled before completion.',
    priorities: [],
    hotspots: [],
    findings: [],
    rejectedFindings: [],
    agentStatuses: [],
    metrics: {
      rawFindingsCount: 0,
      consolidatedFindingsCount: 0,
      deduplicatedCount: 0,
      rejectedUnverifiedCount: 0,
      corroboratedCount: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0, informational: 0 },
      byAgent: { security: 0, performance: 0, quality: 0, dependency: 0 },
      byVerificationStatus: {
        confirmed: 0,
        likely: 0,
        needs_human_verification: 0,
        unverified: 0,
        rejected: 0,
      },
      repairEligibleCount: 0,
      durationMs: Math.max(1, Date.now() - startedAt),
    },
    warnings: [...warnings, 'Coordination cancelled via AbortSignal.'],
    intelligenceMetrics,
  };
}

export async function analyzeWithDeterministicCoordinator(
  options: CoordinatorAnalysisOptions,
): Promise<{
  intelligence: RepositoryIntelligenceResult;
  security: SecurityScanReport | null;
  performance: PerformanceScanReport | null;
  quality: QualityScanReport | null;
  dependency: DependencyScanReport | null;
  coordinator: CoordinatedDeterministicReport;
}> {
  const startedAt = Date.now();
  const rawContentsByPath = new Map<string, string>();
  let extraLockEntries: ScannedFileEntry[] | undefined;

  if (options.files) {
    for (const f of options.files) {
      if (typeof f.path === 'string' && typeof f.content === 'string') {
        rawContentsByPath.set(
          f.path.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, ''),
          f.content,
        );
      }
    }
  }

  let intelligence = options.intelligence;
  if (!intelligence) {
    if (options.files) {
      intelligence = analyzeWorkspaceFiles(options.files, {
        rootLabel: options.rootLabel ?? 'workspace',
        includeContentInInventory: true,
        includeLockfiles: true,
        maxFileBytes: 4 * 1024 * 1024,
      });
    } else if (options.rootDir) {
      intelligence = await analyzeRepositoryDirectory(options.rootDir, {
        rootLabel: options.rootLabel ?? 'repository',
        includeContentInInventory: true,
        includeLockfiles: true,
        maxFileBytes: 4 * 1024 * 1024,
      });
    } else {
      throw new Error('Coordinator requires intelligence, files[], or rootDir.');
    }
  } else if (options.files) {
    extraLockEntries = scanMemoryFiles(options.files, {
      includeContentInInventory: true,
      includeLockfiles: true,
      maxFileBytes: 4 * 1024 * 1024,
    }).entries;
  } else if (options.rootDir) {
    extraLockEntries = (
      await scanDirectoryRepository(options.rootDir, {
        includeContentInInventory: true,
        includeLockfiles: true,
        maxFileBytes: 4 * 1024 * 1024,
      })
    ).entries;
  }

  const warnings: string[] = [...intelligence.repository.warnings];
  if (options.signal?.aborted) {
    return {
      intelligence,
      security: null,
      performance: null,
      quality: null,
      dependency: null,
      coordinator: buildCancelledCoordinatorReport(startedAt, intelligence.metrics, warnings),
    };
  }

  const enabled = {
    security: options.enabledAgents?.security !== false,
    performance: options.enabledAgents?.performance !== false,
    quality: options.enabledAgents?.quality !== false,
    dependency: options.enabledAgents?.dependency !== false,
  };

  const agentStatuses: AgentRunStatus[] = [];

  const runSecurity = async (): Promise<SecurityScanReport | null> => {
    const t0 = Date.now();
    if (!enabled.security) {
      agentStatuses.push({
        agentId: 'security',
        status: 'skipped',
        engineVersion: 'skipped',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: 0,
      });
      return null;
    }
    try {
      const report =
        options.precomputed?.security ??
        analyzeSecurityWithIntelligence({
          intelligence: intelligence!,
          rawContentsByPath,
          signal: options.signal,
          includeDocumentationAndFixtures: options.includeDocumentationAndFixtures,
        });
      agentStatuses.push({
        agentId: 'security',
        status: report.status === 'cancelled' ? 'cancelled' : report.status,
        engineVersion: report.engineVersion,
        externalLlmUsed: false,
        findingsCount: report.findings.length,
        filesAnalyzed: report.filesAnalyzed,
        durationMs: report.metrics.durationMs,
      });
      warnings.push(...report.warnings);
      return report;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Security agent failed';
      agentStatuses.push({
        agentId: 'security',
        status: 'failed',
        engineVersion: 'unknown',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: Date.now() - t0,
        error: msg,
      });
      warnings.push(`Security specialist failed: ${msg}`);
      return null;
    }
  };

  const runPerformance = async (): Promise<PerformanceScanReport | null> => {
    const t0 = Date.now();
    if (!enabled.performance) {
      agentStatuses.push({
        agentId: 'performance',
        status: 'skipped',
        engineVersion: 'skipped',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: 0,
      });
      return null;
    }
    try {
      const report =
        options.precomputed?.performance ??
        analyzePerformanceWithIntelligence({
          intelligence: intelligence!,
          rawContentsByPath,
          signal: options.signal,
        });
      agentStatuses.push({
        agentId: 'performance',
        status: report.status === 'cancelled' ? 'cancelled' : report.status,
        engineVersion: report.engineVersion,
        externalLlmUsed: false,
        findingsCount: report.findings.length,
        filesAnalyzed: report.filesAnalyzed,
        durationMs: report.metrics.durationMs,
      });
      warnings.push(...report.warnings);
      return report;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Performance agent failed';
      agentStatuses.push({
        agentId: 'performance',
        status: 'failed',
        engineVersion: 'unknown',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: Date.now() - t0,
        error: msg,
      });
      warnings.push(`Performance specialist failed: ${msg}`);
      return null;
    }
  };

  const runQuality = async (): Promise<QualityScanReport | null> => {
    const t0 = Date.now();
    if (!enabled.quality) {
      agentStatuses.push({
        agentId: 'quality',
        status: 'skipped',
        engineVersion: 'skipped',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: 0,
      });
      return null;
    }
    try {
      const report =
        options.precomputed?.quality ??
        analyzeCodeQualityWithIntelligence({
          intelligence: intelligence!,
          rawContentsByPath,
          importSource: options.importSource,
          signal: options.signal,
        });
      agentStatuses.push({
        agentId: 'quality',
        status: report.status === 'cancelled' ? 'cancelled' : report.status,
        engineVersion: report.engineVersion,
        externalLlmUsed: false,
        findingsCount: report.findings.length,
        filesAnalyzed: report.filesAnalyzed,
        durationMs: report.metrics.durationMs,
        ...(report.diagnostics?.failureReason ? { error: report.diagnostics.failureReason } : {}),
      });
      warnings.push(...report.warnings);
      return report;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Quality agent failed';
      console.error('[PRISM Coordinator] Code Quality specialist crashed:', {
        importSource: options.importSource ?? 'workspace',
        rootLabel: options.rootLabel ?? 'workspace',
        filesCount: intelligence?.files.length ?? 0,
        error: msg,
        stack: err instanceof Error ? err.stack : undefined,
      });
      agentStatuses.push({
        agentId: 'quality',
        status: 'failed',
        engineVersion: 'unknown',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: Date.now() - t0,
        error: msg,
      });
      warnings.push(`Code Quality specialist failed: ${msg}`);
      return null;
    }
  };

  const runDependency = async (): Promise<DependencyScanReport | null> => {
    const t0 = Date.now();
    if (!enabled.dependency) {
      agentStatuses.push({
        agentId: 'dependency',
        status: 'skipped',
        engineVersion: 'skipped',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: 0,
      });
      return null;
    }
    try {
      const report =
        options.precomputed?.dependency ??
        (await analyzeDependenciesWithIntelligence({
          intelligence: intelligence!,
          rawContentsByPath,
          extraEntries: extraLockEntries,
          options: {
            ...options.dependencyOptions,
            signal: options.signal,
          },
        }));
      agentStatuses.push({
        agentId: 'dependency',
        status: report.status === 'cancelled' ? 'cancelled' : report.status,
        engineVersion: report.engineVersion,
        externalLlmUsed: false,
        findingsCount: report.findings.length,
        filesAnalyzed: report.filesAnalyzed,
        durationMs: report.metrics.durationMs,
      });
      warnings.push(...report.warnings);
      return report;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Dependency agent failed';
      agentStatuses.push({
        agentId: 'dependency',
        status: 'failed',
        engineVersion: 'unknown',
        externalLlmUsed: false,
        findingsCount: 0,
        filesAnalyzed: 0,
        durationMs: Date.now() - t0,
        error: msg,
      });
      warnings.push(`Dependency specialist failed: ${msg}`);
      return null;
    }
  };

  const [security, performance, quality, dependency] = await Promise.all([
    runSecurity(),
    runPerformance(),
    runQuality(),
    runDependency(),
  ]);

  if (options.signal?.aborted) {
    return {
      intelligence,
      security,
      performance,
      quality,
      dependency,
      coordinator: buildCancelledCoordinatorReport(startedAt, intelligence.metrics, warnings),
    };
  }

  // Merge intelligence inventory + any extra lockfile entries so path/line validation knows every scanned file
  const filesByPath = new Map<string, ScannedFileEntry>();
  for (const entry of intelligence.files) {
    filesByPath.set(entry.path, entry);
  }
  for (const extra of extraLockEntries ?? []) {
    if (!filesByPath.has(extra.path)) filesByPath.set(extra.path, extra);
  }

  const consolidatedRes = normalizeAndConsolidateFindings({
    filesByPath,
    security,
    performance,
    quality,
    dependency,
  });

  const sortedStatuses = [...agentStatuses].sort((a, b) => a.agentId.localeCompare(b.agentId));
  const scores = computeDimensionHealthScores(consolidatedRes.consolidated, sortedStatuses);
  const hotspots = computeHotspots(consolidatedRes.consolidated);
  const { overallSeverity, overallConfidence } = computeOverallSeverityAndConfidence(
    consolidatedRes.consolidated,
  );
  const priorities = buildPriorityActions(consolidatedRes.consolidated, hotspots);
  const summary = buildDeterministicSummary({
    findings: consolidatedRes.consolidated,
    rejectedCount: consolidatedRes.rejected.length,
    deduplicatedCount: consolidatedRes.deduplicatedCount,
    agentStatuses: sortedStatuses,
    hotspots,
    scores,
  });

  const bySeverity: Record<CoordinatorSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
  };
  const byAgent: Record<CoordinatorAgentId, number> = {
    security: 0,
    performance: 0,
    quality: 0,
    dependency: 0,
  };
  const byVerificationStatus: Record<CoordinatorVerificationStatus, number> = {
    confirmed: 0,
    likely: 0,
    needs_human_verification: 0,
    unverified: 0,
    rejected: consolidatedRes.rejected.length,
  };

  let corroboratedCount = 0;
  let repairEligibleCount = 0;
  for (const f of consolidatedRes.consolidated) {
    bySeverity[f.severity] += 1;
    byAgent[f.primaryAgent] += 1;
    byVerificationStatus[f.verificationStatus] += 1;
    if (f.corroborationCount > 1) corroboratedCount += 1;
    if (f.repairEligible) repairEligibleCount += 1;
  }

  const hasFailures = sortedStatuses.some((s) => s.status === 'failed' || s.status === 'partial');
  const metrics: CoordinatorMetrics = {
    rawFindingsCount: consolidatedRes.rawCount,
    consolidatedFindingsCount: consolidatedRes.consolidated.length,
    deduplicatedCount: consolidatedRes.deduplicatedCount,
    rejectedUnverifiedCount: consolidatedRes.rejected.length,
    corroboratedCount,
    bySeverity,
    byAgent,
    byVerificationStatus,
    repairEligibleCount,
    durationMs: Math.max(1, Date.now() - startedAt),
  };

  return {
    intelligence,
    security,
    performance,
    quality,
    dependency,
    coordinator: {
      agentId: 'coordinator',
      engineVersion: COORDINATOR_ENGINE_VERSION,
      externalLlmUsed: false,
      status: hasFailures ? 'partial' : 'completed',
      overallSeverity,
      overallConfidence,
      scores,
      summary,
      priorities,
      hotspots,
      findings: consolidatedRes.consolidated,
      rejectedFindings: consolidatedRes.rejected,
      agentStatuses: sortedStatuses,
      metrics,
      warnings: Array.from(new Set(warnings)),
      intelligenceMetrics: intelligence.metrics,
      ...(quality?.diagnostics ? { qualityDiagnostics: quality.diagnostics } : {}),
    },
  };
}
