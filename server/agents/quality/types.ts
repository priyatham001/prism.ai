import type { MemoryCodeFileInput, RepositoryIntelligenceResult } from '../../intelligence/index.ts';

export type QualitySeverity = 'critical' | 'high' | 'medium' | 'low' | 'informational';

export type QualityCategory =
  | 'error_handling'
  | 'complexity_nesting'
  | 'modularity_coupling'
  | 'duplication'
  | 'type_safety'
  | 'dead_code'
  | 'maintainability'
  | 'debug_debt'
  | 'naming_conventions';

export type QualityDetectionMethod =
  | 'ast_structural'
  | 'ast_complexity'
  | 'ast_duplication'
  | 'ast_type_analysis'
  | 'graph_coupling'
  | 'deterministic_pattern';

export type QualityRepairRisk = 'low' | 'medium' | 'high' | 'manual_only';

export interface QualityRuleDefinition {
  ruleId: string;
  version: string;
  title: string;
  category: QualityCategory;
  description: string;
  applicableLanguages: string[];
  severity: QualitySeverity;
  detectionMethod: QualityDetectionMethod;
  requiredEvidence: string;
  baseConfidence: number;
  explanation: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: QualityRepairRisk;
  suggestedRefactoring: string;
}

export interface QualityFinding {
  findingId: string;
  ruleId: string;
  ruleVersion: string;
  agentId: 'quality';
  title: string;
  category: QualityCategory;
  severity: QualitySeverity;
  confidence: number;
  filePath: string;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
  evidence: string;
  explanation: string;
  maintainabilityImpact: string;
  suggestedRefactoring: string;
  remediationGuidance: string;
  repairEligible: boolean;
  repairRisk: QualityRepairRisk;
  detectionMethod: QualityDetectionMethod;
  manualReviewRequired: boolean;
  analysisLimitations: string;
  relatedFiles?: string[];
  measuredMetrics?: Record<string, number>;
}

export interface FunctionQualityProfile {
  filePath: string;
  functionName: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  parameterCount: number;
  cyclomaticComplexity: number;
  maxNestingDepth: number;
  explicitAnyCount: number;
}

export interface ModuleCouplingProfile {
  filePath: string;
  afferentCoupling: number;
  efferentCoupling: number;
  inCircularCycle: boolean;
  cyclePath?: string[];
  deadLocalFunctions: string[];
}

export interface QualityAnalysisOptions {
  intelligence?: RepositoryIntelligenceResult;
  files?: MemoryCodeFileInput[];
  rootDir?: string;
  rootLabel?: string;
  importSource?: 'github' | 'local' | 'workspace';
  signal?: AbortSignal;
}

export interface QualityDiagnostics {
  importSource: 'github' | 'local' | 'workspace';
  discoveredFiles: number;
  eligibleSourceFiles: number;
  supportedLanguageCounts: Record<string, number>;
  filesParsedAst: number;
  filesFallbackAnalyzed: number;
  filesSkipped: number;
  skippedReasons: Array<{ filePath: string; reason: string }>;
  syntaxErrorsCount: number;
  executionStatus: 'completed' | 'partial' | 'cancelled' | 'failed';
  findingsGenerated: number;
  failureReason?: string;
}

export interface QualityScanMetrics {
  totalFindings: number;
  bySeverity: Record<QualitySeverity, number>;
  byCategory: Record<string, number>;
  functionsProfiled: number;
  averageCyclomaticComplexity: number;
  maxCyclomaticComplexity: number;
  duplicateClustersFound: number;
  circularDependencyCount: number;
  deadLocalFunctionCount: number;
  explicitAnyTotal: number;
  durationMs: number;
}

export interface QualityScanReport {
  agentId: 'quality';
  engineVersion: string;
  externalLlmUsed: false;
  status: 'completed' | 'cancelled' | 'partial';
  findings: QualityFinding[];
  functionMetrics: FunctionQualityProfile[];
  moduleProfiles: ModuleCouplingProfile[];
  rulesEvaluated: number;
  filesAnalyzed: number;
  filesSkippedOrFailed: number;
  warnings: string[];
  metrics: QualityScanMetrics;
  diagnostics?: QualityDiagnostics;
}
