import type { CoordinatedDeterministicReport, CoordinatorAgentId, CoordinatorSeverity } from '../coordinator/types.ts';

export type RepairEligibilityClassification =
  | 'auto_repair_eligible'
  | 'manual_review_required'
  | 'unsupported_repair'
  | 'blocked_by_dependency'
  | 'blocked_by_conflict'
  | 'insufficient_evidence';

export type RepairLifecycleStatus =
  | 'eligible'
  | 'ineligible'
  | 'planned'
  | 'blocked'
  | 'conflict'
  | 'applied_to_repair_workspace'
  | 'validation_failed'
  | 'verification_failed'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected';

export type RepairStrategyRisk = 'low' | 'medium' | 'high' | 'manual_only';

export interface RepairPatchOperation {
  opId: string;
  filePath: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  originalText: string;
  originalTextSha256: string;
  replacementText: string;
  astNodeType?: string;
}

export interface RepairStrategyDefinition {
  strategyId: string;
  version: string;
  name: string;
  supportedRuleIds: string[];
  supportedLanguages: string[];
  riskLevel: RepairStrategyRisk;
  requiresHumanApproval: boolean;
  preconditions: string[];
  postconditions: string[];
  validationSteps: string[];
  limitations: string[];
}

export interface RepairCandidate {
  findingId: string;
  originalAgent: CoordinatorAgentId;
  originalRuleId: string;
  filePath: string | null;
  startLine: number | null;
  endLine: number | null;
  severity: CoordinatorSeverity;
  confidence: number;
  strategyId: string | null;
  eligibility: RepairEligibilityClassification;
  eligibilityExplanation: string;
  preconditions: string[];
  expectedPostconditions: string[];
  estimatedRisk: RepairStrategyRisk;
  humanApprovalRequired: boolean;
}

export interface RepairConflictDetail {
  conflictId: string;
  filePath: string;
  reason: 'overlapping_range' | 'duplicate_transformation' | 'same_ast_node';
  conflictingPlanIds: string[];
  conflictingFindingIds: string[];
  conflictingStrategyIds: string[];
  overlapStartLine: number;
  overlapEndLine: number;
}

export interface RepairPlan {
  repairId: string;
  sourceFindingIds: string[];
  targetFile: string;
  originalFileHash: string;
  expectedModifiedFileHash: string;
  repairStrategyId: string;
  strategyName: string;
  explanation: string;
  operations: RepairPatchOperation[];
  preconditionChecks: string[];
  postconditionChecks: string[];
  dependsOnRepairIds: string[];
  conflictsWithRepairIds: string[];
  status: RepairLifecycleStatus;
  estimatedRisk: RepairStrategyRisk;
  humanApprovalRequired: boolean;
}

export interface RepairPlanBatch {
  engineVersion: string;
  externalLlmUsed: false;
  workspaceId: string;
  snapshotCreatedAt: string;
  sourceFileHashes: Record<string, string>;
  candidates: RepairCandidate[];
  plans: RepairPlan[];
  conflicts: RepairConflictDetail[];
  executionOrder: string[];
  summary: {
    totalFindings: number;
    eligibleCount: number;
    plannedCount: number;
    conflictCount: number;
    manualReviewCount: number;
    unsupportedCount: number;
    blockedCount: number;
  };
}

export interface PatchValidationReport {
  preChecksPassed: boolean;
  postChecksPassed: boolean;
  syntaxValid: boolean;
  postconditionPassed: boolean;
  checks: string[];
  errors: string[];
  warnings: string[];
}

export interface RepairExecutionLogEntry {
  timestamp: string;
  repairId: string;
  filePath: string;
  action: 'planned' | 'validated' | 'applied' | 'rolled_back' | 'reverted' | 'rejected';
  detail: string;
}

export interface RepairResult {
  repairId: string;
  findingIds: string[];
  filePath: string;
  strategyId: string;
  status: RepairLifecycleStatus;
  appliedOperations: RepairPatchOperation[];
  beforeHash: string;
  afterHash: string | null;
  validation: PatchValidationReport;
  preconditions: string[];
  postconditions: string[];
  failureReason?: string;
  reversible: boolean;
  approvalStatus: 'awaiting_approval' | 'approved' | 'rejected';
  executionLog: RepairExecutionLogEntry[];
}

export interface RepairWorkspaceFile {
  path: string;
  content: string;
  sha256: string;
  language: string;
}

export interface RepairWorkspaceState {
  workspaceId: string;
  ownerUserId: string;
  createdAt: string;
  updatedAt: string;
  originalFiles: Record<string, RepairWorkspaceFile>;
  repairedFiles: Record<string, RepairWorkspaceFile>;
  appliedRepairs: Record<string, RepairResult>;
  executionHistory: RepairExecutionLogEntry[];
}

export interface DeterministicRepairPlanRequest {
  coordinatorReport: CoordinatedDeterministicReport;
  files: Array<{ path: string; content: string; language?: string }>;
  workspaceId?: string;
  signal?: AbortSignal;
}

export interface DeterministicRepairApplyRequest {
  workspaceId: string;
  ownerUserId: string;
  planBatch: RepairPlanBatch;
  approvedRepairIds: string[];
  explicitApproval: boolean;
  originalFiles: Array<{ path: string; content: string; language?: string }>;
  signal?: AbortSignal;
}

export interface DeterministicRepairApplyResponse {
  externalLlmUsed: false;
  workspaceId: string;
  status: 'applied' | 'partial' | 'blocked' | 'rolled_back';
  results: RepairResult[];
  repairedFiles: Record<string, RepairWorkspaceFile>;
  originalFiles: Record<string, RepairWorkspaceFile>;
  executionLog: RepairExecutionLogEntry[];
  warnings: string[];
}
