import { detectLanguage, normalizePosixPath, parseRawAstProgram } from '../../intelligence/index.ts';
import type { UnifiedCoordinatorFinding } from '../coordinator/types.ts';
import {
  buildDeterministicOperationsForFinding,
  findStrategiesForRule,
} from './repairRegistry.ts';
import type {
  RepairCandidate,
  RepairPatchOperation,
  RepairStrategyDefinition,
} from './types.ts';

const MIN_CONFIDENCE_FOR_AUTO_REPAIR = 0.7;

export interface EvaluatedCandidateWithOps {
  candidate: RepairCandidate;
  strategy?: RepairStrategyDefinition;
  operations?: RepairPatchOperation[];
  planExplanation?: string;
}

export function evaluateFindingForDeterministicRepair(params: {
  finding: UnifiedCoordinatorFinding;
  filesByPath: ReadonlyMap<string, { path: string; content: string; language?: string; sha256: string }>;
  expectedHashes?: ReadonlyMap<string, string>;
}): EvaluatedCandidateWithOps {
  const { finding, filesByPath, expectedHashes } = params;

  const baseCandidate = {
    findingId: finding.findingId,
    originalAgent: finding.primaryAgent,
    originalRuleId: finding.ruleId,
    filePath: finding.filePath,
    startLine: finding.startLine,
    endLine: finding.endLine,
    severity: finding.severity,
    confidence: finding.confidence,
  };

  if (finding.verificationStatus === 'rejected') {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'insufficient_evidence',
        eligibilityExplanation: 'Finding was rejected during Phase 6 grounding verification.',
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  if (finding.confidence < MIN_CONFIDENCE_FOR_AUTO_REPAIR) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'insufficient_evidence',
        eligibilityExplanation: `Confidence (${finding.confidence}) is below automated repair threshold (${MIN_CONFIDENCE_FOR_AUTO_REPAIR}).`,
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  const ruleStrats = findStrategiesForRule(finding.ruleId);
  if (ruleStrats.length === 0) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'unsupported_repair',
        eligibilityExplanation: `Rule "${finding.ruleId}" does not have a deterministic repair transformation.`,
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  if (!finding.filePath) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'insufficient_evidence',
        eligibilityExplanation: 'Finding has no concrete target file path.',
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  const normPath = normalizePosixPath(finding.filePath);
  if (!normPath) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'insufficient_evidence',
        eligibilityExplanation: `Unsafe or invalid target file path "${finding.filePath}".`,
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  const fileObj = filesByPath.get(normPath);
  if (!fileObj) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'insufficient_evidence',
        eligibilityExplanation: `Target file "${normPath}" is absent from the repository snapshot.`,
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  // Reject if snapshot changed since coordinator scan
  const expectedHash = expectedHashes?.get(normPath);
  if (expectedHash && expectedHash !== fileObj.sha256) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'blocked_by_conflict',
        eligibilityExplanation: `Source file "${normPath}" has changed since coordinator scan (hash mismatch); re-run analysis before repairing.`,
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  const detected = detectLanguage(fileObj.path, fileObj.content);
  const language = fileObj.language || detected.language;

  if (finding.startLine !== null) {
    const lineCount = fileObj.content.split(/\r?\n/).length;
    if (finding.startLine < 1 || finding.startLine > lineCount || (finding.endLine !== null && finding.endLine > lineCount)) {
      return {
        candidate: {
          ...baseCandidate,
          strategyId: null,
          eligibility: 'insufficient_evidence',
          eligibilityExplanation: `Finding line range (${finding.startLine}-${finding.endLine ?? finding.startLine}) is invalid for ${normPath} (${lineCount} lines).`,
          preconditions: [],
          expectedPostconditions: [],
          estimatedRisk: 'manual_only',
          humanApprovalRequired: true,
        },
      };
    }
  }

  if (
    (language === 'typescript' || language === 'tsx' || language === 'javascript' || language === 'jsx') &&
    parseRawAstProgram(language, fileObj.content, fileObj.path).syntaxErrors.length > 0
  ) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: 'manual_review_required',
        eligibilityExplanation: `Parse failed on "${normPath}"; syntax errors prevent deterministic AST repair.`,
        preconditions: [],
        expectedPostconditions: [],
        estimatedRisk: 'manual_only',
        humanApprovalRequired: true,
      },
    };
  }

  const built = buildDeterministicOperationsForFinding({
    finding,
    filePath: normPath,
    content: fileObj.content,
    language,
  });

  if (!built.supported) {
    return {
      candidate: {
        ...baseCandidate,
        strategyId: null,
        eligibility: built.classification,
        eligibilityExplanation: built.reason,
        preconditions: ruleStrats[0].preconditions,
        expectedPostconditions: ruleStrats[0].postconditions,
        estimatedRisk: ruleStrats[0].riskLevel,
        humanApprovalRequired: true,
      },
    };
  }

  return {
    candidate: {
      ...baseCandidate,
      strategyId: built.strategy.strategyId,
      eligibility: 'auto_repair_eligible',
      eligibilityExplanation: built.explanation,
      preconditions: built.strategy.preconditions,
      expectedPostconditions: built.strategy.postconditions,
      estimatedRisk: built.strategy.riskLevel,
      humanApprovalRequired: built.strategy.requiresHumanApproval,
    },
    strategy: built.strategy,
    operations: built.operations,
    planExplanation: built.explanation,
  };
}
