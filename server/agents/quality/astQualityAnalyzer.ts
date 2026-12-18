import { createHash } from 'node:crypto';
import type { AstNode, RepositoryIntelligenceResult } from '../../intelligence/index.ts';
import {
  extractAllFunctionScopes,
  getNodeCol,
  getNodeEndLine,
  getNodeLine,
} from '../performance/complexityAnalyzer.ts';
import {
  analyzeDuplicationAndModuleGraph,
  type ParsedAstEntry,
} from './duplicationAndGraphAnalyzer.ts';
import { getQualityRule } from './rules.ts';
import type { FunctionQualityProfile, ModuleCouplingProfile, QualityFinding } from './types.ts';

const SKIP_KEYS = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

const NESTED_FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
]);

const TERMINATING_STMT_TYPES = new Set([
  'ReturnStatement',
  'ThrowStatement',
  'BreakStatement',
  'ContinueStatement',
]);

const HOISTED_OR_TYPE_STMT_TYPES = new Set([
  'FunctionDeclaration',
  'EmptyStatement',
  'TSTypeAliasDeclaration',
  'TSInterfaceDeclaration',
  'TSDeclareFunction',
]);

const SHADOW_EXEMPT_NAMES = new Set(['i', 'j', 'k', 'idx', 'e', 'err', 'error', 'x', 'y', 'n', '_']);

function makeFindingId(ruleId: string, filePath: string, line: number, tag: string): string {
  const hash = createHash('sha256')
    .update(`${ruleId}::${filePath}::${line}::${tag}`)
    .digest('hex')
    .slice(0, 12);
  return `${ruleId}-${hash}`;
}

function safeEvidenceLine(lines: string[], lineNumber: number): string {
  return (lines[lineNumber - 1] ?? '').trim().slice(0, 180);
}

function isCliOrLoggerFile(filePath: string, code: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    /(?:^|\/)(?:scripts?|bin|cli|tools?|migrations?|loggers?)(?:\/|$)/i.test(lower) ||
    /(?:cli|script|logger)\.[tj]sx?$/i.test(lower) ||
    code.startsWith('#!/usr/bin/env') ||
    code.includes('process.argv')
  );
}

function collectIdentifiersInSubtree(node: unknown, out = new Set<string>()): Set<string> {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const ch of node) collectIdentifiersInSubtree(ch, out);
    return out;
  }
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') {
    out.add(n['name']);
  }
  for (const [k, v] of Object.entries(n)) {
    if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
    collectIdentifiersInSubtree(v, out);
  }
  return out;
}

function extractPatternNames(pat: unknown, out: string[] = []): string[] {
  if (!pat || typeof pat !== 'object') return out;
  const p = pat as AstNode;
  if (p.type === 'Identifier' && typeof p['name'] === 'string') {
    out.push(p['name']);
  } else if (p.type === 'AssignmentPattern') {
    extractPatternNames(p['left'], out);
  } else if (p.type === 'RestElement') {
    extractPatternNames(p['argument'], out);
  } else if (p.type === 'ArrayPattern' && Array.isArray(p['elements'])) {
    for (const el of p['elements']) extractPatternNames(el, out);
  } else if (p.type === 'ObjectPattern' && Array.isArray(p['properties'])) {
    for (const prop of p['properties'] as AstNode[]) {
      if (prop.type === 'RestElement') extractPatternNames(prop['argument'], out);
      else extractPatternNames(prop['value'], out);
    }
  }
  return out;
}

function collectReassignedBindingNames(scopeNode: AstNode): Set<string> {
  const reassigned = new Set<string>();

  function walk(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const ch of node) walk(ch);
      return;
    }
    const n = node as AstNode;
    if (n.type === 'AssignmentExpression') {
      for (const nm of extractPatternNames(n['left'])) reassigned.add(nm);
    } else if (n.type === 'UpdateExpression' && n['argument']) {
      for (const nm of extractPatternNames(n['argument'])) reassigned.add(nm);
    }
    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
      walk(v);
    }
  }

  walk(scopeNode);
  return reassigned;
}

