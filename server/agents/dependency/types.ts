import type { MemoryCodeFileInput, RepositoryIntelligenceResult } from '../../intelligence/index.ts';

export type DependencyEcosystem = 'npm' | 'pypi' | 'unsupported';

export type DependencyKind =
  | 'dependencies'
  | 'devDependencies'
  | 'peerDependencies'
  | 'optionalDependencies'
  | 'requirements'
  | 'transitive';

export type DependencyResolutionStatus =
  | 'resolved'
  | 'unresolved'
  | 'mismatched'
  | 'invalid_constraint'
  | 'unsupported_format';

export type DependencySeverity = 'critical' | 'high' | 'medium' | 'low' | 'informational';

export type DependencyCategory =
  | 'vulnerability'
  | 'version_mismatch'
  | 'missing_lockfile'
  | 'invalid_constraint'
  | 'unresolved_dependency'
  | 'version_conflict'
  | 'duplicate_version'
  | 'configuration_risk'
  | 'advisory_coverage'
  | 'unsupported_format';

export type DependencyDetectionMethod =
  | 'manifest_parser'
  | 'lockfile_parser'
  | 'semver_range_check'
  | 'dependency_graph'
  | 'advisory_range_match'
  | 'import_cross_reference';

export type DependencyRepairRisk = 'low' | 'medium' | 'high' | 'manual_only';

export type AdvisoryFeedStatus = 'available' | 'stale' | 'unavailable' | 'partial' | 'not_queried';

export interface DependencyRuleDefinition {
  ruleId: string;
  version: string;
  title: string;
  category: DependencyCategory;
  description: string;
  applicableEcosystems: DependencyEcosystem[];
  severity: DependencySeverity;
  detectionMethod: DependencyDetectionMethod;
  requiredEvidence: string;
  baseConfidence: number;
  explanation: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: DependencyRepairRisk;
  suggestedTransformation: string;
}

export interface ManifestDependencyEntry {
  packageName: string;
  ecosystem: DependencyEcosystem;
  declaredConstraint: string;
  dependencyType: Exclude<DependencyKind, 'transitive'>;
  isDev: boolean;
  isOptional: boolean;
  manifestPath: string;
  line: number;
}

export interface ParsedManifestResult {
  filePath: string;
  ecosystem: DependencyEcosystem;
  packageManagerHint: string;
  packageName: string | null;
  valid: boolean;
  parseError?: string;
  dependencies: ManifestDependencyEntry[];
  insecureConfigs: Array<{
    packageName: string;
    declaredConstraint: string;
    reason: string;
    line: number;
  }>;
  engines: Record<string, string>;
  overrides: Record<string, string>;
}

export interface LockfilePackageEntry {
  packageName: string;
  ecosystem: DependencyEcosystem;
  resolvedVersion: string;
  isDev: boolean;
  isOptional: boolean;
  integrityPresent: boolean;
  resolvedUrl?: string;
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
}

export interface ParsedLockfileResult {
  filePath: string;
  directory: string;
  ecosystem: DependencyEcosystem;
  format:
    | 'npm-lock-v1'
    | 'npm-lock-v2'
    | 'npm-lock-v3'
    | 'npm-shrinkwrap'
    | 'yarn-lock-v1'
    | 'unsupported';
  supported: boolean;
  valid: boolean;
  parseError?: string;
  unsupportedReason?: string;
  packagesByName: Map<string, LockfilePackageEntry[]>;
  directEdges: Record<string, string>;
}

export interface DependencyInventoryItem {
  packageName: string;
  ecosystem: DependencyEcosystem;
  declaredConstraint: string | null;
  resolvedVersion: string | null;
  dependencyType: DependencyKind;
  isDirect: boolean;
  isDev: boolean;
  isOptional: boolean;
  parentDependency: string | null;
  dependencyPath: string[];
  manifestPath: string | null;
  lockfilePath: string | null;
  packageManager: string;
  importReferences: string[];
  resolutionStatus: DependencyResolutionStatus;
  manifestLine?: number;
}

export interface AdvisoryAffectedEvent {
  introduced?: string;
  fixed?: string;
  lastAffected?: string;
}

export interface AdvisoryAffectedRange {
  type: 'SEMVER' | 'ECOSYSTEM' | 'GIT';
  events: AdvisoryAffectedEvent[];
}

