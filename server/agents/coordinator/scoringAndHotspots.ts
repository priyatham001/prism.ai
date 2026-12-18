import type {
  CodeFinding,
  CodeFindingAgent,
  CodeFindingSeverity,
  FindingVerificationStatus,
} from '../../../src/types/contracts.ts';
import type {
  AgentRunStatus,
  CoordinatorAgentId,
  CoordinatorPriorityAction,
  CoordinatorSeverity,
  DimensionHealthScores,
  FileHotspotSummary,
  UnifiedCoordinatorFinding,
} from './types.ts';

const SEVERITY_WEIGHT: Record<CoordinatorSeverity, number> = {
  critical: 24,
  high: 14,
  medium: 6,
  low: 2,
  informational: 0,
};

const SEVERITY_RANK: Record<CoordinatorSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

export function computeDimensionHealthScores(
  findings: UnifiedCoordinatorFinding[],
  agentStatuses: AgentRunStatus[],
): DimensionHealthScores {
  const computeForAgent = (agent: CoordinatorAgentId): number => {
    const status = agentStatuses.find((s) => s.agentId === agent);
    if (status && (status.status === 'failed' || status.status === 'cancelled')) {
      return 0;
    }
    let deduction = 0;
    for (const f of findings) {
      if (f.primaryAgent === agent || f.contributingAgents.includes(agent)) {
        const confFactor = f.verificationStatus === 'confirmed' ? 1 : f.verificationStatus === 'likely' ? 0.85 : 0.6;
        deduction += SEVERITY_WEIGHT[f.severity] * confFactor;
      }
    }
    return Math.max(5, Math.min(100, Math.round(100 - deduction)));
  };

  const securityScore = computeForAgent('security');
  const performanceScore = computeForAgent('performance');
  const qualityScore = computeForAgent('quality');
  const dependencyScore = computeForAgent('dependency');

  const overallHealthScore = Math.round(
    securityScore * 0.35 +
      dependencyScore * 0.25 +
      performanceScore * 0.2 +
      qualityScore * 0.2,
  );

  return {
    overallHealthScore: findings.length === 0 ? 100 : overallHealthScore,
    securityScore: findings.some((f) => f.contributingAgents.includes('security')) ? securityScore : 100,
    performanceScore: findings.some((f) => f.contributingAgents.includes('performance')) ? performanceScore : 100,
    qualityScore: findings.some((f) => f.contributingAgents.includes('quality')) ? qualityScore : 100,
    dependencyScore: findings.some((f) => f.contributingAgents.includes('dependency')) ? dependencyScore : 100,
  };
}

export function computeHotspots(findings: UnifiedCoordinatorFinding[]): FileHotspotSummary[] {
  const byFile = new Map<string, UnifiedCoordinatorFinding[]>();
  for (const f of findings) {
    if (!f.filePath) continue;
    const list = byFile.get(f.filePath) ?? [];
    list.push(f);
    byFile.set(f.filePath, list);
  }

  const summaries: FileHotspotSummary[] = [];
  for (const [filePath, list] of byFile.entries()) {
    const agentSet = new Set<CoordinatorAgentId>();
    const ruleSet = new Set<string>();
    let highest: CoordinatorSeverity = 'informational';
    let riskScore = 0;

    for (const f of list) {
      for (const a of f.contributingAgents) agentSet.add(a);
      ruleSet.add(f.ruleId);
      if (SEVERITY_RANK[f.severity] < SEVERITY_RANK[highest]) highest = f.severity;
      riskScore += SEVERITY_WEIGHT[f.severity];
    }

    // Cross-agent convergence bonus reflects compounded security + performance/quality risk
    if (agentSet.size >= 2) {
      riskScore += (agentSet.size - 1) * 8;
    }

    summaries.push({
      filePath,
      totalFindings: list.length,
      contributingAgents: Array.from(agentSet).sort() as CoordinatorAgentId[],
      highestSeverity: highest,
      riskScore,
      topRuleIds: Array.from(ruleSet).slice(0, 5),
    });
  }

  return summaries
    .sort((a, b) => b.riskScore - a.riskScore || a.filePath.localeCompare(b.filePath))
    .slice(0, 15);
}

