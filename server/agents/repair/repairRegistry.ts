import type { UnifiedCoordinatorFinding } from '../coordinator/types.ts';
import { tryBuildAstRepair } from './astRepairEngine.ts';
import { tryBuildDependencyRepair } from './dependencyRepairEngine.ts';
import { DETERMINISTIC_REPAIR_STRATEGIES, REPAIR_STRATEGY_BY_ID } from './repairRules.ts';
import type { RepairPatchOperation, RepairStrategyDefinition } from './types.ts';

export { DETERMINISTIC_REPAIR_STRATEGIES, REPAIR_STRATEGY_BY_ID } from './repairRules.ts';

const RULE_TO_STRATEGIES = new Map<string, RepairStrategyDefinition[]>();
for (const strat of DETERMINISTIC_REPAIR_STRATEGIES) {
  for (const ruleId of strat.supportedRuleIds) {
    const list = RULE_TO_STRATEGIES.get(ruleId) ?? [];
    list.push(strat);
    RULE_TO_STRATEGIES.set(ruleId, list);
  }
}

export function findStrategiesForRule(ruleId: string): RepairStrategyDefinition[] {
  return RULE_TO_STRATEGIES.get(ruleId) ?? [];
}

export function buildDeterministicOperationsForFinding(params: {
  finding: UnifiedCoordinatorFinding;
  filePath: string;
  content: string;
  language: string;
}):
  | {
      supported: true;
      strategy: RepairStrategyDefinition;
      operations: RepairPatchOperation[];
      explanation: string;
    }
  | {
      supported: false;
      classification: 'unsupported_repair' | 'manual_review_required' | 'insufficient_evidence';
      reason: string;
    } {
  const { finding, filePath, content, language } = params;

  const candidateStrats = findStrategiesForRule(finding.ruleId);
  if (candidateStrats.length === 0) {
    return {
      supported: false,
      classification: 'unsupported_repair',
      reason: `No deterministic repair strategy registered for rule "${finding.ruleId}".`,
    };
  }

  if (finding.primaryAgent === 'dependency' || finding.ruleId.startsWith('DEP-')) {
    const depRes = tryBuildDependencyRepair({ finding, filePath, content });
    if (depRes.strategyId === null) {
      return {
        supported: false,
        classification: depRes.reason.startsWith('Insufficient')
          ? 'insufficient_evidence'
          : 'manual_review_required',
        reason: depRes.reason,
      };
    }
    const strategy = REPAIR_STRATEGY_BY_ID.get(depRes.strategyId)!;
    return {
      supported: true,
      strategy,
      operations: depRes.operations,
      explanation: depRes.explanation,
    };
  }

  const astRes = tryBuildAstRepair({ finding, filePath, content, language });
  if (astRes.strategyId === null) {
    return {
      supported: false,
      classification: astRes.reason.includes('Unsupported AST repair language')
        ? 'unsupported_repair'
        : 'manual_review_required',
      reason: astRes.reason,
    };
  }

  const strategy = REPAIR_STRATEGY_BY_ID.get(astRes.strategyId)!;
  return {
    supported: true,
    strategy,
    operations: astRes.operations,
    explanation: astRes.explanation,
  };
}