export interface NormalizedAdvisory {
  advisoryId: string;
  aliases: string[];
  cveIds?: string[];
  cweIds?: string[];
  cvssScore?: number;
  cvssVersion?: string;
  cvssVector?: string;
  packageName: string;
  ecosystem: 'npm' | 'PyPI';
  severity: DependencySeverity;
  summary: string;
  details?: string;
  referenceUrl?: string;
  referenceUrls?: string[];
  affectedRanges: AdvisoryAffectedRange[];
  affectedVersions: string[];
  fixedVersions: string[];
  publishedAt?: string;
}

export interface AdvisoryQueryTarget {
  packageName: string;
  ecosystem: 'npm' | 'PyPI';
  version?: string;
}

export interface AdvisoryLookupResult {
  status: AdvisoryFeedStatus;
  source: string;
  retrievedAt: string;
  isStale: boolean;
  advisoriesByPackageKey: Map<string, NormalizedAdvisory[]>;
  warnings: string[];
}

export interface AdvisoryProvider {
  readonly name: string;
  lookupAdvisories(
    targets: AdvisoryQueryTarget[],
    signal?: AbortSignal,
  ): Promise<AdvisoryLookupResult>;
}

export interface DependencyFinding {
  findingId: string;
  ruleId: string;
  ruleVersion: string;
  agentId: 'dependency';
  title: string;
  category: DependencyCategory;
  severity: DependencySeverity;
  confidence: number;
  packageName: string;
  ecosystem: DependencyEcosystem;
  declaredVersion: string | null;
  resolvedVersion: string | null;
  dependencyType: DependencyKind;
  isDirect: boolean;
  parentDependency: string | null;
  dependencyPath: string[];
  manifestPath: string | null;
  lockfilePath: string | null;
  startLine?: number;
  endLine?: number;
  advisoryId?: string;
  advisorySource?: string;
  advisoryUrl?: string;
  advisoryUrls?: string[];
  cveIds?: string[];
  cweIds?: string[];
  cvssScore?: number;
  cvssVersion?: string;
  cvssVector?: string;
  affectedRange?: string;
  fixedVersion?: string;
  evidence: string;
  explanation: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: DependencyRepairRisk;
  suggestedTransformation: string;
  manualReviewRequired: boolean;
  analysisLimitations: string;
  detectionMethod: DependencyDetectionMethod;
}

export interface DependencyGraphNode {
  id: string;
  packageName: string;
  ecosystem: DependencyEcosystem;
  resolvedVersion: string | null;
  isDirect: boolean;
  isDev: boolean;
  depth: number;
}

export interface DependencyGraphEdge {
  from: string;
  to: string;
  constraint: string;
  resolvedToVersion: string | null;
}

export interface DependencyGraphSummary {
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
  circularChains: string[][];
  duplicatePackages: Array<{ packageName: string; versions: string[] }>;
  maxDepth: number;
  truncated: boolean;
}

export interface AdvisorySnapshotInput {
  source?: string;
  retrievedAt: string;
  maxAgeMs?: number;
  advisories: NormalizedAdvisory[];
}

export interface DependencyAnalysisOptions {
  intelligence?: RepositoryIntelligenceResult;
  files?: MemoryCodeFileInput[];
  rootDir?: string;
  rootLabel?: string;
  signal?: AbortSignal;
  advisoryProvider?: AdvisoryProvider;
  advisorySnapshot?: AdvisorySnapshotInput;
  allowNetworkAdvisoryLookup?: boolean;
  advisoryTimeoutMs?: number;
  requireLockfile?: boolean;
  nowMs?: number;
}

export interface DependencyScanMetrics {
  totalFindings: number;
  bySeverity: Record<DependencySeverity, number>;
  byCategory: Record<string, number>;
  totalPackages: number;
  directPackages: number;
  transitivePackages: number;
  devPackages: number;
  optionalPackages: number;
  unresolvedPackages: number;
  vulnerablePackages: number;
  duplicateVersionPackages: number;
  manifestCount: number;
  lockfileCount: number;
  durationMs: number;
}

export interface DependencyScanReport {
  agentId: 'dependency';
  engineVersion: string;
  externalLlmUsed: false;
  status: 'completed' | 'cancelled' | 'partial';
  supportedEcosystems: DependencyEcosystem[];
  advisoryStatus: AdvisoryFeedStatus;
  advisorySource: string;
  advisoryRetrievedAt: string | null;
  findings: DependencyFinding[];
  inventory: DependencyInventoryItem[];
  dependencyGraph: DependencyGraphSummary;
  unsupportedFiles: Array<{ path: string; reason: string }>;
  rulesEvaluated: number;
  filesAnalyzed: number;
  warnings: string[];
  metrics: DependencyScanMetrics;
}
