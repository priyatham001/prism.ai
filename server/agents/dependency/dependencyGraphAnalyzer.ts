import { createHash } from 'node:crypto';
import path from 'node:path';
import type { RepositoryIntelligenceResult } from '../../intelligence/index.ts';
import { getDependencyRule } from './rules.ts';
import type {
  DependencyFinding,
  DependencyGraphEdge,
  DependencyGraphNode,
  DependencyGraphSummary,
  DependencyInventoryItem,
  LockfilePackageEntry,
  ManifestDependencyEntry,
  ParsedLockfileResult,
  ParsedManifestResult,
} from './types.ts';
import {
  compareSemver,
  doNpmRangesOverlap,
  isNonRegistrySpec,
  isValidNpmRange,
  isValidPep440Spec,
  parsePep440Version,
  satisfiesNpmRange,
  satisfiesPep440Spec,
} from './versionAnalyzer.ts';

const MAX_GRAPH_DEPTH = 32;
const MAX_GRAPH_NODES = 10000;

const NODE_BUILTINS = new Set([
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console',
  'constants', 'crypto', 'dgram', 'diagnostics_channel', 'dns', 'domain',
  'events', 'fs', 'http', 'http2', 'https', 'inspector', 'module', 'net',
  'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring', 'readline',
  'repl', 'sqlite', 'stream', 'string_decoder', 'sys', 'test', 'timers', 'tls',
  'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib',
]);

export function makeDependencyFindingId(
  ruleId: string,
  pkgName: string,
  manifestOrLockPath: string,
  tag: string,
): string {
  const hash = createHash('sha256')
    .update(`${ruleId}::${pkgName}::${manifestOrLockPath}::${tag}`)
    .digest('hex')
    .slice(0, 12);
  return `${ruleId}-${hash}`;
}

function getDirPosix(filePath: string): string {
  const d = path.posix.dirname(filePath.replace(/\\/g, '/'));
  return d === '.' ? '' : d;
}

function findMatchingLockfile(
  manifest: ParsedManifestResult,
  lockfiles: ParsedLockfileResult[],
): ParsedLockfileResult | null {
  const mDir = getDirPosix(manifest.filePath);
  const sameEcosystem = lockfiles.filter((l) => l.ecosystem === manifest.ecosystem);
  if (sameEcosystem.length === 0) return null;

  const exactDir = sameEcosystem.find((l) => l.directory === mDir);
  if (exactDir) return exactDir;

  // Fallback to repository root lockfile for workspace/nested package manifests
  return sameEcosystem.find((l) => l.directory === '') ?? null;
}

function isExactPyPiPin(spec: string): string | null {
  const m = spec.trim().match(/^===\s*([^\s,;]+)$|^==\s*([^\s,;*]+)$/);
  const ver = m?.[1] ?? m?.[2];
  if (!ver || !parsePep440Version(ver)) return null;
  return ver;
}

