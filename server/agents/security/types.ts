import type { CodeFindingSeverity } from '../../../src/types/contracts.ts';
import type { MemoryCodeFileInput, RepositoryIntelligenceResult } from '../../intelligence/index.ts';

export type SecurityVulnerabilityCategory =
  | 'secrets'
  | 'sql_injection'
  | 'xss'
  | 'command_injection'
  | 'path_traversal'
  | 'unsafe_deserialization'
  | 'weak_cryptography'
  | 'insecure_tls'
  | 'code_execution'
  | 'insecure_upload'
  | 'missing_authentication';

export type SecurityDetectionMethod =
  | 'ast_taint_flow'
  | 'ast_pattern'
  | 'context_secret_scan'
  | 'deterministic_pattern';

export type TaintFlowStatus = 'confirmed_flow' | 'potential_flow' | 'unresolved_flow';

export interface TaintStep {
  filePath: string;
  line: number;
  column: number;
  symbol?: string | null;
  expression: string;
  kind: 'source' | 'assignment' | 'call_transfer' | 'transform' | 'sink' | 'sanitizer';
}

export interface SourceSinkTrace {
  status: TaintFlowStatus;
  category: SecurityVulnerabilityCategory;
  ruleId: string;
  source: TaintStep;
  sink: TaintStep;
  path: TaintStep[];
  crossFile: boolean;
  limitationNote?: string;
}

export interface SecurityRuleDefinition {
  ruleId: string;
  version: string;
  title: string;
  category: SecurityVulnerabilityCategory;
  description: string;
  applicableLanguages: string[];
  severity: CodeFindingSeverity;
  detectionMethod: SecurityDetectionMethod;
  requiredEvidence: string;
  baseConfidence: number;
  remediationGuidance: string;
  autoFixSupported: boolean;
}

export interface SecurityFinding {
  findingId: string;
  ruleId: string;
  ruleVersion: string;
  agentId: 'security';
  title: string;
  category: SecurityVulnerabilityCategory;
  severity: CodeFindingSeverity;
  confidence: number;
  filePath: string;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
  evidence: string;
  explanation: string;
  sourceSinkTrace?: SourceSinkTrace;
  remediationGuidance: string;
  repairEligible: boolean;
  detectionMethod: SecurityDetectionMethod;
}

export interface SecurityAnalysisOptions {
  intelligence?: RepositoryIntelligenceResult;
  files?: MemoryCodeFileInput[];
  rootDir?: string;
  rootLabel?: string;
  signal?: AbortSignal;
  includeDocumentationAndFixtures?: boolean;
}

export interface SecurityScanMetrics {
  totalFindings: number;
  bySeverity: Record<CodeFindingSeverity, number>;
  byCategory: Record<string, number>;
  confirmedFlows: number;
  potentialFlows: number;
  unresolvedFlows: number;
  durationMs: number;
}

export interface SecurityScanReport {
  agentId: 'security';
  engineVersion: string;
  externalLlmUsed: false;
  status: 'completed' | 'cancelled' | 'partial';
  findings: SecurityFinding[];
  unresolvedFlows: SourceSinkTrace[];
  rulesEvaluated: number;
  filesAnalyzed: number;
  filesSkippedOrFailed: number;
  warnings: string[];
  metrics: SecurityScanMetrics;
}
