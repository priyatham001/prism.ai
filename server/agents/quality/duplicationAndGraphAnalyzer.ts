import { createHash } from 'node:crypto';
import type { AstNode, ParsedFileInfo, RepositoryIntelligenceResult } from '../../intelligence/index.ts';
import {
  extractAllFunctionScopes,
  getNodeEndLine,
  getNodeLine,
} from '../performance/complexityAnalyzer.ts';
import { getQualityRule } from './rules.ts';
import type { ModuleCouplingProfile, QualityFinding } from './types.ts';

const NORMALIZE_SKIP_KEYS = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'id',
  'key',
  'shorthand',
]);

interface SerializedSubtree {
  signature: string;
  nodeCount: number;
  statementCount: number;
}

function serializeNormalizedAst(bodyNode: AstNode): SerializedSubtree {
  let nodeCount = 0;
  let statementCount = 0;
  const seen = new WeakSet<object>();

  function serialize(node: unknown, depth = 0): string {
    if (node === null || node === undefined) return '_';
    if (depth > 160) return '$DEPTH_LIMIT';
    if (typeof node !== 'object') return String(node);
    if (seen.has(node)) return '$CYCLE';
    seen.add(node);
    if (Array.isArray(node)) {
      return '[' + node.map((item) => serialize(item, depth + 1)).join(',') + ']';
    }
    const n = node as AstNode;
    nodeCount += 1;
    if (
      n.type &&
      n.type !== 'BlockStatement' &&
      (n.type.endsWith('Statement') || n.type === 'VariableDeclaration')
    ) {
      statementCount += 1;
    }

    switch (n.type) {
      case 'Identifier':
      case 'JSXIdentifier':
        return '$ID';
      case 'StringLiteral':
        return '$STR';
      case 'NumericLiteral':
        return '$NUM';
      case 'BooleanLiteral':
        return '$BOOL';
      case 'NullLiteral':
        return '$NULL';
      case 'TemplateElement':
        return '$TPL';
      default:
        break;
    }

    const keys = Object.keys(n)
      .filter((k) => !NORMALIZE_SKIP_KEYS.has(k) && n[k] !== undefined && n[k] !== null)
      .sort();

    const parts: string[] = [];
    for (const k of keys) {
      if (k === 'type') continue;
      parts.push(`${k}:${serialize(n[k], depth + 1)}`);
    }
    return `${n.type}(${parts.join(',')})`;
  }

  const signature = serialize(bodyNode, 0);

  return { signature, nodeCount, statementCount: Math.max(statementCount, 1) };
}

interface DuplicateCandidate {
  filePath: string;
  functionName: string;
  startLine: number;
  endLine: number;
  hash: string;
  nodeCount: number;
  statementCount: number;
  evidence: string;
}

export interface ParsedAstEntry {
  filePath: string;
  language: string;
  content: string;
  lines: string[];
  program: AstNode;
  parsed?: ParsedFileInfo;
}

function makeGraphFindingId(ruleId: string, filePath: string, startLine: number, tag: string): string {
  const hash = createHash('sha256')
    .update(`${ruleId}::${filePath}::${startLine}::${tag}`)
    .digest('hex')
    .slice(0, 12);
  return `${ruleId}-${hash}`;
}

function safeEvidenceLine(lines: string[], lineNumber: number): string {
  return (lines[lineNumber - 1] ?? '').trim().slice(0, 180);
}