export function buildDependencyGraphAndFindings(params: {
  manifests: ParsedManifestResult[];
  lockfiles: ParsedLockfileResult[];
  intelligence: RepositoryIntelligenceResult;
  requireLockfile?: boolean;
  signal?: AbortSignal;
}): {
  inventory: DependencyInventoryItem[];
  dependencyGraph: DependencyGraphSummary;
  findings: DependencyFinding[];
  unsupportedFiles: Array<{ path: string; reason: string }>;
} {
  const findings: DependencyFinding[] = [];
  const inventory: DependencyInventoryItem[] = [];
  const unsupportedFiles: Array<{ path: string; reason: string }> = [];

  // Map external package imports from Phase 1 ImportGraph
  const importRefsByPkg = new Map<string, Set<string>>();
  for (const edge of params.intelligence.importGraph.edges) {
    if (edge.resolutionStatus !== 'external_package' || !edge.externalPackage) continue;
    const pkg = edge.externalPackage;
    if (pkg.startsWith('node:') || NODE_BUILTINS.has(pkg.split('/')[0])) continue;
    const set = importRefsByPkg.get(pkg) ?? new Set<string>();
    set.add(`${edge.sourceFile}:${edge.line}`);
    importRefsByPkg.set(pkg, set);
  }

  // Record invalid manifests & lockfiles, plus insecure manifest configurations
  for (const lock of params.lockfiles) {
    if (!lock.supported) {
      const rule = getDependencyRule('DEP-ADVISORY-001');
      unsupportedFiles.push({
        path: lock.filePath,
        reason: lock.unsupportedReason || 'Unsupported lockfile format.',
      });
      findings.push({
        findingId: makeDependencyFindingId(rule.ruleId, lock.format, lock.filePath, 'unsupported_lock'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'dependency',
        title: `Unsupported lockfile format: ${lock.filePath}`,
        category: 'unsupported_format',
        severity: 'informational',
        confidence: 0.98,
        packageName: lock.filePath,
        ecosystem: lock.ecosystem,
        declaredVersion: null,
        resolvedVersion: null,
        dependencyType: 'dependencies',
        isDirect: true,
        parentDependency: null,
        dependencyPath: [],
        manifestPath: null,
        lockfilePath: lock.filePath,
        evidence: lock.unsupportedReason || `Lockfile ${lock.filePath} cannot be deterministically resolved.`,
        explanation: lock.unsupportedReason || 'This lockfile version or binary format is outside supported parsers.',
        remediationGuidance: rule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: rule.suggestedTransformation,
        manualReviewRequired: true,
        analysisLimitations: 'Transitive resolution skipped for unsupported lockfile format.',
        detectionMethod: 'lockfile_parser',
      });
    } else if (!lock.valid) {
      const rule = getDependencyRule('DEP-CONFLICT-001');
      findings.push({
        findingId: makeDependencyFindingId(rule.ruleId, 'lockfile', lock.filePath, 'malformed_lock'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'dependency',
        title: `Malformed lockfile: ${lock.filePath}`,
        category: 'invalid_constraint',
        severity: 'high',
        confidence: 0.99,
        packageName: lock.filePath,
        ecosystem: lock.ecosystem,
        declaredVersion: null,
        resolvedVersion: null,
        dependencyType: 'dependencies',
        isDirect: true,
        parentDependency: null,
        dependencyPath: [],
        manifestPath: null,
        lockfilePath: lock.filePath,
        evidence: lock.parseError || `Failed to parse ${lock.filePath}.`,
        explanation: `Lockfile parsing failed (${lock.parseError || 'syntax error'}), preventing verified resolved versions.`,
        remediationGuidance: 'Fix syntax or regenerate a valid lockfile from the project manifest.',
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: 'Regenerate valid lockfile.',
        manualReviewRequired: true,
        analysisLimitations: 'Dependencies could not be resolved from corrupt lockfile.',
        detectionMethod: 'lockfile_parser',
      });
    }
  }

  const allDeclaredByPkg = new Map<string, ManifestDependencyEntry[]>();

  for (const manifest of params.manifests) {
    if (params.signal?.aborted) break;

    if (!manifest.valid) {
      const rule = getDependencyRule('DEP-CONFLICT-001');
      findings.push({
        findingId: makeDependencyFindingId(rule.ruleId, 'manifest', manifest.filePath, 'malformed_manifest'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'dependency',
        title: `Malformed manifest syntax: ${manifest.filePath}`,
        category: 'invalid_constraint',
        severity: 'high',
        confidence: 0.99,
        packageName: manifest.filePath,
        ecosystem: manifest.ecosystem,
        declaredVersion: null,
        resolvedVersion: null,
        dependencyType: 'dependencies',
        isDirect: true,
        parentDependency: null,
        dependencyPath: [],
        manifestPath: manifest.filePath,
        lockfilePath: null,
        evidence: manifest.parseError || `Syntax error while parsing ${manifest.filePath}.`,
        explanation: `Manifest syntax error prevented dependency extraction: ${manifest.parseError || 'invalid syntax'}.`,
        remediationGuidance: 'Correct syntax errors in the manifest and re-run dependency analysis.',
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: 'Repair invalid manifest syntax.',
        manualReviewRequired: true,
        analysisLimitations: 'Dependencies in malformed manifest cannot be audited.',
        detectionMethod: 'manifest_parser',
      });
      continue;
    }

    for (const cfg of manifest.insecureConfigs) {
      const rule = getDependencyRule('DEP-CONFIG-001');
      findings.push({
        findingId: makeDependencyFindingId(rule.ruleId, cfg.packageName, manifest.filePath, `cfg:${cfg.line}`),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'dependency',
        title: `Risky dependency configuration for "${cfg.packageName}"`,
        category: 'configuration_risk',
        severity: cfg.declaredConstraint.startsWith('http://') || cfg.declaredConstraint.startsWith('git://') ? 'high' : 'low',
        confidence: 0.93,
        packageName: cfg.packageName,
        ecosystem: manifest.ecosystem,
        declaredVersion: cfg.declaredConstraint,
        resolvedVersion: null,
        dependencyType: 'dependencies',
        isDirect: true,
        parentDependency: null,
        dependencyPath: [cfg.packageName],
        manifestPath: manifest.filePath,
        lockfilePath: null,
        startLine: cfg.line,
        endLine: cfg.line,
        evidence: `"${cfg.packageName}": "${cfg.declaredConstraint}"`,
        explanation: cfg.reason,
        remediationGuidance: rule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: rule.suggestedTransformation,
        manualReviewRequired: true,
        analysisLimitations: 'Configuration risk does not imply a known CVE without an advisory match.',
        detectionMethod: 'manifest_parser',
      });
    }

    const matchingLock = findMatchingLockfile(manifest, params.lockfiles);
    const hasDependencies = manifest.dependencies.length > 0;

    if (
      hasDependencies &&
      manifest.ecosystem === 'npm' &&
      (!matchingLock || !matchingLock.supported || !matchingLock.valid) &&
      (params.requireLockfile !== false)
    ) {
      if (!matchingLock) {
        const rule = getDependencyRule('DEP-LOCK-001');
        findings.push({
          findingId: makeDependencyFindingId(rule.ruleId, 'missing-lockfile', manifest.filePath, 'no_lock'),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'dependency',
          title: `Missing npm lockfile alongside ${manifest.filePath}`,
          category: 'missing_lockfile',
          severity: 'medium',
          confidence: 0.92,
          packageName: manifest.packageName || manifest.filePath,
          ecosystem: 'npm',
          declaredVersion: null,
          resolvedVersion: null,
          dependencyType: 'dependencies',
          isDirect: true,
          parentDependency: null,
          dependencyPath: [],
          manifestPath: manifest.filePath,
          lockfilePath: null,
          evidence: `${manifest.filePath} declares ${manifest.dependencies.length} package(s) with no package-lock.json or yarn.lock present.`,
          explanation: rule.explanation,
          remediationGuidance: rule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: true,
          analysisLimitations: 'Without a lockfile, transitive dependencies and exact installed versions cannot be determined.',
          detectionMethod: 'manifest_parser',
        });
      }
    }

    for (const dep of manifest.dependencies) {
      const declKey = `${dep.ecosystem}::${dep.packageName}`;
      const list = allDeclaredByPkg.get(declKey) ?? [];
      list.push(dep);
      allDeclaredByPkg.set(declKey, list);

      // 1. Validate constraint syntax
      const isConstraintValid =
        dep.ecosystem === 'npm'
          ? isValidNpmRange(dep.declaredConstraint)
          : isValidPep440Spec(dep.declaredConstraint);

      if (!isConstraintValid) {
        const rule = getDependencyRule('DEP-CONFLICT-001');
        findings.push({
          findingId: makeDependencyFindingId(rule.ruleId, dep.packageName, dep.manifestPath, `invalid:${dep.line}`),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'dependency',
          title: `Invalid ${dep.ecosystem} version constraint for ${dep.packageName}: "${dep.declaredConstraint}"`,
          category: 'invalid_constraint',
          severity: 'medium',
          confidence: 0.97,
          packageName: dep.packageName,
          ecosystem: dep.ecosystem,
          declaredVersion: dep.declaredConstraint,
          resolvedVersion: null,
          dependencyType: dep.dependencyType,
          isDirect: true,
          parentDependency: null,
          dependencyPath: [dep.packageName],
          manifestPath: dep.manifestPath,
          lockfilePath: matchingLock?.filePath ?? null,
          startLine: dep.line,
          endLine: dep.line,
          evidence: `${dep.packageName}: "${dep.declaredConstraint}"`,
          explanation: `"${dep.declaredConstraint}" is not a syntactically valid ${dep.ecosystem} version specifier.`,
          remediationGuidance: 'Provide a valid semver/PEP-440 version constraint.',
          repairEligible: false,
          repairRisk: 'manual_only',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: true,
          analysisLimitations: 'Exact version matching cannot run until version constraint syntax is valid.',
          detectionMethod: 'semver_range_check',
        });
      }

      // 2. Resolve direct dependency version against lockfile (or exact PyPI == pin)
      let resolvedVersion: string | null = null;
      let resolutionStatus: DependencyInventoryItem['resolutionStatus'] = isConstraintValid
        ? 'unresolved'
        : 'invalid_constraint';

      if (matchingLock && matchingLock.supported && matchingLock.valid) {
        const lockCandidates = matchingLock.packagesByName.get(dep.packageName) ?? [];
        if (lockCandidates.length === 0) {
          resolutionStatus = isConstraintValid ? 'unresolved' : 'invalid_constraint';
          // Optional dependencies omitted by lockfile on another OS are common; flag standard dependencies/devDependencies
          if (!dep.isOptional && isConstraintValid) {
            const rule = getDependencyRule('DEP-UNRESOLVED-001');
            findings.push({
              findingId: makeDependencyFindingId(rule.ruleId, dep.packageName, dep.manifestPath, `unres:${dep.line}`),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'dependency',
              title: `Declared dependency "${dep.packageName}" is missing from ${matchingLock.filePath}`,
              category: 'unresolved_dependency',
              severity: 'medium',
              confidence: 0.9,
              packageName: dep.packageName,
              ecosystem: dep.ecosystem,
              declaredVersion: dep.declaredConstraint,
              resolvedVersion: null,
              dependencyType: dep.dependencyType,
              isDirect: true,
              parentDependency: null,
              dependencyPath: [dep.packageName],
              manifestPath: dep.manifestPath,
              lockfilePath: matchingLock.filePath,
              startLine: dep.line,
              endLine: dep.line,
              evidence: `${dep.packageName}: "${dep.declaredConstraint}" absent from ${matchingLock.filePath}`,
              explanation: `Manifest declares "${dep.packageName}" (${dep.declaredConstraint}), but no entry exists in ${matchingLock.filePath}.`,
              remediationGuidance: 'Run package manager install to synchronize lockfile with manifest.',
              repairEligible: false,
              repairRisk: 'manual_only',
              suggestedTransformation: rule.suggestedTransformation,
              manualReviewRequired: true,
              analysisLimitations: 'Package is declared but unverified in lockfile; not assumed installed.',
              detectionMethod: 'lockfile_parser',
            });
          }
        } else {
          const matchingVer =
            dep.ecosystem === 'npm' && isConstraintValid && !isNonRegistrySpec(dep.declaredConstraint)
              ? lockCandidates.find((c) => satisfiesNpmRange(c.resolvedVersion, dep.declaredConstraint))
              : lockCandidates[0];

          if (matchingVer) {
            resolvedVersion = matchingVer.resolvedVersion;
            resolutionStatus = 'resolved';
          } else {
            // Version in lockfile contradicts manifest constraint!
            resolvedVersion = lockCandidates[0].resolvedVersion;
            resolutionStatus = 'mismatched';
            if (isConstraintValid) {
              const rule = getDependencyRule('DEP-VERSION-001');
              findings.push({
                findingId: makeDependencyFindingId(rule.ruleId, dep.packageName, dep.manifestPath, `mismatch:${resolvedVersion}`),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'dependency',
                title: `Manifest/lockfile version mismatch for ${dep.packageName}: declared "${dep.declaredConstraint}", locked "${resolvedVersion}"`,
                category: 'version_mismatch',
                severity: 'high',
                confidence: 0.96,
                packageName: dep.packageName,
                ecosystem: dep.ecosystem,
                declaredVersion: dep.declaredConstraint,
                resolvedVersion,
                dependencyType: dep.dependencyType,
                isDirect: true,
                parentDependency: null,
                dependencyPath: [dep.packageName],
                manifestPath: dep.manifestPath,
                lockfilePath: matchingLock.filePath,
                startLine: dep.line,
                endLine: dep.line,
                evidence: `${dep.manifestPath}:${dep.line} declares "${dep.declaredConstraint}" vs ${matchingLock.filePath} resolved "${resolvedVersion}"`,
                explanation: `Resolved lockfile version ${resolvedVersion} does not satisfy manifest constraint "${dep.declaredConstraint}".`,
                remediationGuidance: rule.remediationGuidance,
                repairEligible: false,
                repairRisk: 'manual_only',
                suggestedTransformation: rule.suggestedTransformation,
                manualReviewRequired: true,
                analysisLimitations: 'Checked deterministically against semver range comparator.',
                detectionMethod: 'semver_range_check',
              });
            }
          }
        }
      } else if (dep.ecosystem === 'pypi') {
        const pinned = isExactPyPiPin(dep.declaredConstraint);
        if (pinned) {
          resolvedVersion = pinned;
          resolutionStatus = 'resolved';
        }
      }

      const importRefs = Array.from(importRefsByPkg.get(dep.packageName) ?? []).sort();

      inventory.push({
        packageName: dep.packageName,
        ecosystem: dep.ecosystem,
        declaredConstraint: dep.declaredConstraint,
        resolvedVersion,
        dependencyType: dep.dependencyType,
        isDirect: true,
        isDev: dep.isDev,
        isOptional: dep.isOptional,
        parentDependency: null,
        dependencyPath: [dep.packageName],
        manifestPath: dep.manifestPath,
        lockfilePath: matchingLock?.filePath ?? null,
        packageManager: manifest.packageManagerHint,
        importReferences: importRefs,
        resolutionStatus,
        manifestLine: dep.line,
      });
    }
  }

  // Detect conflicting ranges declared for the same package across manifest sections/files
  for (const [, entries] of allDeclaredByPkg.entries()) {
    if (entries.length < 2) continue;
    const first = entries[0];
    if (first.ecosystem !== 'npm') continue;

    for (let i = 1; i < entries.length; i += 1) {
      const other = entries[i];
      if (!isValidNpmRange(first.declaredConstraint) || !isValidNpmRange(other.declaredConstraint)) continue;
      if (!doNpmRangesOverlap(first.declaredConstraint, other.declaredConstraint)) {
        const rule = getDependencyRule('DEP-CONFLICT-001');
        findings.push({
          findingId: makeDependencyFindingId(rule.ruleId, first.packageName, other.manifestPath, `conflict:${first.declaredConstraint}:${other.declaredConstraint}`),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'dependency',
          title: `Conflicting version constraints declared for ${first.packageName} ("${first.declaredConstraint}" vs "${other.declaredConstraint}")`,
          category: 'version_conflict',
          severity: 'medium',
          confidence: 0.95,
          packageName: first.packageName,
          ecosystem: 'npm',
          declaredVersion: `${first.declaredConstraint} vs ${other.declaredConstraint}`,
          resolvedVersion: null,
          dependencyType: other.dependencyType,
          isDirect: true,
          parentDependency: null,
          dependencyPath: [first.packageName],
          manifestPath: other.manifestPath,
          lockfilePath: null,
          startLine: other.line,
          endLine: other.line,
          evidence: `${first.manifestPath}:${first.line} (${first.declaredConstraint}) vs ${other.manifestPath}:${other.line} (${other.declaredConstraint})`,
          explanation: `Disjoint semver constraints "${first.declaredConstraint}" and "${other.declaredConstraint}" cannot be satisfied by any single version.`,
          remediationGuidance: 'Align package version ranges across manifests/sections to a mutually satisfiable interval.',
          repairEligible: false,
          repairRisk: 'manual_only',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: true,
          analysisLimitations: 'Checked via deterministic interval boundary sampling.',
          detectionMethod: 'semver_range_check',
        });
      }
    }
  }

  // Undeclared external npm imports in source code
  const declaredNpmNames = new Set(
    inventory.filter((i) => i.ecosystem === 'npm').map((i) => i.packageName),
  );
  const npmManifestExists = params.manifests.some((m) => m.ecosystem === 'npm' && m.valid);
  if (npmManifestExists) {
    const primaryNpmManifest = params.manifests.find((m) => m.ecosystem === 'npm' && m.valid)!;
    for (const [extPkg, locs] of importRefsByPkg.entries()) {
      if (declaredNpmNames.has(extPkg)) continue;
      // Only check TypeScript/JS imports from parsed code files
      const firstLoc = Array.from(locs).sort()[0];
      if (!firstLoc) continue;
      const [srcFile, lineStr] = firstLoc.split(':');
      const rule = getDependencyRule('DEP-UNRESOLVED-001');
      findings.push({
        findingId: makeDependencyFindingId(rule.ruleId, extPkg, srcFile, `undeclared:${lineStr}`),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'dependency',
        title: `Source imports undeclared npm package "${extPkg}"`,
        category: 'unresolved_dependency',
        severity: 'medium',
        confidence: 0.87,
        packageName: extPkg,
        ecosystem: 'npm',
        declaredVersion: null,
        resolvedVersion: null,
        dependencyType: 'dependencies',
        isDirect: true,
        parentDependency: null,
        dependencyPath: [extPkg],
        manifestPath: primaryNpmManifest.filePath,
        lockfilePath: null,
        startLine: Number(lineStr) || undefined,
        endLine: Number(lineStr) || undefined,
        evidence: `${firstLoc} imports "${extPkg}" (absent from ${primaryNpmManifest.filePath})`,
        explanation: `Source module imports external package "${extPkg}", which is not declared in ${primaryNpmManifest.filePath} dependencies.`,
        remediationGuidance: `Add "${extPkg}" to ${primaryNpmManifest.filePath} dependencies or remove unused import.`,
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: rule.suggestedTransformation,
        manualReviewRequired: true,
        analysisLimitations: 'Monorepo parent workspace packages may resolve from an outer root outside this directory.',
        detectionMethod: 'import_cross_reference',
      });
    }
  }

  // Build bounded Dependency Graph (direct + transitive) from supported lockfiles
  const graphNodes = new Map<string, DependencyGraphNode>();
  const graphEdges: DependencyGraphEdge[] = [];
  const edgeKeysSeen = new Set<string>();
  const duplicatePackages: Array<{ packageName: string; versions: string[] }> = [];
  const circularChains: string[][] = [];
  const seenCycleKeys = new Set<string>();
  let maxDepth = 0;
  let graphTruncated = false;

  const transitiveSeen = new Set<string>();

  for (const lock of params.lockfiles) {
    if (!lock.supported || !lock.valid || params.signal?.aborted) continue;

    // Detect duplicate versions resolved in lockfile
    for (const [pkgName, entries] of lock.packagesByName.entries()) {
      const distinctVersions = Array.from(new Set(entries.map((e) => e.resolvedVersion))).sort(compareSemver);
      if (distinctVersions.length >= 2) {
        duplicatePackages.push({ packageName: pkgName, versions: distinctVersions });
        const majorSet = new Set(distinctVersions.map((v) => v.split('.')[0]));
        const rule = getDependencyRule('DEP-DUPLICATE-001');
        findings.push({
          findingId: makeDependencyFindingId(rule.ruleId, pkgName, lock.filePath, `dup:${distinctVersions.join(',')}`),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'dependency',
          title: `Duplicate resolved versions for "${pkgName}": ${distinctVersions.join(', ')}`,
          category: 'duplicate_version',
          severity: majorSet.size > 1 ? 'medium' : 'low',
          confidence: 0.92,
          packageName: pkgName,
          ecosystem: lock.ecosystem,
          declaredVersion: null,
          resolvedVersion: distinctVersions.join(', '),
          dependencyType: 'transitive',
          isDirect: false,
          parentDependency: null,
          dependencyPath: [pkgName],
          manifestPath: null,
          lockfilePath: lock.filePath,
          evidence: `${lock.filePath} resolves ${pkgName} at versions: ${distinctVersions.join(', ')}`,
          explanation: `${distinctVersions.length} distinct versions of "${pkgName}" coexist in the dependency tree (${distinctVersions.join(', ')}).`,
          remediationGuidance: rule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: true,
          analysisLimitations: 'Nested hoisting may intentionally isolate incompatible semver majors required by legacy packages.',
          detectionMethod: 'dependency_graph',
        });
      }
    }

    // BFS from direct packages declared in manifests associated with this lockfile (or lock.directEdges fallback)
    const directSeeds = inventory.filter(
      (item) => item.isDirect && item.lockfilePath === lock.filePath && item.resolvedVersion,
    );
    const seedQueue: Array<{
      pkgName: string;
      version: string;
      depth: number;
      path: string[];
      isDev: boolean;
      isOptional: boolean;
    }> = [];

    for (const seed of directSeeds) {
      const nodeId = `${seed.packageName}@${seed.resolvedVersion}`;
      if (!graphNodes.has(nodeId)) {
        graphNodes.set(nodeId, {
          id: nodeId,
          packageName: seed.packageName,
          ecosystem: lock.ecosystem,
          resolvedVersion: seed.resolvedVersion,
          isDirect: true,
          isDev: seed.isDev,
          depth: 1,
        });
      }
      maxDepth = Math.max(maxDepth, 1);
      seedQueue.push({
        pkgName: seed.packageName,
        version: seed.resolvedVersion!,
        depth: 1,
        path: [seed.packageName],
        isDev: seed.isDev,
        isOptional: seed.isOptional,
      });
    }

    // BFS traversal with cycle and node caps
    const bfsVisited = new Set<string>(seedQueue.map((s) => `${s.pkgName}@${s.version}`));
    let qIdx = 0;

    while (qIdx < seedQueue.length) {
      if (params.signal?.aborted || graphNodes.size >= MAX_GRAPH_NODES) {
        if (graphNodes.size >= MAX_GRAPH_NODES) graphTruncated = true;
        break;
      }
      const cur = seedQueue[qIdx++];
      if (cur.depth >= MAX_GRAPH_DEPTH) continue;

      const curId = `${cur.pkgName}@${cur.version}`;
      const entries = lock.packagesByName.get(cur.pkgName) ?? [];
      const curMeta = entries.find((e) => e.resolvedVersion === cur.version) ?? entries[0];
      if (!curMeta) continue;

      const allChildMaps: Array<{ map: Record<string, string>; opt: boolean }> = [
        { map: curMeta.dependencies, opt: false },
        { map: curMeta.optionalDependencies, opt: true },
      ];

      for (const { map, opt } of allChildMaps) {
        for (const [childName, childRange] of Object.entries(map)) {
          const childCandidates = lock.packagesByName.get(childName) ?? [];
          const pickedChild =
            childCandidates.find((c) => satisfiesNpmRange(c.resolvedVersion, childRange)) ??
            childCandidates[0];

          const childVer = pickedChild?.resolvedVersion ?? null;
          const childId = `${childName}@${childVer ?? 'unresolved'}`;

          const edgeKey = `${curId}->${childId}::${childRange}`;
          if (!edgeKeysSeen.has(edgeKey)) {
            edgeKeysSeen.add(edgeKey);
            graphEdges.push({
              from: curId,
              to: childId,
              constraint: childRange,
              resolvedToVersion: childVer,
            });
          }

          // Detect circular path explicitly without infinite loop
          if (cur.path.includes(childName)) {
            const cyStart = cur.path.indexOf(childName);
            const cycle = [...cur.path.slice(cyStart), childName];
            const cyKey = cycle.join('->');
            if (!seenCycleKeys.has(cyKey)) {
              seenCycleKeys.add(cyKey);
              circularChains.push(cycle);
            }
            continue;
          }

          const nextDepth = cur.depth + 1;
          maxDepth = Math.max(maxDepth, nextDepth);
          const nextPath = [...cur.path, childName];

          if (!graphNodes.has(childId) && graphNodes.size < MAX_GRAPH_NODES) {
            graphNodes.set(childId, {
              id: childId,
              packageName: childName,
              ecosystem: lock.ecosystem,
              resolvedVersion: childVer,
              isDirect: false,
              isDev: cur.isDev || Boolean(pickedChild?.isDev),
              depth: nextDepth,
            });
          }

          const invKey = `${lock.filePath}::${childName}@${childVer ?? 'unresolved'}`;
          if (!directSeeds.some((s) => s.packageName === childName && s.resolvedVersion === childVer) && !transitiveSeen.has(invKey)) {
            transitiveSeen.add(invKey);
            inventory.push({
              packageName: childName,
              ecosystem: lock.ecosystem,
              declaredConstraint: childRange,
              resolvedVersion: childVer,
              dependencyType: 'transitive',
              isDirect: false,
              isDev: cur.isDev || Boolean(pickedChild?.isDev),
              isOptional: opt || cur.isOptional || Boolean(pickedChild?.isOptional),
              parentDependency: cur.pkgName,
              dependencyPath: nextPath,
              manifestPath: directSeeds[0]?.manifestPath ?? null,
              lockfilePath: lock.filePath,
              packageManager: lock.format.startsWith('yarn') ? 'yarn' : 'npm',
              importReferences: Array.from(importRefsByPkg.get(childName) ?? []).sort(),
              resolutionStatus: childVer ? 'resolved' : 'unresolved',
            });
          }

          if (childVer && !bfsVisited.has(childId)) {
            bfsVisited.add(childId);
            seedQueue.push({
              pkgName: childName,
              version: childVer,
              depth: nextDepth,
              path: nextPath,
              isDev: cur.isDev || Boolean(pickedChild?.isDev),
              isOptional: opt || cur.isOptional,
            });
          }
        }
      }
    }

    // Fallback for orphan lockfile packages (e.g. yarn.lock where root edges may only be resolved flatly)
    for (const [pkgName, entries] of lock.packagesByName.entries()) {
      for (const e of entries) {
        const nodeId = `${pkgName}@${e.resolvedVersion}`;
        if (graphNodes.has(nodeId)) continue;
        const alreadyDirect = inventory.some(
          (i) => i.packageName === pkgName && i.resolvedVersion === e.resolvedVersion && i.lockfilePath === lock.filePath,
        );
        if (!alreadyDirect && graphNodes.size < MAX_GRAPH_NODES) {
          graphNodes.set(nodeId, {
            id: nodeId,
            packageName: pkgName,
            ecosystem: lock.ecosystem,
            resolvedVersion: e.resolvedVersion,
            isDirect: false,
            isDev: e.isDev,
            depth: 2,
          });
          inventory.push({
            packageName: pkgName,
            ecosystem: lock.ecosystem,
            declaredConstraint: null,
            resolvedVersion: e.resolvedVersion,
            dependencyType: 'transitive',
            isDirect: false,
            isDev: e.isDev,
            isOptional: e.isOptional,
            parentDependency: null,
            dependencyPath: [pkgName],
            manifestPath: null,
            lockfilePath: lock.filePath,
            packageManager: lock.format.startsWith('yarn') ? 'yarn' : 'npm',
            importReferences: Array.from(importRefsByPkg.get(pkgName) ?? []).sort(),
            resolutionStatus: 'resolved',
          });
        }
      }
    }
  }

  return {
    inventory,
    dependencyGraph: {
      nodes: Array.from(graphNodes.values()),
      edges: graphEdges,
      circularChains,
      duplicatePackages,
      maxDepth,
      truncated: graphTruncated,
    },
    findings,
    unsupportedFiles,
  };
}