function measureFunctionMetricsAndCheckBody(
  fnName: string,
  fnNode: AstNode,
  startLine: number,
  endLine: number,
): {
  cyclomaticComplexity: number;
  maxNestingDepth: number;
  parameterCount: number;
  explicitAnyCount: number;
  shadowedNames: Array<{ name: string; line: number; col: number }>;
  mutableUnusedLets: Array<{ name: string; line: number; col: number }>;
} {
  let decisions = 0;
  let maxNestingDepth = 0;
  let explicitAnyCount = 0;
  const params = Array.isArray(fnNode['params']) ? (fnNode['params'] as AstNode[]) : [];
  const parameterCount = params.length;

  const fnParamSet = new Set<string>();
  for (const p of params) {
    for (const nm of extractPatternNames(p)) fnParamSet.add(nm);
  }

  const reassignedInFn = collectReassignedBindingNames(fnNode);
  const shadowedNames: Array<{ name: string; line: number; col: number }> = [];
  const mutableUnusedLets: Array<{ name: string; line: number; col: number }> = [];

  function walkOwnBody(
    node: unknown,
    nestingDepth: number,
    outerBindings: Set<string>,
    isInsideNestedFn: boolean,
  ): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const ch of node) walkOwnBody(ch, nestingDepth, outerBindings, isInsideNestedFn);
      return;
    }
    const n = node as AstNode;

    // Nested functions track shadowing against outerBindings, but don't add to outer cyclomatic complexity
    if (n !== fnNode && n.type && NESTED_FUNCTION_TYPES.has(n.type)) {
      const nestedParams = Array.isArray(n['params']) ? (n['params'] as AstNode[]) : [];
      const nextOuter = new Set(outerBindings);
      for (const np of nestedParams) {
        for (const nm of extractPatternNames(np)) {
          if (outerBindings.has(nm) && !SHADOW_EXEMPT_NAMES.has(nm)) {
            shadowedNames.push({ name: nm, line: getNodeLine(np), col: getNodeCol(np) });
          }
          nextOuter.add(nm);
        }
      }
      walkOwnBody(n['body'], 0, nextOuter, true);
      return;
    }

    if (n.type === 'TSAnyKeyword') {
      explicitAnyCount += 1;
    }

    if (!isInsideNestedFn) {
      if (n.type === 'IfStatement') {
        decisions += 1;
        const branchDepth = Math.max(1, nestingDepth + 1);
        if (branchDepth > maxNestingDepth) maxNestingDepth = branchDepth;
        walkOwnBody(n['test'], nestingDepth, outerBindings, false);
        walkOwnBody(n['consequent'], branchDepth, outerBindings, false);
        if (n['alternate']) {
          const alt = n['alternate'] as AstNode;
          // Else-if chains stay at the same indentation/nesting level instead of inflating artificially
          walkOwnBody(alt, alt.type === 'IfStatement' ? nestingDepth : branchDepth, outerBindings, false);
        }
        return;
      }

      let nextNesting = nestingDepth;
      if (
        n.type === 'ForStatement' ||
        n.type === 'ForInStatement' ||
        n.type === 'ForOfStatement' ||
        n.type === 'WhileStatement' ||
        n.type === 'DoWhileStatement' ||
        n.type === 'CatchClause' ||
        n.type === 'ConditionalExpression' ||
        n.type === 'LogicalExpression'
      ) {
        decisions += 1;
      } else if (n.type === 'SwitchCase' && n['test']) {
        decisions += 1;
      }

      if (
        n.type === 'ForStatement' ||
        n.type === 'ForInStatement' ||
        n.type === 'ForOfStatement' ||
        n.type === 'WhileStatement' ||
        n.type === 'DoWhileStatement' ||
        n.type === 'SwitchStatement' ||
        n.type === 'TryStatement'
      ) {
        nextNesting = nestingDepth + 1;
        if (nextNesting > maxNestingDepth) maxNestingDepth = nextNesting;
      }

      if (n.type === 'VariableDeclaration') {
        const decls = Array.isArray(n['declarations']) ? (n['declarations'] as AstNode[]) : [];
        for (const decl of decls) {
          for (const nm of extractPatternNames(decl['id'])) {
            if (isInsideNestedFn && outerBindings.has(nm) && !SHADOW_EXEMPT_NAMES.has(nm)) {
              shadowedNames.push({ name: nm, line: getNodeLine(decl), col: getNodeCol(decl) });
            }
            if (
              n['kind'] === 'let' &&
              decl['init'] !== null &&
              decl['init'] !== undefined &&
              decl['id'] &&
              (decl['id'] as AstNode).type === 'Identifier' &&
              !reassignedInFn.has(nm)
            ) {
              mutableUnusedLets.push({ name: nm, line: getNodeLine(decl), col: getNodeCol(decl) });
            }
            outerBindings.add(nm);
          }
        }
      }

      for (const [k, v] of Object.entries(n)) {
        if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
        walkOwnBody(v, nextNesting, outerBindings, false);
      }
      return;
    }

    // Inside nested callback: check local VariableDeclaration shadowing against enclosing function bindings
    if (n.type === 'VariableDeclaration') {
      const decls = Array.isArray(n['declarations']) ? (n['declarations'] as AstNode[]) : [];
      for (const decl of decls) {
        for (const nm of extractPatternNames(decl['id'])) {
          if (outerBindings.has(nm) && !SHADOW_EXEMPT_NAMES.has(nm)) {
            shadowedNames.push({ name: nm, line: getNodeLine(decl), col: getNodeCol(decl) });
          }
        }
      }
    }

    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
      walkOwnBody(v, nestingDepth, outerBindings, true);
    }
  }

  walkOwnBody(fnNode['body'], 0, new Set(fnParamSet), false);

  return {
    cyclomaticComplexity: 1 + decisions,
    maxNestingDepth,
    parameterCount,
    explicitAnyCount,
    shadowedNames,
    mutableUnusedLets,
  };
}

