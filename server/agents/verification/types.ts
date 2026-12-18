import type { CoordinatedDeterministicReport, CoordinatorAgentId, CoordinatorSeverity } from '../coordinator/types.ts';
import type { DependencyAnalysisOptions } from '../dependency/types.ts';
import type { RepairPlanBatch, RepairResult, RepairWorkspaceFile } from '../repair/types.ts';
export type { RepairPlanBatch, RepairResult, RepairWorkspaceFile };

export type VerificationVerdict =
  | 'verified'
  | 'partially_verified'
  | 'failed'
  | 'inconclusive'
  | 'blocked';

export type OriginalFindingResolution =
  | 'resolved'
  | 'still_present'
  | 'partially_resolved'
  | 'inconclusive'
  | 'not_reproducible';

export type RepairedFindingClassification =
  | 'pre_existing'
  | 'remaining_original'
  | 'new_regression'
  | 'related_to_repair'
  | 'unrelated_new_finding';

export type VerificationScope = 'full' | 'security' | 'performance' | 'quality' | 'dependency' | 'changed_files';

export interface VerificationRuleDefinition {
  ruleId: string;
  version: string;
  domain: CoordinatorAgentId | 'integrity' | 'regression' | 'syntax' | 'tests';
  targetFindingRuleIds: string[];
  description: string;
  requiredChecks: string[];
}

export interface VerificationRequest {
  verificationId?: string;
  originalWorkspaceId: string;
  repairedWorkspaceId: string;
  ownerUserId: string;
  requestOwnerUserId?: string;
  coordinatorReportId?: string;
  baselineCoordinatorReport?: CoordinatedDeterministicReport;
  repairPlanBatch: RepairPlanBatch;
  repairResults: RepairResult[];
  approvedRepairIds: string[];
  originalFiles: Array<{ path: string; content: string; language?: string }>;
  repairedFiles: Array<{ path: string; content: string; language?: string }>;
  originalRootDir?: string;
  repairedRootDir?: string;
  scope?: VerificationScope;
  executeTests?: boolean;
  isolatedTestFiles?: string[];
  testTimeoutMs?: number;
  maxTestOutputBytes?: number;
  requestedTestCommand?: string;
  dependencyOptions?: Pick<
    DependencyAnalysisOptions,
    'advisoryProvider' | 'advisorySnapshot' | 'allowNetworkAdvisoryLookup' | 'advisoryTimeoutMs' | 'nowMs'
  >;
  requestedAt?: string;
  signal?: AbortSignal;
}

export interface SnapshotFileDiff {
  filePath: string;
  status: 'unchanged' | 'modified' | 'added' | 'deleted';
  originalHash: string | null;
  repairedHash: string | null;
  expectedByApprovedRepair: boolean;
  associatedRepairIds: string[];
  unexpectedChange: boolean;
  note: string;
}

export interface SnapshotComparisonResult {
  valid: boolean;
  boundaryErrors: string[];
  filesExamined: number;
  modifiedFiles: string[];
  addedFiles: string[];
  deletedFiles: string[];
  unexpectedModifiedFiles: string[];
  unexpectedAddedFiles: string[];
  unexpectedDeletedFiles: string[];
  approvedRepairsWithoutFileChange: string[];
  diffs: SnapshotFileDiff[];
}

export interface PatchIntegrityIssue {
  repairId: string;
  filePath: string;
  code:
    | 'OWNER_MISMATCH'
    | 'MISSING_PLAN'
    | 'UNAPPROVED_REPAIR'
    | 'BEFORE_HASH_MISMATCH'
    | 'AFTER_HASH_MISMATCH'
    | 'UNEXPECTED_FILE_CHANGE'
    | 'FINDING_MAPPING_MISMATCH';
  message: string;
}

export interface PatchIntegrityResult {
  passed: boolean;
  ownershipValid: boolean;
  trustedPhase7Metadata: false;
  issues: PatchIntegrityIssue[];
  verifiedRepairCount: number;
}

