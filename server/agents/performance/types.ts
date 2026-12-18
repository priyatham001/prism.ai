import type { MemoryCodeFileInput, RepositoryIntelligenceResult } from '../../intelligence/index.ts';

export type PerformanceSeverity = 'critical' | 'high' | 'medium' | 'low' | 'informational';

export type PerformanceCategory =
  | 'complexity'
  | 'loop_inefficiency'
  | 'n_plus_one'
  | 'repeated_io'
  | 'async_waterfall'
  | 'array_operation'
  | 'blocking_io'
  | 'memory_resource'
  | 'string_object'
  | 'recursion';

export type PerformanceDetectionMethod =
  | 'ast_complexity'
  | 'ast_call_graph'
  | 'ast_data_dependency'
  | 'ast_pattern'
  | 'deterministic_pattern';

export type ComplexityCertainty =
  | 'confirmed_structural'
  | 'estimated'
  | 'potential'
  | 'unknown';

export type RepairRisk = 'low' | 'medium' | 'high' | 'manual_only';

export interface ComplexityAssessment {
  bigO: string;
  certainty: ComplexityCertainty;
  loopDepth: number;
  fixedBoundOnly: boolean;
  sequentialLoops: number;
  hasHalvingStep: boolean;
  recursive: boolean;
  recursiveBranchingFactor: number;
  hasIdentifiableBaseCase: boolean;
  details: string;
}

export interface PerformanceRuleDefinition {
  ruleId: string;
  version: string;
  title: string;
  category: PerformanceCategory;
  description: string;
  applicableLanguages: string[];
  severity: PerformanceSeverity;
  detectionMethod: PerformanceDetectionMethod;
  requiredEvidence: string;
  baseConfidence: number;
  explanation: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: RepairRisk;
  suggestedTransformation: string;
}

export interface PerformanceFinding {
  findingId: string;
  ruleId: string;
  ruleVersion: string;
  agentId: 'performance';
  title: string;
  category: PerformanceCategory;
  severity: PerformanceSeverity;
  confidence: number;
  filePath: string;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
  evidence: string;
  explanation: string;
  estimatedComplexity?: ComplexityAssessment;
  detectionMethod: PerformanceDetectionMethod;
  performanceImpact: string;
  suggestedOptimization: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: RepairRisk;
  suggestedTransformation: string;
  manualReviewRequired: boolean;
  analysisLimitations: string;
  crossFileCallChain?: string[];
}

export interface FunctionComplexityProfile {
  filePath: string;
  functionName: string;
  startLine: number;
  endLine: number;
  complexity: ComplexityAssessment;
}

export interface UnresolvedLoopCall {
  filePath: string;
  caller: string;
  callee: string;
  line: number;
  note: string;
}

export interface PerformanceAnalysisOptions {
  intelligence?: RepositoryIntelligenceResult;
  files?: MemoryCodeFileInput[];
  rootDir?: string;
  rootLabel?: string;
  signal?: AbortSignal;
}

export interface PerformanceScanMetrics {
  totalFindings: number;
  bySeverity: Record<PerformanceSeverity, number>;
  byCategory: Record<string, number>;
  functionsProfiled: number;
  crossFileFindings: number;
  unresolvedLoopCalls: number;
  durationMs: number;
}

export interface PerformanceScanReport {
  agentId: 'performance';
  engineVersion: string;
  externalLlmUsed: false;
  status: 'completed' | 'cancelled' | 'partial';
  findings: PerformanceFinding[];
  functionComplexities: FunctionComplexityProfile[];
  unresolvedLoopCalls: UnresolvedLoopCall[];
  rulesEvaluated: number;
  filesAnalyzed: number;
  filesSkippedOrFailed: number;
  warnings: string[];
  metrics: PerformanceScanMetrics;
}