function analyzePythonQualityRules(
  filePath: string,
  code: string,
): { findings: QualityFinding[]; profiles: FunctionQualityProfile[] } {
  const findings: QualityFinding[] = [];
  const profiles: FunctionQualityProfile[] = [];
  const lines = code.split(/\r?\n/);
  const errRule = getQualityRule('QUAL-ERR-001');
  const debugRule = getQualityRule('QUAL-DEBUG-001');
  const modRule = getQualityRule('QUAL-MOD-001');
  const isCli = isCliOrLoggerFile(filePath, code);

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const lineNo = i + 1;
    const trimmed = ln.trim();

    if (/^except(?:\s+[\w.(),\s]+(?:\s+as\s+\w+)?)?\s*:\s*$/.test(trimmed)) {
      const next = (lines[i + 1] ?? '').trim();
      if (next === 'pass' || next === '...') {
        findings.push({
          findingId: makeFindingId(errRule.ruleId, filePath, lineNo, 'py_except_pass'),
          ruleId: errRule.ruleId,
          ruleVersion: errRule.version,
          agentId: 'quality',
          title: 'Python exception handler silently suppresses errors (`except: pass`)',
          category: errRule.category,
          severity: 'high',
          confidence: 0.94,
          filePath,
          startLine: lineNo,
          endLine: lineNo + 1,
          evidence: `${trimmed}\n  ${next}`,
          explanation: 'Using `pass` inside an `except` block silently discards failures including unexpected runtime exceptions.',
          maintainabilityImpact: errRule.explanation,
          suggestedRefactoring: 'Catch specific exception classes and log or propagate context.',
          remediationGuidance: errRule.remediationGuidance,
          repairEligible: true,
          repairRisk: 'low',
          detectionMethod: 'deterministic_pattern',
          manualReviewRequired: false,
          analysisLimitations: 'Single-file Python structural scan (`partially_supported` language).',
        });
      }
    }

    if (!isCli && /^\s*print\s*\(/.test(ln)) {
      findings.push({
        findingId: makeFindingId(debugRule.ruleId, filePath, lineNo, 'py_print'),
        ruleId: debugRule.ruleId,
        ruleVersion: debugRule.version,
        agentId: 'quality',
        title: 'Debug `print()` call in non-CLI Python module',
        category: debugRule.category,
        severity: 'low',
        confidence: 0.82,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        evidence: trimmed,
        explanation: 'Unstructured stdout `print()` calls lack log levels and structured context in production Python modules.',
        maintainabilityImpact: debugRule.explanation,
        suggestedRefactoring: 'Replace `print(...)` with Python `logging.getLogger(__name__).info/warning`.',
        remediationGuidance: debugRule.remediationGuidance,
        repairEligible: true,
        repairRisk: 'low',
        detectionMethod: 'deterministic_pattern',
        manualReviewRequired: false,
        analysisLimitations: 'CLI scripts under `scripts/` or `__main__` modules may intentionally emit stdout.',
      });
    }

    const pyTodo = trimmed.match(/^#\s*(TODO|FIXME|HACK)\b[:\s]*(.*)/i);
    if (pyTodo) {
      findings.push({
        findingId: makeFindingId(debugRule.ruleId, filePath, lineNo, 'py_todo'),
        ruleId: debugRule.ruleId,
        ruleVersion: debugRule.version,
        agentId: 'quality',
        title: `Technical debt comment marker (${pyTodo[1].toUpperCase()})`,
        category: debugRule.category,
        severity: 'informational',
        confidence: 0.9,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        evidence: trimmed,
        explanation: `Deferred \`${pyTodo[1].toUpperCase()}\` comment remains in source.`,
        maintainabilityImpact: debugRule.explanation,
        suggestedRefactoring: 'Resolve deferred work or track it in an explicit issue reference.',
        remediationGuidance: debugRule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        detectionMethod: 'deterministic_pattern',
        manualReviewRequired: true,
        analysisLimitations: 'Informational comment marker.',
      });
    }

    const fnMatch = ln.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
    if (fnMatch) {
      const baseIndent = fnMatch[1].length;
      const fnName = fnMatch[2];
      const paramStr = fnMatch[3].trim();
      const paramCount = paramStr
        ? paramStr.split(',').filter((p) => p.trim() && p.trim() !== 'self' && p.trim() !== 'cls').length
        : 0;

      let endLine = lineNo;
      let branches = 0;
      for (let j = i + 1; j < lines.length; j++) {
        const nextLn = lines[j];
        if (!nextLn.trim()) continue;
        const nextIndent = (nextLn.match(/^(\s*)/)?.[1] ?? '').length;
        if (nextIndent <= baseIndent) break;
        endLine = j + 1;
        if (/^\s*(?:if|elif|for|while|except)\b/.test(nextLn)) branches += 1;
      }

      const fnLoc = endLine - lineNo + 1;
      profiles.push({
        filePath,
        functionName: fnName,
        startLine: lineNo,
        endLine,
        lineCount: fnLoc,
        parameterCount: paramCount,
        cyclomaticComplexity: 1 + branches,
        maxNestingDepth: 0,
        explicitAnyCount: 0,
      });

      if (fnLoc >= 65 || paramCount >= 6) {
        findings.push({
          findingId: makeFindingId(modRule.ruleId, filePath, lineNo, `py_mod:${fnName}`),
          ruleId: modRule.ruleId,
          ruleVersion: modRule.version,
          agentId: 'quality',
          title: `Oversized Python function \`${fnName}()\` (${fnLoc} lines, ${paramCount} params)`,
          category: modRule.category,
          severity: 'medium',
          confidence: 0.87,
          filePath,
          startLine: lineNo,
          endLine,
          evidence: trimmed,
          explanation: `Function \`${fnName}()\` spans ${fnLoc} lines and accepts ${paramCount} positional parameters.`,
          maintainabilityImpact: modRule.explanation,
          suggestedRefactoring: 'Decompose into cohesive helpers or group parameters into a dataclass.',
          remediationGuidance: modRule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          detectionMethod: 'deterministic_pattern',
          manualReviewRequired: true,
          analysisLimitations: 'Indentation-based Python metric without full type-stub resolution.',
        });
      }
    }
  }

  return { findings, profiles };
}

export function analyzeMalformedSourceFallback(
  filePath: string,
  language: string,
  content: string,
): QualityFinding[] {
  const findings: QualityFinding[] = [];
  if (!content || !content.trim()) return findings;
  const lines = content.split(/\r?\n/);
  const isTypeScript = language === 'typescript' || language === 'tsx';
  const isCli = isCliOrLoggerFile(filePath, content);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const ln = lines[idx];
    const lineNo = idx + 1;
    const trimmed = ln.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    if (/\bvar\s+[A-Za-z_$][A-Za-z0-9_$]*/.test(ln)) {
      const varRule = getQualityRule('QUAL-VAR-001');
      findings.push({
        findingId: makeFindingId(varRule.ruleId, filePath, lineNo, 'fallback_var'),
        ruleId: varRule.ruleId,
        ruleVersion: varRule.version,
        agentId: 'quality',
        title: 'Legacy `var` declaration reduces scope safety (fallback analysis)',
        category: varRule.category,
        severity: 'low',
        confidence: 0.78,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        evidence: safeEvidenceLine(lines, lineNo),
        explanation: '`var` is hoisted to function scope rather than block scope; detected via line-level fallback because file had syntax parse errors.',
        maintainabilityImpact: varRule.explanation,
        suggestedRefactoring: 'Replace `var` with block-scoped `const` or `let` after fixing syntax errors.',
        remediationGuidance: varRule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        detectionMethod: 'deterministic_pattern',
        manualReviewRequired: true,
        analysisLimitations: 'Fallback line scan used because full AST parsing failed due to syntax errors in this file.',
      });
    }

    if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(ln)) {
      const errRule = getQualityRule('QUAL-ERR-001');
      findings.push({
        findingId: makeFindingId(errRule.ruleId, filePath, lineNo, 'fallback_empty_catch'),
        ruleId: errRule.ruleId,
        ruleVersion: errRule.version,
        agentId: 'quality',
        title: 'Empty `catch` block silently discards errors (fallback analysis)',
        category: errRule.category,
        severity: 'high',
        confidence: 0.82,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        evidence: safeEvidenceLine(lines, lineNo),
        explanation: 'Empty `catch` block discards exceptions; detected via fallback scan because file contained syntax errors.',
        maintainabilityImpact: errRule.explanation,
        suggestedRefactoring: errRule.suggestedRefactoring,
        remediationGuidance: errRule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        detectionMethod: 'deterministic_pattern',
        manualReviewRequired: true,
        analysisLimitations: 'Fallback line scan used because full AST parsing failed due to syntax errors in this file.',
      });
    }

    if (isTypeScript && /:\s*any\b/.test(ln)) {
      const typeRule = getQualityRule('QUAL-TYPE-001');
      findings.push({
        findingId: makeFindingId(typeRule.ruleId, filePath, lineNo, 'fallback_any'),
        ruleId: typeRule.ruleId,
        ruleVersion: typeRule.version,
        agentId: 'quality',
        title: 'Explicit `any` type weakens TypeScript type safety (fallback analysis)',
        category: typeRule.category,
        severity: 'medium',
        confidence: 0.78,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        evidence: safeEvidenceLine(lines, lineNo),
        explanation: 'Explicit `: any` disables static type checking; detected via fallback scan while file has syntax errors.',
        maintainabilityImpact: typeRule.explanation,
        suggestedRefactoring: 'Replace `any` with an explicit type or `unknown`.',
        remediationGuidance: typeRule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        detectionMethod: 'deterministic_pattern',
        manualReviewRequired: true,
        analysisLimitations: 'Fallback line scan used because full AST parsing failed due to syntax errors in this file.',
      });
    }

    if (!isCli && /\bconsole\.(log|debug)\s*\(/.test(ln)) {
      const debugRule = getQualityRule('QUAL-DEBUG-001');
      findings.push({
        findingId: makeFindingId(debugRule.ruleId, filePath, lineNo, 'fallback_console'),
        ruleId: debugRule.ruleId,
        ruleVersion: debugRule.version,
        agentId: 'quality',
        title: 'Debug `console` call in application code (fallback analysis)',
        category: debugRule.category,
        severity: 'low',
        confidence: 0.76,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        evidence: safeEvidenceLine(lines, lineNo),
        explanation: 'Unstructured console debug call detected via fallback scan.',
        maintainabilityImpact: debugRule.explanation,
        suggestedRefactoring: debugRule.suggestedRefactoring,
        remediationGuidance: debugRule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        detectionMethod: 'deterministic_pattern',
        manualReviewRequired: true,
        analysisLimitations: 'Fallback line scan used because full AST parsing failed due to syntax errors in this file.',
      });
    }
  }

  return findings;
}

