import type { MemoryCodeFileInput, RepositoryIntelligenceResult } from '../../intelligence/index.ts';
import type { DependencyAnalysisOptions, DependencyScanReport } from '../dependency/types.ts';
import type { PerformanceScanReport } from '../performance/types.ts';
import type { QualityDiagnostics, QualityScanReport } from '../quality/types.ts';
import type { SecurityScanReport } from '../security/types.ts';

export type CoordinatorAgentId = 'security' | 'performance' | 'quality' | 'dependency';

export type CoordinatorSeverity = 'critical' | 'high' | 'medium' | 'low' | 'informational';

export type CoordinatorVerificationStatus =
  | 'confirmed'
  | 'likely'
  | 'needs_human_verification'
  | 'unverified'
  | 'rejected';

export type CoordinatorRepairRisk = 'low' | 'medium' | 'high' | 'manual_only';

export type CoordinatorScope = 'file' | 'manifest' | 'repository';

export interface UnifiedCoordinatorFinding {
  findingId: string;
  ruleId: string;
  ruleVersion: string;
  primaryAgent: CoordinatorAgentId;
  contributingAgents: CoordinatorAgentId[];
  corroborationCount: number;
  mergedFindingIds: string[];
  scope: CoordinatorScope;
  title: string;
  category: string;
  severity: CoordinatorSeverity;
  confidence: number;
  verificationStatus: CoordinatorVerificationStatus;
  verificationNote: string;
  filePath: string | null;
  startLine: number | null;
  endLine: number | null;
  startColumn?: number;
  endColumn?: number;
  isChangedLine: boolean;
  evidence: string;
  explanation: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: CoordinatorRepairRisk;
  manualReviewRequired: boolean;
  detectionMethod: string;
  relatedFiles?: string[];
  packageName?: string;
  installedVersion?: string;
  declaredConstraint?: string;
  affectedRange?: string;
  advisoryId?: string;
  advisorySource?: string;
  advisoryUrl?: string;
  cveIds?: string[];
  cweIds?: string[];
  cvssScore?: number;
  cvssVersion?: string;
  cvssVector?: string;
  fixedVersion?: string;
  dependencyPath?: string[];
  lockfilePath?: string;
}

export interface AgentRunStatus {
  agentId: CoordinatorAgentId;
  status: 'completed' | 'partial' | 'failed' | 'cancelled' | 'skipped';
  engineVersion: string;
  externalLlmUsed: false;
  findingsCount: number;
  filesAnalyzed: number;
  durationMs: number;
  error?: string;
}

export interface FileHotspotSummary {
  filePath: string;
  totalFindings: number;
  contributingAgents: CoordinatorAgentId[];
  highestSeverity: CoordinatorSeverity;
  riskScore: number;
  topRuleIds: string[];
}

export interface DimensionHealthScores {
  overallHealthScore: number;
  securityScore: number;
  performanceScore: number;
  qualityScore: number;
  dependencyScore: number;
}

export interface CoordinatorPriorityAction {
  rank: number;
  title: string;
  primaryAgent: CoordinatorAgentId;
  severity: CoordinatorSeverity;
  filePath: string | null;
  startLine: number | null;
  rationale: string;
}

export interface CoordinatorMetrics {
  rawFindingsCount: number;
  consolidatedFindingsCount: number;
  deduplicatedCount: number;
  rejectedUnverifiedCount: number;
  corroboratedCount: number;
  bySeverity: Record<CoordinatorSeverity, number>;
  byAgent: Record<CoordinatorAgentId, number>;
  byVerificationStatus: Record<CoordinatorVerificationStatus, number>;
  repairEligibleCount: number;
  durationMs: number;
}

export interface CoordinatedDeterministicReport {
  agentId: 'coordinator';
  engineVersion: string;
  externalLlmUsed: false;
  status: 'completed' | 'partial' | 'cancelled';
  overallSeverity: CoordinatorSeverity | 'none';
  overallConfidence: number;
  scores: DimensionHealthScores;
  summary: string;
  priorities: CoordinatorPriorityAction[];
  hotspots: FileHotspotSummary[];
  findings: UnifiedCoordinatorFinding[];
  rejectedFindings: UnifiedCoordinatorFinding[];
  agentStatuses: AgentRunStatus[];
  metrics: CoordinatorMetrics;
  warnings: string[];
  intelligenceMetrics: RepositoryIntelligenceResult['metrics'];
  qualityDiagnostics?: QualityDiagnostics;
}

export interface CoordinatorPrecomputedInputs {
  security?: SecurityScanReport;
  performance?: PerformanceScanReport;
  quality?: QualityScanReport;
  dependency?: DependencyScanReport;
}

export interface CoordinatorAnalysisOptions {
  intelligence?: RepositoryIntelligenceResult;
  files?: MemoryCodeFileInput[];
  rootDir?: string;
  rootLabel?: string;
  importSource?: 'github' | 'local' | 'workspace';
  signal?: AbortSignal;
  includeDocumentationAndFixtures?: boolean;
  dependencyOptions?: Pick<
    DependencyAnalysisOptions,
    'advisoryProvider' | 'advisorySnapshot' | 'allowNetworkAdvisoryLookup' | 'advisoryTimeoutMs' | 'requireLockfile' | 'nowMs'
  >;
  precomputed?: CoordinatorPrecomputedInputs;
  enabledAgents?: Partial<Record<CoordinatorAgentId, boolean>>;
}
