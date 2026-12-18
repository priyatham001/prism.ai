import {
  analyzeRepositoryDirectory,
  analyzeWorkspaceFiles,
  scanDirectoryRepository,
  scanMemoryFiles,
  type RepositoryIntelligenceResult,
  type ScannedFileEntry,
} from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import {
  createOsvLiveAdvisoryProvider,
  createSnapshotAdvisoryProvider,
  matchAdvisoriesAgainstInventory,
} from './advisoryAnalyzer.ts';
import { buildDependencyGraphAndFindings } from './dependencyGraphAnalyzer.ts';
import { isLockfileFilename, parseDependencyLockfile } from './lockfileAnalyzer.ts';
import { isManifestFilename, parseDependencyManifest } from './manifestParser.ts';
import { DEPENDENCY_ENGINE_VERSION, DEPENDENCY_RULES } from './rules.ts';
import type {
  AdvisoryLookupResult,
  AdvisoryQueryTarget,
  DependencyAnalysisOptions,
  DependencyEcosystem,
  DependencyFinding,
  DependencyScanMetrics,
  DependencyScanReport,
  DependencySeverity,
  ParsedLockfileResult,
  ParsedManifestResult,
} from './types.ts';

export * from './types.ts';
export {
  DEPENDENCY_ENGINE_VERSION,
  DEPENDENCY_RULES,
  DEPENDENCY_RULES_BY_ID,
  getDependencyRule,
} from './rules.ts';
export {
  createOsvLiveAdvisoryProvider,
  createSnapshotAdvisoryProvider,
  makeAdvisoryPackageKey,
} from './advisoryAnalyzer.ts';
export {
  assessUpgradeCompatibility,
  comparePep440,
  compareSemver,
  compareVersionsByEcosystem,
  doNpmRangesOverlap,
  isValidNpmRange,
  isValidPep440Spec,
  isVersionWithinAdvisoryRanges,
  parsePep440Version,
  parseSemver,
  satisfiesNpmRange,
  satisfiesPep440Spec,
} from './versionAnalyzer.ts';

const SEVERITY_ORDER: Record<DependencySeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

function deduplicateAndSortFindings(raw: DependencyFinding[]): DependencyFinding[] {
  const uniqueMap = new Map<string, DependencyFinding>();

  for (const f of raw) {
    const key = [
      f.ruleId,
      f.packageName,
      f.resolvedVersion ?? '',
      f.advisoryId ?? '',
      f.manifestPath ?? f.lockfilePath ?? '',
      f.startLine ?? 0,
      f.title,
    ].join('::');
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
    const pCmp = a.packageName.localeCompare(b.packageName);
    if (pCmp !== 0) return pCmp;
    return a.ruleId.localeCompare(b.ruleId) || (a.startLine ?? 0) - (b.startLine ?? 0);
  });
}

function redactFinding(f: DependencyFinding): DependencyFinding {
  return {
    ...f,
    evidence: redactSecretsInText(f.evidence).text,
    explanation: redactSecretsInText(f.explanation).text,
  };
}

function buildCancelledReport(startedAt: number, warnings: string[]): DependencyScanReport {
  return {
    agentId: 'dependency',
    engineVersion: DEPENDENCY_ENGINE_VERSION,
    externalLlmUsed: false,
    status: 'cancelled',
    supportedEcosystems: [],
    advisoryStatus: 'not_queried',
    advisorySource: 'none',
    advisoryRetrievedAt: null,
    findings: [],
    inventory: [],
    dependencyGraph: {
      nodes: [],
      edges: [],
      circularChains: [],
      duplicatePackages: [],
      maxDepth: 0,
      truncated: false,
    },
    unsupportedFiles: [],
    rulesEvaluated: DEPENDENCY_RULES.length,
    filesAnalyzed: 0,
    warnings: [...warnings, 'Dependency analysis cancelled before completion.'],
    metrics: {
      totalFindings: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0, informational: 0 },
      byCategory: {},
      totalPackages: 0,
      directPackages: 0,
      transitivePackages: 0,
      devPackages: 0,
      optionalPackages: 0,
      unresolvedPackages: 0,
      vulnerablePackages: 0,
      duplicateVersionPackages: 0,
      manifestCount: 0,
      lockfileCount: 0,
      durationMs: Math.max(1, Date.now() - startedAt),
    },
  };
}