export function runAstQualityAnalysis(
  entries: Array<{
    filePath: string;
    language: string;
    content: string;
    program?: AstNode;
  }>,
  intelligence: RepositoryIntelligenceResult,
  signal?: AbortSignal,
): {
  findings: QualityFinding[];
  functionMetrics: FunctionQualityProfile[];
  moduleProfiles: ModuleCouplingProfile[];
  duplicateClustersFound: number;
  circularDependencyCount: number;
  deadLocalFunctionCount: number;
  explicitAnyTotal: number;
  fileErrors: Array<{ filePath: string; reason: string }>;
} {
  const findings: QualityFinding[] = [];
  const functionMetrics: FunctionQualityProfile[] = [];
  const fileErrors: Array<{ filePath: string; reason: string }> = [];
  const parsedByPath = new Map(intelligence.parsedFiles.map((pf) => [pf.filePath, pf]));
  const parsedAstEntries: ParsedAstEntry[] = [];
  let explicitAnyTotal = 0;

  for (const entry of entries) {
    if (signal?.aborted) break;
    const { filePath, language, content, program } = entry;
    const fileFindingsStart = findings.length;
    const fileFnStart = functionMetrics.length;

    try {
      if (!content || !content.trim()) {
        continue;
      }

      if (language === 'python') {
        const pyRes = analyzePythonQualityRules(filePath, content);
        findings.push(...pyRes.findings);
        functionMetrics.push(...pyRes.profiles);
        continue;
      }

      if (!program) {
        findings.push(...analyzeMalformedSourceFallback(filePath, language, content));
        continue;
      }
      const lines = content.split(/\r?\n/);
      const isTypeScript = language === 'typescript' || language === 'tsx';
      const isCli = isCliOrLoggerFile(filePath, content);

      parsedAstEntries.push({
        filePath,
        language,
        content,
        lines,
        program,
        parsed: parsedByPath.get(filePath),
      });

    // Module size check
    const nonEmptyLines = lines.filter((l) => l.trim().length > 0).length;
    if (nonEmptyLines >= 450) {
      const modRule = getQualityRule('QUAL-MOD-001');
      findings.push({
        findingId: makeFindingId(modRule.ruleId, filePath, 1, 'module_size'),
        ruleId: modRule.ruleId,
        ruleVersion: modRule.version,
        agentId: 'quality',
        title: `Large module (${nonEmptyLines} non-empty lines)`,
        category: modRule.category,
        severity: 'low',
        confidence: 0.9,
        filePath,
        startLine: 1,
        endLine: Math.min(lines.length, 5),
        evidence: `${filePath} (${nonEmptyLines} non-empty source lines)`,
        explanation: `Module \`${filePath}\` contains ${nonEmptyLines} non-empty lines (>= 450 threshold), indicating multiple responsibilities in one file.`,
        maintainabilityImpact: modRule.explanation,
        suggestedRefactoring: 'Split cohesive responsibilities into smaller submodules.',
        remediationGuidance: modRule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        detectionMethod: 'ast_structural',
        manualReviewRequired: true,
        analysisLimitations: 'Cohesive data/constants tables may intentionally span many lines.',
        measuredMetrics: { nonEmptyLines },
      });
    }

    // Comment checks (@ts-ignore/@ts-nocheck and TODO/FIXME/HACK)
    for (let idx = 0; idx < lines.length; idx++) {
      const ln = lines[idx];
      const lineNo = idx + 1;
      if (isTypeScript && /\/\/\s*@ts-(ignore|nocheck)\b|\/\*\s*@ts-(ignore|nocheck)\b/.test(ln)) {
        const typeRule = getQualityRule('QUAL-TYPE-001');
        findings.push({
          findingId: makeFindingId(typeRule.ruleId, filePath, lineNo, 'ts_suppress'),
          ruleId: typeRule.ruleId,
          ruleVersion: typeRule.version,
          agentId: 'quality',
          title: 'TypeScript compiler check suppressed with `@ts-ignore` / `@ts-nocheck`',
          category: typeRule.category,
          severity: 'medium',
          confidence: 0.95,
          filePath,
          startLine: lineNo,
          endLine: lineNo,
          evidence: safeEvidenceLine(lines, lineNo),
          explanation: 'Silencing TypeScript compiler diagnostics with `@ts-ignore` hides real type breakages when APIs evolve.',
          maintainabilityImpact: typeRule.explanation,
          suggestedRefactoring: 'Fix the underlying type mismatch or use `@ts-expect-error` with an explanatory comment.',
          remediationGuidance: typeRule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          detectionMethod: 'ast_type_analysis',
          manualReviewRequired: true,
          analysisLimitations: 'Static directive check.',
        });
      }

      const todoMatch = ln.match(/(?:\/\/|\/\*)\s*(TODO|FIXME|HACK)\b[:\s]*(.*)/i);
      if (todoMatch) {
        const debugRule = getQualityRule('QUAL-DEBUG-001');
        findings.push({
          findingId: makeFindingId(debugRule.ruleId, filePath, lineNo, 'todo_comment'),
          ruleId: debugRule.ruleId,
          ruleVersion: debugRule.version,
          agentId: 'quality',
          title: `Unresolved ${todoMatch[1].toUpperCase()} technical-debt marker`,
          category: debugRule.category,
          severity: 'informational',
          confidence: 0.9,
          filePath,
          startLine: lineNo,
          endLine: lineNo,
          evidence: safeEvidenceLine(lines, lineNo),
          explanation: `Comment contains unresolved \`${todoMatch[1].toUpperCase()}\` marker.`,
          maintainabilityImpact: debugRule.explanation,
          suggestedRefactoring: 'Resolve deferred task or link to a tracked issue.',
          remediationGuidance: debugRule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          detectionMethod: 'deterministic_pattern',
          manualReviewRequired: true,
          analysisLimitations: 'Informational comment marker.',
        });
      }
    }

    // Per-function cyclomatic complexity, nesting, size, params, unused `let`, and shadowing
    const scopes = extractAllFunctionScopes(program);
    for (const sc of scopes) {
      const startLine = sc.startLine;
      const endLine = sc.endLine;
      const lineCount = Math.max(1, endLine - startLine + 1);
      const metrics = measureFunctionMetricsAndCheckBody(sc.name, sc.node, startLine, endLine);
      explicitAnyTotal += metrics.explicitAnyCount;

      functionMetrics.push({
        filePath,
        functionName: sc.name,
        startLine,
        endLine,
        lineCount,
        parameterCount: metrics.parameterCount,
        cyclomaticComplexity: metrics.cyclomaticComplexity,
        maxNestingDepth: metrics.maxNestingDepth,
        explicitAnyCount: metrics.explicitAnyCount,
      });

      if (metrics.cyclomaticComplexity >= 11 || metrics.maxNestingDepth >= 4) {
        const cmplxRule = getQualityRule('QUAL-CMPLX-001');
        const isHigh = metrics.cyclomaticComplexity >= 20 || metrics.maxNestingDepth >= 6;
        findings.push({
          findingId: makeFindingId(cmplxRule.ruleId, filePath, startLine, `cmplx:${sc.name}`),
          ruleId: cmplxRule.ruleId,
          ruleVersion: cmplxRule.version,
          agentId: 'quality',
          title: `High complexity in \`${sc.name}()\` (CC=${metrics.cyclomaticComplexity}, depth=${metrics.maxNestingDepth})`,
          category: cmplxRule.category,
          severity: isHigh ? 'high' : 'medium',
          confidence: cmplxRule.baseConfidence,
          filePath,
          startLine,
          endLine,
          evidence: safeEvidenceLine(lines, startLine),
          explanation: `Function \`${sc.name}()\` has cyclomatic complexity ${metrics.cyclomaticComplexity} (threshold 11) and max nesting depth ${metrics.maxNestingDepth} (threshold 4).`,
          maintainabilityImpact: cmplxRule.explanation,
          suggestedRefactoring: cmplxRule.suggestedRefactoring,
          remediationGuidance: cmplxRule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          detectionMethod: 'ast_complexity',
          manualReviewRequired: true,
          analysisLimitations:
            'Measured deterministically on independent function scope AST; flat `else if` chains do not increment nesting depth.',
          measuredMetrics: {
            cyclomaticComplexity: metrics.cyclomaticComplexity,
            maxNestingDepth: metrics.maxNestingDepth,
            lineCount,
          },
        });
      }

      if (lineCount >= 65 || metrics.parameterCount >= 6) {
        const modRule = getQualityRule('QUAL-MOD-001');
        findings.push({
          findingId: makeFindingId(modRule.ruleId, filePath, startLine, `mod:${sc.name}`),
          ruleId: modRule.ruleId,
          ruleVersion: modRule.version,
          agentId: 'quality',
          title:
            metrics.parameterCount >= 6
              ? `Too many parameters (${metrics.parameterCount}) on \`${sc.name}()\``
              : `Oversized function \`${sc.name}()\` (${lineCount} lines)`,
          category: modRule.category,
          severity: lineCount >= 110 || metrics.parameterCount >= 8 ? 'medium' : 'low',
          confidence: modRule.baseConfidence,
          filePath,
          startLine,
          endLine,
          evidence: safeEvidenceLine(lines, startLine),
          explanation: `\`${sc.name}()\` spans ${lineCount} lines and declares ${metrics.parameterCount} parameters.`,
          maintainabilityImpact: modRule.explanation,
          suggestedRefactoring: modRule.suggestedRefactoring,
          remediationGuidance: modRule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          detectionMethod: 'ast_structural',
          manualReviewRequired: true,
          analysisLimitations: 'Metric-based heuristic threshold (65 lines / 6 positional parameters).',
          measuredMetrics: {
            lineCount,
            parameterCount: metrics.parameterCount,
          },
        });
      }

      const varRule = getQualityRule('QUAL-VAR-001');
      for (const ul of metrics.mutableUnusedLets) {
        findings.push({
          findingId: makeFindingId(varRule.ruleId, filePath, ul.line, `let_const:${ul.name}`),
          ruleId: varRule.ruleId,
          ruleVersion: varRule.version,
          agentId: 'quality',
          title: `\`let ${ul.name}\` is never reassigned — prefer \`const\``,
          category: varRule.category,
          severity: 'low',
          confidence: 0.9,
          filePath,
          startLine: ul.line,
          endLine: ul.line,
          startColumn: ul.col,
          evidence: safeEvidenceLine(lines, ul.line),
          explanation: `Variable \`${ul.name}\` is declared with \`let\` and initialized at declaration without any reassignment or increment in \`${sc.name}()\`.`,
          maintainabilityImpact: varRule.explanation,
          suggestedRefactoring: `Change \`let ${ul.name}\` to \`const ${ul.name}\`.`,
          remediationGuidance: varRule.remediationGuidance,
          repairEligible: true,
          repairRisk: 'low',
          detectionMethod: 'ast_structural',
          manualReviewRequired: false,
          analysisLimitations: 'Checks direct AST reassignments within the enclosing function scope.',
        });
      }

      const namingRule = getQualityRule('QUAL-NAMING-001');
      for (const sh of metrics.shadowedNames) {
        findings.push({
          findingId: makeFindingId(namingRule.ruleId, filePath, sh.line, `shadow:${sh.name}`),
          ruleId: namingRule.ruleId,
          ruleVersion: namingRule.version,
          agentId: 'quality',
          title: `Shadowed outer variable \`${sh.name}\``,
          category: namingRule.category,
          severity: 'low',
          confidence: 0.85,
          filePath,
          startLine: sh.line,
          endLine: sh.line,
          startColumn: sh.col,
          evidence: safeEvidenceLine(lines, sh.line),
          explanation: `Inner binding \`${sh.name}\` shadows a parameter or variable with the same name in enclosing function \`${sc.name}()\`.`,
          maintainabilityImpact: namingRule.explanation,
          suggestedRefactoring: `Rename inner \`${sh.name}\` to a distinct descriptive identifier.`,
          remediationGuidance: namingRule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          detectionMethod: 'ast_structural',
          manualReviewRequired: true,
          analysisLimitations: 'Common short loop/error indices (i, j, k, err, e) are excluded.',
        });
      }
    }

    // Walk full file AST for catch clauses, unreachable statements, `any`/double casts, `var`, `debugger`, `console.log`, class naming
    function walkFileAst(node: unknown): void {
      if (!node || typeof node !== 'object' || signal?.aborted) return;
      if (Array.isArray(node)) {
        for (const ch of node) walkFileAst(ch);
        return;
      }
      const n = node as AstNode;
      const line = getNodeLine(n);
      const col = getNodeCol(n);
      const endLine = getNodeEndLine(n);

      // 1. Empty or swallowed CatchClause (`QUAL-ERR-001`)
      if (n.type === 'CatchClause') {
        const errRule = getQualityRule('QUAL-ERR-001');
        const body = n['body'] as AstNode | undefined;
        const stmts = Array.isArray(body?.['body']) ? (body['body'] as AstNode[]) : [];
        const param = n['param'] as AstNode | undefined;
        const paramName = param?.type === 'Identifier' ? String(param['name']) : null;

        if (stmts.length === 0) {
          findings.push({
            findingId: makeFindingId(errRule.ruleId, filePath, line, 'empty_catch'),
            ruleId: errRule.ruleId,
            ruleVersion: errRule.version,
            agentId: 'quality',
            title: 'Empty `catch` block silently discards errors',
            category: errRule.category,
            severity: 'high',
            confidence: 0.96,
            filePath,
            startLine: line,
            endLine,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: 'Catch clause contains zero statements, completely ignoring any exception thrown inside the `try` block.',
            maintainabilityImpact: errRule.explanation,
            suggestedRefactoring: errRule.suggestedRefactoring,
            remediationGuidance: errRule.remediationGuidance,
            repairEligible: true,
            repairRisk: 'low',
            detectionMethod: 'ast_structural',
            manualReviewRequired: false,
            analysisLimitations: 'None on empty AST block.',
          });
        } else if (paramName && !paramName.startsWith('_')) {
          const bodyIdents = collectIdentifiersInSubtree(body);
          let hasThrow = false;
          const checkThrow = (sub: unknown): void => {
            if (!sub || typeof sub !== 'object' || hasThrow) return;
            if (Array.isArray(sub)) {
              for (const x of sub) checkThrow(x);
              return;
            }
            const sn = sub as AstNode;
            if (sn.type === 'ThrowStatement') {
              hasThrow = true;
              return;
            }
            for (const [k, v] of Object.entries(sn)) {
              if (!SKIP_KEYS.has(k) && v && typeof v === 'object') checkThrow(v);
            }
          };
          checkThrow(body);

          if (!hasThrow && !bodyIdents.has(paramName)) {
            findings.push({
              findingId: makeFindingId(errRule.ruleId, filePath, line, `swallowed:${paramName}`),
              ruleId: errRule.ruleId,
              ruleVersion: errRule.version,
              agentId: 'quality',
              title: `Swallowed exception parameter \`${paramName}\` in \`catch\` block`,
              category: errRule.category,
              severity: 'medium',
              confidence: 0.88,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `Caught error \`${paramName}\` is never referenced, logged, wrapped, or rethrown in the \`catch\` block.`,
              maintainabilityImpact: errRule.explanation,
              suggestedRefactoring: `Log or wrap \`${paramName}\` with diagnostic context instead of discarding it.`,
              remediationGuidance: errRule.remediationGuidance,
              repairEligible: true,
              repairRisk: 'low',
              detectionMethod: 'ast_structural',
              manualReviewRequired: false,
              analysisLimitations: 'Prefix intentionally unused error bindings with `_err` to signal deliberate fallback.',
            });
          }
        }
      }

      // 2. Unreachable statements after return/throw/break/continue (`QUAL-DEAD-001`)
      if (n.type === 'BlockStatement' && Array.isArray(n['body'])) {
        const stmts = n['body'] as AstNode[];
        for (let idx = 0; idx < stmts.length; idx++) {
          const st = stmts[idx];
          const stType = st.type ?? '';
          if (!stType || !TERMINATING_STMT_TYPES.has(stType)) continue;
          const deadStmts: AstNode[] = [];
          for (let k = idx + 1; k < stmts.length; k++) {
            const candidate = stmts[k];
            const candType = candidate.type ?? '';
            if (candType && HOISTED_OR_TYPE_STMT_TYPES.has(candType)) continue;
            deadStmts.push(candidate);
          }
          if (deadStmts.length > 0) {
            const deadRule = getQualityRule('QUAL-DEAD-001');
            const deadStart = getNodeLine(deadStmts[0]);
            const deadEnd = getNodeEndLine(deadStmts[deadStmts.length - 1]);
            findings.push({
              findingId: makeFindingId(deadRule.ruleId, filePath, deadStart, 'unreachable_stmt'),
              ruleId: deadRule.ruleId,
              ruleVersion: deadRule.version,
              agentId: 'quality',
              title: `Unreachable statement(s) after \`${stType.replace('Statement', '').toLowerCase()}\``,
              category: deadRule.category,
              severity: 'medium',
              confidence: 0.97,
              filePath,
              startLine: deadStart,
              endLine: deadEnd,
              evidence: safeEvidenceLine(lines, deadStart),
              explanation: `${deadStmts.length} statement(s) follow an unconditional \`${stType.replace('Statement', '').toLowerCase()}\` in the same block and can never execute (hoisted function declarations excluded).`,
              maintainabilityImpact: deadRule.explanation,
              suggestedRefactoring: deadRule.suggestedRefactoring,
              remediationGuidance: deadRule.remediationGuidance,
              repairEligible: true,
              repairRisk: 'low',
              detectionMethod: 'ast_structural',
              manualReviewRequired: false,
              analysisLimitations: 'None on guaranteed unreachable block tails.',
            });
          }
          break;
        }
      }

      // 3. TypeScript explicit `any` & double-cast (`QUAL-TYPE-001`)
      if (isTypeScript) {
        const typeRule = getQualityRule('QUAL-TYPE-001');
        if (n.type === 'TSAnyKeyword') {
          findings.push({
            findingId: makeFindingId(typeRule.ruleId, filePath, line, `any:${col}`),
            ruleId: typeRule.ruleId,
            ruleVersion: typeRule.version,
            agentId: 'quality',
            title: 'Explicit TypeScript `any` weakens static type guarantees',
            category: typeRule.category,
            severity: 'low',
            confidence: typeRule.baseConfidence,
            filePath,
            startLine: line,
            endLine,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: 'Using explicit `any` disables compile-time property and nullability verification across downstream callers.',
            maintainabilityImpact: typeRule.explanation,
            suggestedRefactoring: typeRule.suggestedRefactoring,
            remediationGuidance: typeRule.remediationGuidance,
            repairEligible: true,
            repairRisk: 'low',
            detectionMethod: 'ast_type_analysis',
            manualReviewRequired: false,
            analysisLimitations: 'Boundary wrappers around untyped third-party payloads should use `unknown` + runtime validation.',
          });
        } else if (n.type === 'TSAsExpression') {
          const inner = n['expression'] as AstNode | undefined;
          const innerType = inner?.type === 'TSAsExpression' ? (inner['typeAnnotation'] as AstNode | undefined) : undefined;
          if (innerType?.type === 'TSUnknownKeyword') {
            findings.push({
              findingId: makeFindingId(typeRule.ruleId, filePath, line, `double_cast:${col}`),
              ruleId: typeRule.ruleId,
              ruleVersion: typeRule.version,
              agentId: 'quality',
              title: 'Unsafe double type assertion (`as unknown as ...`)',
              category: typeRule.category,
              severity: 'medium',
              confidence: 0.94,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: 'Forcing incompatible types through `as unknown as T` bypasses TypeScript structural compatibility verification.',
              maintainabilityImpact: typeRule.explanation,
              suggestedRefactoring: 'Write a runtime type guard predicate or validate schema fields cleanly.',
              remediationGuidance: typeRule.remediationGuidance,
              repairEligible: false,
              repairRisk: 'manual_only',
              detectionMethod: 'ast_type_analysis',
              manualReviewRequired: true,
              analysisLimitations: 'Static assertion pattern.',
            });
          }
        }
      }

      // 4. Legacy `var` declaration (`QUAL-VAR-001`)
      if (n.type === 'VariableDeclaration' && n['kind'] === 'var') {
        const varRule = getQualityRule('QUAL-VAR-001');
        findings.push({
          findingId: makeFindingId(varRule.ruleId, filePath, line, `var:${col}`),
          ruleId: varRule.ruleId,
          ruleVersion: varRule.version,
          agentId: 'quality',
          title: 'Legacy function-scoped `var` declaration',
          category: varRule.category,
          severity: 'low',
          confidence: 0.95,
          filePath,
          startLine: line,
          endLine,
          startColumn: col,
          evidence: safeEvidenceLine(lines, line),
          explanation: '`var` is hoisted to enclosing function scope rather than block scope, leading to subtle closure/redeclaration defects.',
          maintainabilityImpact: varRule.explanation,
          suggestedRefactoring: 'Replace `var` with block-scoped `const` (or `let` if reassigned).',
          remediationGuidance: varRule.remediationGuidance,
          repairEligible: true,
          repairRisk: 'low',
          detectionMethod: 'ast_structural',
          manualReviewRequired: false,
          analysisLimitations: 'Direct AST declaration kind check.',
        });
      }

      // 5. `debugger` and non-CLI `console.log`/`console.debug` (`QUAL-DEBUG-001`)
      const debugRule = getQualityRule('QUAL-DEBUG-001');
      if (n.type === 'DebuggerStatement') {
        findings.push({
          findingId: makeFindingId(debugRule.ruleId, filePath, line, 'debugger'),
          ruleId: debugRule.ruleId,
          ruleVersion: debugRule.version,
          agentId: 'quality',
          title: 'Stray `debugger` statement in source code',
          category: debugRule.category,
          severity: 'medium',
          confidence: 0.99,
          filePath,
          startLine: line,
          endLine,
          startColumn: col,
          evidence: safeEvidenceLine(lines, line),
          explanation: 'A `debugger` breakpoint pauses execution whenever DevTools/inspector is attached.',
          maintainabilityImpact: debugRule.explanation,
          suggestedRefactoring: 'Remove the `debugger` statement before shipping.',
          remediationGuidance: debugRule.remediationGuidance,
          repairEligible: true,
          repairRisk: 'low',
          detectionMethod: 'ast_structural',
          manualReviewRequired: false,
          analysisLimitations: 'None.',
        });
      } else if (!isCli && n.type === 'CallExpression' && n['callee']) {
        const callee = n['callee'] as AstNode;
        if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') {
          const obj = callee['object'] as AstNode | undefined;
          const prop = callee['property'] as AstNode | undefined;
          if (
            obj?.type === 'Identifier' &&
            obj['name'] === 'console' &&
            prop?.type === 'Identifier' &&
            (prop['name'] === 'log' || prop['name'] === 'debug')
          ) {
            findings.push({
              findingId: makeFindingId(debugRule.ruleId, filePath, line, `console_${prop['name']}`),
              ruleId: debugRule.ruleId,
              ruleVersion: debugRule.version,
              agentId: 'quality',
              title: `Debug \`console.${prop['name']}()\` call in application code`,
              category: debugRule.category,
              severity: 'low',
              confidence: 0.86,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `Unstructured \`console.${prop['name']}()\` adds noisy stdout logging and risks leaking operational state outside CLI tools.`,
              maintainabilityImpact: debugRule.explanation,
              suggestedRefactoring: debugRule.suggestedRefactoring,
              remediationGuidance: debugRule.remediationGuidance,
              repairEligible: true,
              repairRisk: 'low',
              detectionMethod: 'ast_structural',
              manualReviewRequired: false,
              analysisLimitations: 'CLI scripts under `scripts/` / `bin/` are exempted automatically; `console.warn`/`console.error` are preserved.',
            });
          }
        }
      }

      // 6. Class PascalCase naming convention (`QUAL-NAMING-001`)
      if (n.type === 'ClassDeclaration' && n['id'] && typeof n['id'] === 'object') {
        const clsName = String((n['id'] as AstNode)['name'] ?? '');
        if (clsName && !/^[A-Z][A-Za-z0-9_]*$/.test(clsName)) {
          const namingRule = getQualityRule('QUAL-NAMING-001');
          findings.push({
            findingId: makeFindingId(namingRule.ruleId, filePath, line, `class_case:${clsName}`),
            ruleId: namingRule.ruleId,
            ruleVersion: namingRule.version,
            agentId: 'quality',
            title: `Class \`${clsName}\` violates PascalCase naming convention`,
            category: namingRule.category,
            severity: 'low',
            confidence: 0.94,
            filePath,
            startLine: line,
            endLine: line,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: `TypeScript/JavaScript class \`${clsName}\` starts with a lowercase letter instead of idiomatic PascalCase.`,
            maintainabilityImpact: namingRule.explanation,
            suggestedRefactoring: `Rename class \`${clsName}\` to \`${clsName.charAt(0).toUpperCase() + clsName.slice(1)}\` and update its references.`,
            remediationGuidance: namingRule.remediationGuidance,
            repairEligible: false,
            repairRisk: 'manual_only',
            detectionMethod: 'ast_structural',
            manualReviewRequired: true,
            analysisLimitations: 'Renaming exported classes may affect external callers.',
          });
        }
      }

      for (const [k, v] of Object.entries(n)) {
        if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
        walkFileAst(v);
      }
    }

    walkFileAst(program);
    } catch (err) {
      findings.length = fileFindingsStart;
      functionMetrics.length = fileFnStart;
      const reason = err instanceof Error ? err.message : 'Unexpected per-file AST analysis failure';
      fileErrors.push({ filePath, reason });
      console.error('[PRISM Quality] Per-file analysis error:', {
        filePath,
        language,
        reason,
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
  }

  let dupAndGraph: ReturnType<typeof analyzeDuplicationAndModuleGraph> = {
    findings: [],
    moduleProfiles: [],
    duplicateClustersFound: 0,
    circularDependencyCount: 0,
    deadLocalFunctionCount: 0,
  };
  try {
    dupAndGraph = analyzeDuplicationAndModuleGraph(parsedAstEntries, intelligence, signal);
    findings.push(...dupAndGraph.findings);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Cross-file graph quality pass failed';
    fileErrors.push({ filePath: '<module-graph>', reason });
    console.error('[PRISM Quality] Module graph analysis error:', reason, err instanceof Error ? err.stack : undefined);
  }

  return {
    findings,
    functionMetrics,
    moduleProfiles: dupAndGraph.moduleProfiles,
    duplicateClustersFound: dupAndGraph.duplicateClustersFound,
    circularDependencyCount: dupAndGraph.circularDependencyCount,
    deadLocalFunctionCount: dupAndGraph.deadLocalFunctionCount,
    explicitAnyTotal,
    fileErrors,
  };
}