function detectDeadLocalFunctionsForFile(
  entry: ParsedAstEntry,
): { deadNames: string[]; findings: QualityFinding[] } {
  const rule = getQualityRule('QUAL-DEAD-001');
  const exportedLocals = new Set<string>();

  if (entry.parsed) {
    for (const fn of entry.parsed.functions) {
      if (fn.exported) exportedLocals.add(fn.name);
    }
    for (const exp of entry.parsed.exports) {
      exportedLocals.add(exp.name);
      if (exp.localName) exportedLocals.add(exp.localName);
    }
  }

  // Track top-level / inner non-exported FunctionDeclarations and count Identifier references
  const candidates: Array<{ name: string; idNode: AstNode; declLine: number; endLine: number }> = [];
  const declIdNodes = new Set<AstNode>();

  function collectCandidates(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const ch of node) collectCandidates(ch);
      return;
    }
    const n = node as AstNode;
    if (n.type === 'FunctionDeclaration' && n['id'] && typeof n['id'] === 'object') {
      const idNode = n['id'] as AstNode;
      const fnName = typeof idNode['name'] === 'string' ? idNode['name'] : '';
      if (fnName && !exportedLocals.has(fnName) && !fnName.startsWith('_')) {
        declIdNodes.add(idNode);
        candidates.push({
          name: fnName,
          idNode,
          declLine: getNodeLine(n),
          endLine: getNodeEndLine(n),
        });
      }
    }
    for (const [k, v] of Object.entries(n)) {
      if (
        k === 'loc' ||
        k === 'start' ||
        k === 'end' ||
        k === 'extra' ||
        k === 'leadingComments' ||
        k === 'trailingComments'
      ) {
        continue;
      }
      if (v && typeof v === 'object') collectCandidates(v);
    }
  }
  collectCandidates(entry.program);

  if (candidates.length === 0) return { deadNames: [], findings: [] };

  const candidateNameSet = new Set(candidates.map((c) => c.name));
  const referenceCounts = new Map<string, number>();

  function countIdentRefs(node: unknown, parentKey?: string, parentNode?: AstNode): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const ch of node) countIdentRefs(ch, parentKey, parentNode);
      return;
    }
    const n = node as AstNode;
    if (
      (n.type === 'Identifier' || n.type === 'JSXIdentifier') &&
      typeof n['name'] === 'string' &&
      candidateNameSet.has(n['name']) &&
      !declIdNodes.has(n)
    ) {
      // Exclude non-computed member property lookups like `obj.helper`
      const isNonComputedProp =
        parentNode &&
        (parentNode.type === 'MemberExpression' || parentNode.type === 'OptionalMemberExpression') &&
        parentKey === 'property' &&
        !parentNode['computed'];
      // Exclude object literal property keys `{ helper: 1 }` unless shorthand `{ helper }`
      const isObjKeyOnly =
        parentNode?.type === 'ObjectProperty' &&
        parentKey === 'key' &&
        !parentNode['shorthand'];

      if (!isNonComputedProp && !isObjKeyOnly) {
        const name = n['name'];
        referenceCounts.set(name, (referenceCounts.get(name) ?? 0) + 1);
      }
    }
    for (const [k, v] of Object.entries(n)) {
      if (
        k === 'loc' ||
        k === 'start' ||
        k === 'end' ||
        k === 'extra' ||
        k === 'leadingComments' ||
        k === 'trailingComments'
      ) {
        continue;
      }
      if (v && typeof v === 'object') countIdentRefs(v, k, n);
    }
  }
  countIdentRefs(entry.program);

  const deadNames: string[] = [];
  const findings: QualityFinding[] = [];
  for (const cand of candidates) {
    const refs = referenceCounts.get(cand.name) ?? 0;
    if (refs === 0) {
      deadNames.push(cand.name);
      findings.push({
        findingId: makeGraphFindingId(rule.ruleId, entry.filePath, cand.declLine, `dead_fn:${cand.name}`),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'quality',
        title: `Unused internal function \`${cand.name}()\``,
        category: rule.category,
        severity: 'low',
        confidence: 0.9,
        filePath: entry.filePath,
        startLine: cand.declLine,
        endLine: cand.endLine,
        evidence: safeEvidenceLine(entry.lines, cand.declLine),
        explanation: `Non-exported function \`${cand.name}\` is never referenced, called, passed as a callback, or exported in \`${entry.filePath}\`.`,
        maintainabilityImpact: rule.explanation,
        suggestedRefactoring: `Remove unused helper \`${cand.name}()\` or export it if intended for external consumption.`,
        remediationGuidance: rule.remediationGuidance,
        repairEligible: true,
        repairRisk: 'low',
        detectionMethod: 'ast_structural',
        manualReviewRequired: false,
        analysisLimitations:
          'Dynamic string-based lookups (e.g. eval or globalThis[name]) cannot be statically resolved.',
      });
    }
  }

  return { deadNames, findings };
}

function normalizeCycleRotation(nodesInCycle: string[]): string[] {
  if (nodesInCycle.length === 0) return [];
  let minIdx = 0;
  for (let i = 1; i < nodesInCycle.length; i++) {
    if (nodesInCycle[i].localeCompare(nodesInCycle[minIdx]) < 0) {
      minIdx = i;
    }
  }
  const rotated = [...nodesInCycle.slice(minIdx), ...nodesInCycle.slice(0, minIdx)];
  return [...rotated, rotated[0]];
}