export function computeOverallSeverityAndConfidence(
  findings: UnifiedCoordinatorFinding[],
): { overallSeverity: CoordinatorSeverity | 'none'; overallConfidence: number } {
  if (findings.length === 0) {
    return { overallSeverity: 'none', overallConfidence: 1 };
  }
  let bestSev: CoordinatorSeverity = 'informational';
  let sumConf = 0;
  for (const f of findings) {
    if (SEVERITY_RANK[f.severity] < SEVERITY_RANK[bestSev]) bestSev = f.severity;
    sumConf += f.confidence;
  }
  return {
    overallSeverity: bestSev,
    overallConfidence: Math.round((sumConf / findings.length) * 100) / 100,
  };
}

export function buildPriorityActions(
  findings: UnifiedCoordinatorFinding[],
  hotspots: FileHotspotSummary[],
): CoordinatorPriorityAction[] {
  const actions: CoordinatorPriorityAction[] = [];
  const topFindings = findings
    .filter((f) => f.severity !== 'informational')
    .slice(0, 5);

  topFindings.forEach((f, idx) => {
    actions.push({
      rank: idx + 1,
      title: f.title,
      primaryAgent: f.primaryAgent,
      severity: f.severity,
      filePath: f.filePath,
      startLine: f.startLine,
      rationale: `${f.remediationGuidance}${f.corroborationCount > 1 ? ` [Corroborated by ${f.contributingAgents.join(' + ')}]` : ''}`,
    });
  });

  if (actions.length === 0 && hotspots[0]) {
    const hs = hotspots[0];
    actions.push({
      rank: 1,
      title: `Review informational findings in ${hs.filePath}`,
      primaryAgent: hs.contributingAgents[0] || 'quality',
      severity: hs.highestSeverity,
      filePath: hs.filePath,
      startLine: 1,
      rationale: `${hs.totalFindings} observation(s) recorded across ${hs.contributingAgents.join(', ')}.`,
    });
  }

  return actions;
}

export function buildDeterministicSummary(params: {
  findings: UnifiedCoordinatorFinding[];
  rejectedCount: number;
  deduplicatedCount: number;
  agentStatuses: AgentRunStatus[];
  hotspots: FileHotspotSummary[];
  scores: DimensionHealthScores;
}): string {
  const activeAgents = params.agentStatuses.filter((a) => a.status === 'completed' || a.status === 'partial');
  const failedAgents = params.agentStatuses.filter((a) => a.status === 'failed');

  if (params.findings.length === 0 && failedAgents.length === 0) {
    return `All ${activeAgents.length} deterministic specialist agents completed with 0 verified findings across the inspected workspace (overall health score ${params.scores.overallHealthScore}/100).`;
  }

  const critHigh = params.findings.filter((f) => f.severity === 'critical' || f.severity === 'high').length;
  const hotspotNote =
    params.hotspots.length > 0
      ? ` Highest-risk file: ${params.hotspots[0].filePath} (${params.hotspots[0].totalFindings} findings across ${params.hotspots[0].contributingAgents.join('+')}).`
      : '';
  const failureNote =
    failedAgents.length > 0
      ? ` Degraded agents: ${failedAgents.map((f) => f.agentId).join(', ')}.`
      : '';
  const rejectedNote =
    params.rejectedCount > 0
      ? ` Rejected ${params.rejectedCount} unverified/out-of-bounds finding(s).`
      : '';

  return `Consolidated ${params.findings.length} verified finding(s) (${critHigh} critical/high, ${params.deduplicatedCount} duplicate/overlapping merged) with overall health score ${params.scores.overallHealthScore}/100.${hotspotNote}${rejectedNote}${failureNote}`;
}

import { DETERMINISTIC_REPAIR_STRATEGIES } from '../repair/repairRules.ts';

const REGISTERED_DETERMINISTIC_REPAIR_RULES = new Set<string>(
  DETERMINISTIC_REPAIR_STRATEGIES.flatMap((s) => s.supportedRuleIds),
);

