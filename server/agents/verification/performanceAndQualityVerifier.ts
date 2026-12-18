import { parseRawAstProgram, type AstNode } from '../../intelligence/index.ts';
import type { PerformanceScanReport } from '../performance/types.ts';
import type { QualityScanReport } from '../quality/types.ts';
import type { DomainCheckResult, FindingComparisonItem, VerificationFinding } from './types.ts';

function walkAst(root: AstNode, visitor: (node: AstNode) => void): void {
  const skip = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments']);
  function step(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const ch of n) step(ch);
      return;
    }
    const ast = n as AstNode;
    visitor(ast);
    for (const [k, v] of Object.entries(ast)) {
      if (skip.has(k) || !v || typeof v !== 'object') continue;
      step(v);
    }
  }
  step(root);
}

const BIG_O_RANK: Record<string, number> = {
  'O(1)': 1,
  'O(log n)': 2,
  'O(n)': 3,
  'O(n^2)': 4,
  'O(n^3)': 5,
  'O(2^n)': 6,
};

export function verifyPerformanceForRepair(params: {
  filePath: string;
  baselinePerf: PerformanceScanReport | null;
  repairedPerf: PerformanceScanReport | null;
  comparisonsForFile: FindingComparisonItem[];
  regressionsForFile: VerificationFinding[];
}): DomainCheckResult {
  const evidence: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!params.repairedPerf) {
    return {
      checked: false,
      passed: false,
      inconclusive: true,
      evidence,
      warnings: ['Independent Performance Agent report unavailable during verification.'],
      errors: [],
    };
  }

  const perfComps = params.comparisonsForFile.filter((c) => c.agent === 'performance');
  const unresolved = perfComps.filter(
    (c) => c.resolution === 'still_present' || c.resolution === 'partially_resolved',
  );
  if (unresolved.length > 0) {
    errors.push(`Performance issue(s) remain present: ${unresolved.map((u) => u.ruleId).join(', ')}.`);
  }

  const perfRegressions = params.regressionsForFile.filter((r) => r.agentName === 'performance');
  if (perfRegressions.length > 0) {
    errors.push(
      `Repair introduced new performance regression(s): ${perfRegressions.map((r) => r.ruleId).join(', ')}.`,
    );
  }

  // Compare structural Big-O complexity between baseline and repaired functions in filePath
  if (params.baselinePerf) {
    const baseByFn = new Map(
      params.baselinePerf.functionComplexities
        .filter((f) => f.filePath === params.filePath)
        .map((f) => [f.functionName, f.complexity.bigO]),
    );
    for (const repFn of params.repairedPerf.functionComplexities.filter((f) => f.filePath === params.filePath)) {
      const oldO = baseByFn.get(repFn.functionName);
      if (oldO && (BIG_O_RANK[repFn.complexity.bigO] ?? 0) > (BIG_O_RANK[oldO] ?? 0)) {
        errors.push(
          `Estimated complexity regressed in \`${repFn.functionName}\`: ${oldO} -> ${repFn.complexity.bigO}.`,
        );
      }
    }
  }

  if (errors.length === 0 && perfComps.some((c) => c.resolution === 'resolved')) {
    evidence.push('Fresh Performance AST re-scan confirms original performance issue eliminated without complexity degradation.');
  }

  const inconclusive = perfComps.some((c) => c.resolution === 'inconclusive');
  return {
    checked: true,
    passed: errors.length === 0 && !inconclusive,
    inconclusive,
    evidence,
    warnings,
    errors,
  };
}

export function verifyQualityForRepair(params: {
  filePath: string;
  repairedContent: string;
  language: string;
  repairedQuality: QualityScanReport | null;
  comparisonsForFile: FindingComparisonItem[];
  regressionsForFile: VerificationFinding[];
}): DomainCheckResult {
  const evidence: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!params.repairedQuality) {
    return {
      checked: false,
      passed: false,
      inconclusive: true,
      evidence,
      warnings: ['Independent Code Quality Agent report unavailable during verification.'],
      errors: [],
    };
  }

  const qualComps = params.comparisonsForFile.filter((c) => c.agent === 'quality');
  const unresolved = qualComps.filter(
    (c) => c.resolution === 'still_present' || c.resolution === 'partially_resolved',
  );
  if (unresolved.length > 0) {
    errors.push(`Quality issue(s) remain present: ${unresolved.map((u) => u.ruleId).join(', ')}.`);
  }

  const qualRegressions = params.regressionsForFile.filter((r) => r.agentName === 'quality');
  if (qualRegressions.length > 0) {
    errors.push(
      `Repair introduced new quality regression(s): ${qualRegressions.map((r) => r.ruleId).join(', ')}.`,
    );
  }

  // Deterministic static check for QUAL-TYPE-001 (`any` -> `unknown` breaking downstream member access)
  const repairedAnyToUnknown = qualComps.some(
    (c) => c.ruleId === 'QUAL-TYPE-001' && c.resolution === 'resolved',
  );
  if (repairedAnyToUnknown && (params.language === 'typescript' || params.language === 'tsx')) {
    const { program } = parseRawAstProgram(params.language, params.repairedContent, params.filePath);
    if (program) {
      const unknownParamNames = new Set<string>();
      const memberAccessedOnParam = new Set<string>();
      const hasNarrowingCheck = new Set<string>();

      walkAst(program, (n) => {
        const directAnnot = (n['typeAnnotation'] as AstNode | undefined)?.['typeAnnotation'] as
          | AstNode
          | undefined;
        if (
          n.type === 'Identifier' &&
          directAnnot?.type === 'TSUnknownKeyword' &&
          typeof n['name'] === 'string'
        ) {
          unknownParamNames.add(n['name']);
        }
        if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
          const obj = n['object'] as AstNode | undefined;
          if (obj?.type === 'Identifier' && typeof obj['name'] === 'string' && unknownParamNames.has(obj['name'])) {
            memberAccessedOnParam.add(obj['name']);
          }
        }
        if (n.type === 'UnaryExpression' && n['operator'] === 'typeof') {
          const arg = n['argument'] as AstNode | undefined;
          if (arg?.type === 'Identifier' && typeof arg['name'] === 'string') {
            hasNarrowingCheck.add(arg['name']);
          }
        }
        if (n.type === 'BinaryExpression' && n['operator'] === 'in') {
          const r = n['right'] as AstNode | undefined;
          if (r?.type === 'Identifier' && typeof r['name'] === 'string') {
            hasNarrowingCheck.add(r['name']);
          }
        }
      });

      const unguarded = Array.from(memberAccessedOnParam).filter((nm) => !hasNarrowingCheck.has(nm));
      if (unguarded.length > 0) {
        errors.push(
          `Changing \`any\` to \`unknown\` leaves unguarded member access on \`${unguarded.join(', ')}\` without runtime type narrowing.`,
        );
      } else {
        evidence.push('Verified `any` -> `unknown` conversion causes zero unguarded member access.');
      }
    }
  }

  if (errors.length === 0 && qualComps.some((c) => c.resolution === 'resolved')) {
    evidence.push('Fresh Code Quality AST re-scan confirms targeted defect resolved with zero quality regressions.');
  }

  const inconclusive = qualComps.some((c) => c.resolution === 'inconclusive');
  return {
    checked: true,
    passed: errors.length === 0 && !inconclusive,
    inconclusive,
    evidence,
    warnings,
    errors,
  };
}