export function analyzeDuplicationAndModuleGraph(
  parsedEntries: ParsedAstEntry[],
  intelligence: RepositoryIntelligenceResult,
  signal?: AbortSignal,
): {
  findings: QualityFinding[];
  moduleProfiles: ModuleCouplingProfile[];
  duplicateClustersFound: number;
  circularDependencyCount: number;
  deadLocalFunctionCount: number;
} {
  const findings: QualityFinding[] = [];
  const dupRule = getQualityRule('QUAL-DUP-001');
  const cycleRule = getQualityRule('QUAL-CYCLE-001');

  // 1. AST-normalized structural duplication detection across all parsed files
  const candidatesByHash = new Map<string, DuplicateCandidate[]>();
  for (const entry of parsedEntries) {
    if (signal?.aborted) break;
    try {
      const scopes = extractAllFunctionScopes(entry.program);
      for (const sc of scopes) {
        const body = sc.node['body'] as AstNode | undefined;
        if (!body) continue;
        const serialized = serializeNormalizedAst(body);
        if (serialized.statementCount < 6 || serialized.nodeCount < 45) continue;

        const hash = createHash('sha256').update(serialized.signature).digest('hex').slice(0, 16);
        const list = candidatesByHash.get(hash) ?? [];
        list.push({
          filePath: entry.filePath,
          functionName: sc.name,
          startLine: sc.startLine,
          endLine: sc.endLine,
          hash,
          nodeCount: serialized.nodeCount,
          statementCount: serialized.statementCount,
          evidence: safeEvidenceLine(entry.lines, sc.startLine),
        });
        candidatesByHash.set(hash, list);
      }
    } catch (err) {
      console.error('[PRISM Quality] Duplication analysis failed for file:', entry.filePath, err instanceof Error ? err.message : err);
    }
  }

  let duplicateClustersFound = 0;
  for (const [hash, group] of candidatesByHash.entries()) {
    if (group.length < 2) continue;
    // Skip nested scopes that resolve to overlapping range in same file
    const sorted = [...group].sort((a, b) =>
      a.filePath !== b.filePath ? a.filePath.localeCompare(b.filePath) : a.startLine - b.startLine,
    );
    const primary = sorted[0];
    const duplicates = sorted.slice(1).filter(
      (d) => !(d.filePath === primary.filePath && d.startLine <= primary.endLine && d.endLine >= primary.startLine),
    );
    if (duplicates.length === 0) continue;

    duplicateClustersFound += 1;
    for (const dup of duplicates) {
      const isCrossFile = dup.filePath !== primary.filePath;
      findings.push({
        findingId: makeGraphFindingId(dupRule.ruleId, dup.filePath, dup.startLine, hash),
        ruleId: dupRule.ruleId,
        ruleVersion: dupRule.version,
        agentId: 'quality',
        title: isCrossFile
          ? `Cross-file structurally duplicate logic in \`${dup.functionName}()\` (matches \`${primary.filePath}\`)`
          : `Structurally duplicate logic in \`${dup.functionName}()\` (matches \`${primary.functionName}()\`)`,
        category: dupRule.category,
        severity: dupRule.severity,
        confidence: dupRule.baseConfidence,
        filePath: dup.filePath,
        startLine: dup.startLine,
        endLine: dup.endLine,
        evidence: dup.evidence,
        explanation:
          `Normalized AST signature of \`${dup.functionName}()\` (${dup.statementCount} statements, ${dup.nodeCount} AST nodes) is structurally identical to \`${primary.functionName}()\` in \`${primary.filePath}:${primary.startLine}\` despite identifier/literal variations.`,
        maintainabilityImpact: dupRule.explanation,
        suggestedRefactoring: dupRule.suggestedRefactoring,
        remediationGuidance: `Extract shared logic from \`${primary.filePath}:${primary.startLine}\` and \`${dup.filePath}:${dup.startLine}\` into a reusable parameterized helper.`,
        repairEligible: true,
        repairRisk: 'medium',
        detectionMethod: 'ast_duplication',
        manualReviewRequired: false,
        analysisLimitations:
          'Flags structural clones with >= 6 statements; subtle semantic differences in external side effects should be checked during refactoring.',
        relatedFiles: [primary.filePath],
        measuredMetrics: {
          statementCount: dup.statementCount,
          astNodeCount: dup.nodeCount,
        },
      });
    }
  }

  // 2. Runtime circular dependency detection using Phase 1 ImportGraph (excluding type-only edges)
  const parsedByPath = new Map<string, ParsedFileInfo>(
    intelligence.parsedFiles.map((pf) => [pf.filePath, pf]),
  );
  const runtimeAdj = new Map<string, Array<{ target: string; line: number; spec: string }>>();
  const efferentCounts = new Map<string, number>();
  const afferentCounts = new Map<string, number>();

  for (const edge of intelligence.importGraph.edges) {
    efferentCounts.set(edge.sourceFile, (efferentCounts.get(edge.sourceFile) ?? 0) + 1);
    if (edge.resolutionStatus !== 'resolved_internal' || !edge.resolvedInternalFile) continue;

    const srcParsed = parsedByPath.get(edge.sourceFile);
    const matchingImp = srcParsed?.imports.find(
      (imp) => imp.source === edge.importedModule && imp.range.start.line === edge.line,
    );
    if (matchingImp?.isTypeOnly) {
      continue; // `import type` does not create a runtime module initialization cycle
    }

    const list = runtimeAdj.get(edge.sourceFile) ?? [];
    list.push({
      target: edge.resolvedInternalFile,
      line: edge.line,
      spec: edge.importedModule,
    });
    runtimeAdj.set(edge.sourceFile, list);
    afferentCounts.set(edge.resolvedInternalFile, (afferentCounts.get(edge.resolvedInternalFile) ?? 0) + 1);
  }

  const normalizedCycleKeys = new Set<string>();
  const cycleEdgesReported = new Set<string>();
  const fileCycles = new Map<string, string[]>();
  const allNodes = Array.from(new Set([...runtimeAdj.keys()])).sort();
  const visitedGlobal = new Set<string>();
  const onStack = new Map<string, number>();
  const stack: string[] = [];

  function dfsCycle(node: string): void {
    if (signal?.aborted) return;
    visitedGlobal.add(node);
    onStack.set(node, stack.length);
    stack.push(node);

    for (const edge of runtimeAdj.get(node) ?? []) {
      const next = edge.target;
      if (onStack.has(next)) {
        const startIdx = onStack.get(next)!;
        const rawCycle = stack.slice(startIdx);
        const canonical = normalizeCycleRotation(rawCycle);
        const cycleKey = canonical.join(' -> ');
        for (const cyNode of rawCycle) {
          if (!fileCycles.has(cyNode)) fileCycles.set(cyNode, canonical);
        }
        if (!normalizedCycleKeys.has(cycleKey)) {
          normalizedCycleKeys.add(cycleKey);
          const edgeReportKey = `${node}::${edge.line}::${next}`;
          if (!cycleEdgesReported.has(edgeReportKey)) {
            cycleEdgesReported.add(edgeReportKey);
            const astEntry = parsedEntries.find((e) => e.filePath === node);
            findings.push({
              findingId: makeGraphFindingId(cycleRule.ruleId, node, edge.line, cycleKey),
              ruleId: cycleRule.ruleId,
              ruleVersion: cycleRule.version,
              agentId: 'quality',
              title: `Circular runtime dependency detected (${canonical.length - 1}-module cycle)`,
              category: cycleRule.category,
              severity: cycleRule.severity,
              confidence: cycleRule.baseConfidence,
              filePath: node,
              startLine: edge.line,
              endLine: edge.line,
              evidence: astEntry ? safeEvidenceLine(astEntry.lines, edge.line) : `import ... from '${edge.spec}'`,
              explanation: `Runtime module import \`${node}\` -> \`${next}\` closes dependency cycle: ${cycleKey}.`,
              maintainabilityImpact: cycleRule.explanation,
              suggestedRefactoring: cycleRule.suggestedRefactoring,
              remediationGuidance: cycleRule.remediationGuidance,
              repairEligible: false,
              repairRisk: 'manual_only',
              detectionMethod: 'graph_coupling',
              manualReviewRequired: true,
              analysisLimitations:
                'Cycle detection inspects static ES/CommonJS runtime imports (`import type` edges are properly excluded). Dynamic computed imports cannot be traversed.',
              relatedFiles: canonical.slice(0, -1),
            });
          }
        }
      } else if (!visitedGlobal.has(next)) {
        dfsCycle(next);
      }
    }

    stack.pop();
    onStack.delete(node);
  }

  for (const node of allNodes) {
    if (!visitedGlobal.has(node)) {
      dfsCycle(node);
    }
  }

  // 3. Dead local functions & module coupling summaries
  let deadLocalFunctionCount = 0;
  const moduleProfiles: ModuleCouplingProfile[] = [];
  for (const entry of parsedEntries) {
    if (signal?.aborted) break;
    try {
      const deadResult = detectDeadLocalFunctionsForFile(entry);
      deadLocalFunctionCount += deadResult.deadNames.length;
      findings.push(...deadResult.findings);

      const cyPath = fileCycles.get(entry.filePath);
      moduleProfiles.push({
        filePath: entry.filePath,
        afferentCoupling: afferentCounts.get(entry.filePath) ?? 0,
        efferentCoupling: efferentCounts.get(entry.filePath) ?? 0,
        inCircularCycle: Boolean(cyPath),
        cyclePath: cyPath,
        deadLocalFunctions: deadResult.deadNames,
      });
    } catch (err) {
      console.error('[PRISM Quality] Dead-function/coupling analysis failed for file:', entry.filePath, err instanceof Error ? err.message : err);
    }
  }

  return {
    findings,
    moduleProfiles,
    duplicateClustersFound,
    circularDependencyCount: normalizedCycleKeys.size,
    deadLocalFunctionCount,
  };
}