export interface FindingComparisonItem {
  originalFindingId: string;
  ruleId: string;
  agent: CoordinatorAgentId;
  filePath: string | null;
  originalLine: number | null;
  repairedLine: number | null;
  fingerprint: string;
  resolution: OriginalFindingResolution;
  reason: string;
  matchedRepairedFindingId?: string;
}

export interface VerificationFinding {
  findingId: string;
  agentName: CoordinatorAgentId;
  ruleId: string;
  filePath: string | null;
  startLine: number | null;
  endLine: number | null;
  severity: CoordinatorSeverity;
  confidence: number;
  evidence: string;
  findingStatus: 'open' | 'resolved' | 'inconclusive';
  classification: RepairedFindingClassification;
  relatedRepairIds: string[];
  relatedOriginalFindingIds: string[];
}

export interface DomainCheckResult {
  checked: boolean;
  passed: boolean;
  inconclusive: boolean;
  evidence: string[];
  warnings: string[];
  errors: string[];
}

export interface SyntaxCheckFileResult {
  filePath: string;
  language: string;
  supported: boolean;
  valid: boolean;
  errors: string[];
}

export interface IsolatedTestRunRecord {
  executed: boolean;
  executionStatus: 'passed' | 'failed' | 'timed_out' | 'blocked' | 'not_requested' | 'execution_error';
  command: string;
  exitCode: number | null;
  durationMs: number;
  outputTruncated: boolean;
  stdoutPreview: string;
  stderrPreview: string;
  blockedReason?: string;
}

export interface TestExecutionSummary {
  requested: boolean;
  baselineRun?: IsolatedTestRunRecord;
  repairedRun?: IsolatedTestRunRecord;
  newlyPassing: boolean;
  stillFailing: boolean;
  newlyFailing: boolean;
  summary: string;
}

export interface RepairVerificationItemResult {
  repairId: string;
  originalFindingIds: string[];
  repairStrategyId: string;
  filePath: string;
  originalFileHash: string | null;
  repairedFileHash: string | null;
  findingComparisons: FindingComparisonItem[];
  syntaxValidation: SyntaxCheckFileResult | null;
  securityCheck: DomainCheckResult;
  performanceCheck: DomainCheckResult;
  qualityCheck: DomainCheckResult;
  dependencyCheck: DomainCheckResult;
  regressions: VerificationFinding[];
  testSummary: TestExecutionSummary;
  evidenceReferences: string[];
  verdict: VerificationVerdict;
  explanation: string;
  limitations: string[];
}

export interface VerificationReport {
  verificationId: string;
  engineVersion: string;
  verdictRuleVersion: string;
  externalLlmUsed: false;
  readOnlyVerified: boolean;
  status: 'completed' | 'blocked' | 'cancelled' | 'partial';
  overallVerdict: VerificationVerdict;
  repositoryId: string;
  originalWorkspaceId: string;
  repairedWorkspaceId: string;
  repairPlanId: string;
  createdAt: string;
  totalRepairsExamined: number;
  verifiedRepairs: number;
  partiallyVerifiedRepairs: number;
  failedRepairs: number;
  inconclusiveRepairs: number;
  blockedRepairs: number;
  regressionsDetected: number;
  findingsResolved: number;
  findingsRemaining: number;
  newFindingsIntroduced: number;
  snapshotComparison: SnapshotComparisonResult;
  patchIntegrity: PatchIntegrityResult;
  repairVerifications: RepairVerificationItemResult[];
  repairedFindingsClassified: VerificationFinding[];
  syntaxResults: SyntaxCheckFileResult[];
  testResults: TestExecutionSummary;
  perAgentSummaries: Record<
    CoordinatorAgentId,
    {
      originalCount: number;
      repairedCount: number;
      resolvedCount: number;
      remainingCount: number;
      newRegressionCount: number;
    }
  >;
  limitations: string[];
  warnings: string[];
  durationMs: number;
}

export interface NormalizedWorkspaceMap {
  filesByPath: Map<string, RepairWorkspaceFile>;
  hashesByPath: Map<string, string>;
  boundaryErrors: string[];
}