function computeMetrics(
  findings: DependencyFinding[],
  inventoryCount: number,
  directCount: number,
  transitiveCount: number,
  devCount: number,
  optionalCount: number,
  unresolvedCount: number,
  vulnerablePackages: number,
  duplicateVersionPackages: number,
  manifestCount: number,
  lockfileCount: number,
  startedAt: number,
): DependencyScanMetrics {
  const bySeverity: Record<DependencySeverity, number> = {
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
    totalPackages: inventoryCount,
    directPackages: directCount,
    transitivePackages: transitiveCount,
    devPackages: devCount,
    optionalPackages: optionalCount,
    unresolvedPackages: unresolvedCount,
    vulnerablePackages,
    duplicateVersionPackages,
    manifestCount,
    lockfileCount,
    durationMs: Math.max(1, Date.now() - startedAt),
  };
}

export async function analyzeDependenciesWithIntelligence(params: {
  intelligence: RepositoryIntelligenceResult;
  rawContentsByPath?: ReadonlyMap<string, string>;
  extraEntries?: ScannedFileEntry[];
  options?: Omit<DependencyAnalysisOptions, 'intelligence' | 'files' | 'rootDir'>;
}): Promise<DependencyScanReport> {
  const startedAt = Date.now();
  const signal = params.options?.signal;
  const warnings = [...params.intelligence.repository.warnings];

  if (signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  // Merge scanned intelligence files + optional lockfiles discovered via extraEntries
  const fileEntriesByPath = new Map<string, ScannedFileEntry>();
  for (const entry of params.intelligence.files) {
    fileEntriesByPath.set(entry.path, entry);
  }
  for (const extra of params.extraEntries ?? []) {
    if (!fileEntriesByPath.has(extra.path)) {
      fileEntriesByPath.set(extra.path, extra);
    }
  }

  const manifests: ParsedManifestResult[] = [];
  const lockfiles: ParsedLockfileResult[] = [];
  let filesAnalyzed = 0;

  const sortedPaths = Array.from(fileEntriesByPath.keys()).sort();
  for (const filePath of sortedPaths) {
    if (signal?.aborted) {
      return buildCancelledReport(startedAt, warnings);
    }
    const entry = fileEntriesByPath.get(filePath)!;
    const isMan = isManifestFilename(filePath);
    const isLock = isLockfileFilename(filePath);
    if (!isMan && !isLock) continue;

    if (entry.skipped && entry.isBinary && isLock) {
      filesAnalyzed += 1;
      const parsedLock = parseDependencyLockfile(filePath, '');
      if (parsedLock) lockfiles.push(parsedLock);
      continue;
    }

    const content = entry.content ?? params.rawContentsByPath?.get(filePath);
    if (typeof content !== 'string') {
      if (isLock) {
        filesAnalyzed += 1;
        lockfiles.push({
          filePath,
          directory: '',
          ecosystem: 'unsupported',
          format: 'unsupported',
          supported: false,
          valid: false,
          unsupportedReason: entry.skipReason || `Lockfile ${filePath} skipped (${entry.detectionReason}).`,
          packagesByName: new Map(),
          directEdges: {},
        });
      }
      continue;
    }

    filesAnalyzed += 1;
    if (isMan) {
      const m = parseDependencyManifest(filePath, content);
      if (m) manifests.push(m);
    } else if (isLock) {
      const l = parseDependencyLockfile(filePath, content);
      if (l) lockfiles.push(l);
    }
  }

  const graphOut = buildDependencyGraphAndFindings({
    manifests,
    lockfiles,
    intelligence: params.intelligence,
    requireLockfile: params.options?.requireLockfile,
    signal,
  });

  if (signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  const queryTargets: AdvisoryQueryTarget[] = [];
  const seenQueryKey = new Set<string>();
  for (const item of graphOut.inventory) {
    if (item.ecosystem === 'unsupported' || !item.resolvedVersion) continue;
    if (item.resolutionStatus === 'unresolved' || item.resolutionStatus === 'invalid_constraint') continue;
    const eco: 'npm' | 'PyPI' = item.ecosystem === 'pypi' ? 'PyPI' : 'npm';
    const k = `${eco}::${item.packageName}::${item.resolvedVersion}`;
    if (seenQueryKey.has(k)) continue;
    seenQueryKey.add(k);
    queryTargets.push({ packageName: item.packageName, ecosystem: eco, version: item.resolvedVersion });
  }

  let advisoryResult: AdvisoryLookupResult = {
    status: 'not_queried',
    source: 'none',
    retrievedAt: new Date(params.options?.nowMs ?? Date.now()).toISOString(),
    isStale: false,
    advisoriesByPackageKey: new Map(),
    warnings: [],
  };

  if (queryTargets.length > 0 || params.options?.advisorySnapshot || params.options?.advisoryProvider) {
    if (params.options?.advisoryProvider) {
      advisoryResult = await params.options.advisoryProvider.lookupAdvisories(queryTargets, signal);
    } else if (params.options?.advisorySnapshot) {
      const snapProvider = createSnapshotAdvisoryProvider(
        params.options.advisorySnapshot,
        params.options.nowMs,
      );
      advisoryResult = await snapProvider.lookupAdvisories(queryTargets, signal);
    } else if (params.options?.allowNetworkAdvisoryLookup === false) {
      advisoryResult = {
        status: 'unavailable',
        source: 'offline-local-only',
        retrievedAt: new Date(params.options?.nowMs ?? Date.now()).toISOString(),
        isStale: false,
        advisoriesByPackageKey: new Map(),
        warnings: [
          'Network advisory lookup is disabled; vulnerability screening skipped while local manifest/lockfile audit completed.',
        ],
      };
    } else {
      const liveProvider = createOsvLiveAdvisoryProvider(params.options?.advisoryTimeoutMs);
      advisoryResult = await liveProvider.lookupAdvisories(queryTargets, signal);
    }
  }

  if (signal?.aborted) {
    return buildCancelledReport(startedAt, warnings);
  }

  warnings.push(...advisoryResult.warnings);

  const advisoryMatch = matchAdvisoriesAgainstInventory({
    inventory: graphOut.inventory,
    advisoryResult,
  });

  const allFindings = deduplicateAndSortFindings([
    ...graphOut.findings,
    ...advisoryMatch.findings,
  ]).map(redactFinding);

  const ecosystemsSet = new Set<DependencyEcosystem>();
  for (const m of manifests) ecosystemsSet.add(m.ecosystem);
  for (const l of lockfiles) ecosystemsSet.add(l.ecosystem);

  const directCount = graphOut.inventory.filter((i) => i.isDirect).length;
  const transitiveCount = graphOut.inventory.filter((i) => !i.isDirect).length;
  const devCount = graphOut.inventory.filter((i) => i.isDev).length;
  const optionalCount = graphOut.inventory.filter((i) => i.isOptional).length;
  const unresolvedCount = graphOut.inventory.filter((i) => i.resolutionStatus === 'unresolved').length;

  const hasParseErrors =
    manifests.some((m) => !m.valid) || lockfiles.some((l) => l.supported && !l.valid);

  return {
    agentId: 'dependency',
    engineVersion: DEPENDENCY_ENGINE_VERSION,
    externalLlmUsed: false,
    status: hasParseErrors || advisoryResult.status === 'partial' ? 'partial' : 'completed',
    supportedEcosystems: Array.from(ecosystemsSet),
    advisoryStatus: advisoryResult.status,
    advisorySource: advisoryResult.source,
    advisoryRetrievedAt: advisoryResult.retrievedAt,
    findings: allFindings,
    inventory: graphOut.inventory,
    dependencyGraph: graphOut.dependencyGraph,
    unsupportedFiles: graphOut.unsupportedFiles,
    rulesEvaluated: DEPENDENCY_RULES.length,
    filesAnalyzed,
    warnings: Array.from(new Set(warnings)),
    metrics: computeMetrics(
      allFindings,
      graphOut.inventory.length,
      directCount,
      transitiveCount,
      devCount,
      optionalCount,
      unresolvedCount,
      advisoryMatch.vulnerablePackageCount,
      graphOut.dependencyGraph.duplicatePackages.length,
      manifests.length,
      lockfiles.length,
      startedAt,
    ),
  };
}

export async function analyzeDependencies(
  options: DependencyAnalysisOptions,
): Promise<{ intelligence: RepositoryIntelligenceResult; dependency: DependencyScanReport }> {
  let intelligence = options.intelligence;
  const rawContentsByPath = new Map<string, string>();
  let extraEntries: ScannedFileEntry[] | undefined;

  if (options.files) {
    for (const f of options.files) {
      if (typeof f.path === 'string' && typeof f.content === 'string') {
        rawContentsByPath.set(f.path.trim().replace(/\\/g, '/').replace(/^\/+/, ''), f.content);
      }
    }
  }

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
      throw new Error('Dependency Agent requires either intelligence, files[], or rootDir.');
    }
  } else if (options.files) {
    // Caller provided Phase 1 intelligence (which excludes lockfiles by default); recover lockfiles safely
    extraEntries = scanMemoryFiles(options.files, {
      includeContentInInventory: true,
      includeLockfiles: true,
      maxFileBytes: 4 * 1024 * 1024,
    }).entries;
  } else if (options.rootDir) {
    extraEntries = (
      await scanDirectoryRepository(options.rootDir, {
        includeContentInInventory: true,
        includeLockfiles: true,
        maxFileBytes: 4 * 1024 * 1024,
      })
    ).entries;
  }

  const dependency = await analyzeDependenciesWithIntelligence({
    intelligence,
    rawContentsByPath,
    extraEntries,
    options,
  });

  return { intelligence, dependency };
}