export function toLegacyCodeFindings(
  findings: UnifiedCoordinatorFinding[],
): CodeFinding[] {
  const toAgent = (a: CoordinatorAgentId): CodeFindingAgent =>
    a === 'dependency' ? 'dependencies' : a;

  const toSeverity = (s: CoordinatorSeverity): CodeFindingSeverity =>
    s === 'informational' ? 'low' : s;

  const toVerification = (v: UnifiedCoordinatorFinding['verificationStatus']): FindingVerificationStatus => {
    if (v === 'confirmed') return 'confirmed';
    if (v === 'likely') return 'likely';
    if (v === 'rejected') return 'false_positive';
    return 'needs_human_verification';
  };

  return findings.map((f) => {
    const hasRegisteredRepair = REGISTERED_DETERMINISTIC_REPAIR_RULES.has(f.ruleId);
    const isAutoFixable = f.repairEligible && !f.manualReviewRequired && hasRegisteredRepair;
    return {
      id: f.findingId,
      agent: toAgent(f.primaryAgent),
      tool: `PRISM Deterministic ${f.primaryAgent.charAt(0).toUpperCase() + f.primaryAgent.slice(1)} Engine`,
      ruleId: f.ruleId,
      category: f.category,
      title: f.title,
      description: f.explanation,
      severity: toSeverity(f.severity),
      confidence: f.confidence >= 0.85 ? 'high' : f.confidence >= 0.6 ? 'medium' : 'low',
      confidenceScore: f.confidence,
      filePath: f.filePath || 'workspace',
      startLine: f.startLine ?? 1,
      endLine: f.endLine ?? (f.startLine ?? 1),
      ...(typeof f.startColumn === 'number' ? { startColumn: f.startColumn } : {}),
      ...(typeof f.endColumn === 'number' ? { endColumn: f.endColumn } : {}),
      isChangedLine: f.isChangedLine,
      snippet: f.evidence,
      evidence: f.evidence,
      explanation: f.explanation,
      impact: f.verificationNote,
      recommendation: f.remediationGuidance,
      source: f.contributingAgents.join(' + '),
      verificationStatus: toVerification(f.verificationStatus),
      contributingAgents: f.contributingAgents.map(toAgent),
      mergedFindingIds: f.mergedFindingIds,
      repairEligibility: isAutoFixable ? 'auto_fixable' : 'manual_review',
      repairEligibilityReason: isAutoFixable
        ? 'Bounded deterministic transformation candidate.'
        : f.manualReviewRequired || !f.repairEligible
          ? 'Requires human review or manual refactoring/dependency alignment.'
          : `No safe automatic repair strategy is registered for ${f.ruleId}; manual intervention required.`,
      ...(f.packageName ? { packageName: f.packageName } : {}),
      ...(f.installedVersion ? { installedVersion: f.installedVersion } : {}),
      ...(f.declaredConstraint ? { declaredConstraint: f.declaredConstraint } : {}),
      ...(f.affectedRange ? { affectedRange: f.affectedRange } : {}),
      ...(f.fixedVersion ? { fixedVersion: f.fixedVersion } : {}),
      ...(f.advisoryId ? { advisoryId: f.advisoryId } : {}),
      ...(f.advisorySource ? { advisorySource: f.advisorySource } : {}),
      ...(f.advisoryUrl ? { advisoryUrl: f.advisoryUrl } : {}),
      ...(f.cveIds ? { cveIds: f.cveIds } : {}),
      ...(f.cweIds ? { cweIds: f.cweIds } : {}),
      ...(typeof f.cvssScore === 'number' ? { cvssScore: f.cvssScore } : {}),
      ...(f.cvssVersion ? { cvssVersion: f.cvssVersion } : {}),
      ...(f.cvssVector ? { cvssVector: f.cvssVector } : {}),
      ...(f.dependencyPath ? { dependencyPath: f.dependencyPath } : {}),
      ...(f.lockfilePath ? { lockfilePath: f.lockfilePath } : {}),
    };
  });
}
