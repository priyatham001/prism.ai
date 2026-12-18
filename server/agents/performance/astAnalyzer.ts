import crypto from 'node:crypto';
import type {
  AstNode,
  ImportGraph,
  RepositoryIntelligenceResult,
  ScannedFileEntry,
  SymbolIndex,
} from '../../intelligence/index.ts';
import { parseRawAstProgram } from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import {
  type AnalyzedFunctionAst,
  type LoopNodeInfo,
  astSlice,
  getNodeCol,
  getNodeEndLine,
  getNodeLine,
  profileFileComplexities,
} from './complexityAnalyzer.ts';
import { getPerformanceRule } from './rules.ts';
import type {
  ComplexityAssessment,
  FunctionComplexityProfile,
  PerformanceFinding,
  PerformanceSeverity,
  UnresolvedLoopCall,
} from './types.ts';

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments']);
const LINEAR_SEARCH_WITH_CB = new Set(['find', 'filter', 'some']);
const LINEAR_SEARCH_VALUE_ARG = new Set(['includes', 'indexOf']);
const BLOCKING_SYNC_APIS = new Set([
  'readFileSync',
  'writeFileSync',
  'readdirSync',
  'statSync',
  'appendFileSync',
  'execSync',
  'spawnSync',
  'execFileSync',
]);
const DB_RECEIVER_RE = /(?:db|pool|conn|connection|client|prisma|knex|sequelize|mongoose|sqlite|cursor|repo|repository|store)$/i;
const DB_METHOD_RE = /^(?:query|execute|executeQuery|raw|findMany|findFirst|findUnique|findOne|find|aggregate|insert|update|delete|save|create|all|get|run)$/i;
const HTTP_CALLEE_RE = /^(?:fetch|axios(?:\.(?:get|post|put|patch|delete|request))?|got(?:\.(?:get|post|put|patch|delete))?|http\.(?:get|request)|https\.(?:get|request))$/;
const CLI_OR_TOOL_PATH_RE = /(^|\/)(?:cli|bin|scripts|tools|migrations|seed|build)(?:\/|\.|$)|(?:vite|rollup|webpack|esbuild|jest|vitest)\.config\.|(?:^|\/)[^/]*cli[^/]*\.(?:ts|js|mjs|cjs)$/i;
const SERVER_OR_HANDLER_PATH_RE = /(^|\/)(?:routes?|controllers?|handlers?|api|server|middleware|services?)(?:\/|$)/i;

interface FunctionPerfSummary {
  filePath: string;
  name: string;
  complexity: ComplexityAssessment;
  performsDbIo: boolean;
  dbSampleExpr: string | null;
  performsHttpIo: boolean;
  httpSampleExpr: string | null;
  performsSort: boolean;
}

interface PerfContext {
  intelligence: RepositoryIntelligenceResult;
  filesByPath: Map<string, ScannedFileEntry>;
  parsedAsts: Map<string, AstNode>;
  complexitiesByFile: Map<string, AnalyzedFunctionAst[]>;
  summariesByFile: Map<string, Map<string, FunctionPerfSummary>>;
}

function makeFindingId(ruleId: string, filePath: string, line: number, extra: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${ruleId}::${filePath}::${line}::${extra}`)
    .digest('hex')
    .slice(0, 12);
  return `perf_${hash}`;
}

function safeEvidenceLine(lines: string[], line: number): string {
  const raw = (lines[Math.max(0, line - 1)] || '').trim();
  return redactSecretsInText(raw).text.slice(0, 220);
}

function getCalleePath(node: unknown, code: string): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') return n['name'];
  if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
    const obj = getCalleePath(n['object'], code);
    const prop = n['property'] as AstNode | undefined;
    const pName =
      prop?.type === 'Identifier' && typeof prop['name'] === 'string'
        ? prop['name']
        : '';
    return obj && pName ? `${obj}.${pName}` : obj || pName;
  }
  return astSlice(code, n).slice(0, 90);
}

function collectIdentNames(node: unknown, out = new Set<string>()): Set<string> {
  if (!node || typeof node !== 'object') return out;
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') {
    out.add(n['name']);
    return out;
  }
  for (const [k, v] of Object.entries(n)) {
    if (SKIP_KEYS.has(k) || !v) continue;
    if (Array.isArray(v)) {
      for (const ch of v) collectIdentNames(ch, out);
    } else if (typeof v === 'object') {
      collectIdentNames(v, out);
    }
  }
  return out;
}

function walkSubtree(root: unknown, visitor: (node: AstNode, ancestors: AstNode[]) => void): void {
  const seen = new Set<object>();
  const stack: AstNode[] = [];
  function walk(node: unknown): void {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const n = node as AstNode;
    visitor(n, stack);
    stack.push(n);
    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v) continue;
      if (Array.isArray(v)) {
        for (const ch of v) walk(ch);
      } else if (typeof v === 'object') {
        walk(v);
      }
    }
    stack.pop();
  }
  walk(root);
}

function isDatabaseCall(cp: string, node: AstNode, code: string): boolean {
  const parts = cp.split('.');
  const method = parts[parts.length - 1] || '';
  if (!DB_METHOD_RE.test(method)) return false;
  if (parts.length < 2) return false;
  const receiver = parts[parts.length - 2] || '';
  if (DB_RECEIVER_RE.test(receiver) || /prisma\./i.test(cp)) return true;

  // Also check if arg0 is a SQL query string
  const args = Array.isArray(node['arguments']) ? (node['arguments'] as AstNode[]) : [];
  if (args[0]) {
    const argSrc = astSlice(code, args[0]);
    if (/\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(argSrc)) return true;
  }
  return false;
}

function resolveHelperCall(
  sourceFile: string,
  cp: string,
  ctx: PerfContext,
  importGraph: ImportGraph,
  symbolIndex: SymbolIndex,
): { targetFile: string; targetName: string; internalImport: boolean; externalImport: boolean } | null {
  const bare = cp.split('.')[0];
  if (!bare) return null;

  // Same-file helper check
  const localFns = ctx.summariesByFile.get(sourceFile);
  if (localFns?.has(bare)) {
    return { targetFile: sourceFile, targetName: bare, internalImport: true, externalImport: false };
  }

  // Imported symbol via AST + Phase 1 ImportGraph
  const program = ctx.parsedAsts.get(sourceFile);
  if (!program) return null;
  const body = Array.isArray(program['body']) ? (program['body'] as AstNode[]) : [];

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const modSrc = (stmt['source'] as AstNode | undefined)?.['value'];
    if (typeof modSrc !== 'string') continue;

    const specs = Array.isArray(stmt['specifiers']) ? (stmt['specifiers'] as AstNode[]) : [];
    for (const sp of specs) {
      const localName = (sp['local'] as AstNode | undefined)?.['name'];
      if (localName !== bare) continue;

      const edge = importGraph.edges.find(
        (e) => e.sourceFile === sourceFile && e.importedModule === modSrc,
      );
      if (!edge) continue;
      if (edge.resolutionStatus === 'resolved_internal' && edge.resolvedInternalFile) {
        const importedName =
          sp.type === 'ImportDefaultSpecifier'
            ? 'default'
            : String((sp['imported'] as AstNode | undefined)?.['name'] || localName);
        return {
          targetFile: edge.resolvedInternalFile,
          targetName: importedName,
          internalImport: true,
          externalImport: false,
        };
      }
      if (edge.resolutionStatus === 'unresolved') {
        return {
          targetFile: modSrc,
          targetName: bare,
          internalImport: false,
          externalImport: false,
        };
      }
      return {
        targetFile: modSrc,
        targetName: bare,
        internalImport: false,
        externalImport: true,
      };
    }
  }

  void symbolIndex;
  return null;
}

function buildFunctionPerfSummaries(ctx: PerfContext): void {
  for (const [filePath, program] of ctx.parsedAsts.entries()) {
    const code = ctx.filesByPath.get(filePath)?.content || '';
    const { functions } = profileFileComplexities(filePath, program, code);
    ctx.complexitiesByFile.set(filePath, functions);

    const summaryMap = new Map<string, FunctionPerfSummary>();
    for (const fn of functions) {
      let performsDbIo = false;
      let dbSampleExpr: string | null = null;
      let performsHttpIo = false;
      let httpSampleExpr: string | null = null;
      let performsSort = false;

      walkSubtree(fn.node, (n) => {
        if (n !== fn.node && (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration')) {
          return;
        }
        if (n.type === 'CallExpression') {
          const cp = getCalleePath(n['callee'], code);
          const method = cp.split('.').pop() || '';
          if (isDatabaseCall(cp, n, code)) {
            performsDbIo = true;
            if (!dbSampleExpr) dbSampleExpr = astSlice(code, n).slice(0, 120);
          }
          if (HTTP_CALLEE_RE.test(cp)) {
            performsHttpIo = true;
            if (!httpSampleExpr) httpSampleExpr = astSlice(code, n).slice(0, 120);
          }
          if (method === 'sort') {
            performsSort = true;
          }
        }
      });

      if (fn.name && fn.name !== 'anonymous') {
        summaryMap.set(fn.name, {
          filePath,
          name: fn.name,
          complexity: fn.complexity,
          performsDbIo,
          dbSampleExpr,
          performsHttpIo,
          httpSampleExpr,
          performsSort,
        });
      }
    }
    ctx.summariesByFile.set(filePath, summaryMap);
  }
}

function isServerHandlerContext(filePath: string, code: string, fnNode: AstNode): boolean {
  if (code.startsWith('#!/') && !/\bapp\.(get|post|put|patch|delete)\b|createServer/.test(code)) {
    return false;
  }
  if (CLI_OR_TOOL_PATH_RE.test(filePath) && !SERVER_OR_HANDLER_PATH_RE.test(filePath)) {
    return false;
  }
  if (SERVER_OR_HANDLER_PATH_RE.test(filePath)) {
    return true;
  }
  const fnSrc = astSlice(code, fnNode);
  if (/\(\s*req\b[^)]*,\s*res\b/.test(fnSrc) || /\b(?:app|router)\.(?:get|post|put|patch|delete)\s*\(/.test(code)) {
    return true;
  }
  // If generic module contains express/http server imports
  if (/from\s+['"](?:express|fastify|koa|node:http)['"]/.test(code)) {
    return true;
  }
  return false;
}

function analyzeAstFilePerformance(
  filePath: string,
  program: AstNode,
  entry: ScannedFileEntry,
  ctx: PerfContext,
  findings: PerformanceFinding[],
  unresolvedLoopCalls: UnresolvedLoopCall[],
): void {
  const code = entry.content || '';
  const lines = code.split(/\r?\n/);
  const fnList = ctx.complexitiesByFile.get(filePath) || [];
  const dedupKeys = new Set<string>();

  type PerfFindingDraft = Omit<PerformanceFinding, 'remediationGuidance'> & {
    remediationGuidance?: string;
  };
  const pushFinding = (draft: PerfFindingDraft) => {
    const f: PerformanceFinding = {
      ...draft,
      remediationGuidance: draft.remediationGuidance ?? draft.suggestedOptimization,
    };
    const k = `${f.ruleId}::${f.startLine}`;
    if (dedupKeys.has(k)) return;
    dedupKeys.add(k);
    findings.push(f);
  };

  for (const fn of fnList) {
    // 1. Structural Nested Loops & Complexity Checks (ignore tiny constant-bounded loops!)
    if (!fn.complexity.fixedBoundOnly && fn.complexity.loopDepth >= 2) {
      const deepestLoop = fn.loops.reduce<LoopNodeInfo | null>(
        (best, cur) =>
          !cur.isFixedSmallBound && (!best || cur.nonFixedDepth > best.nonFixedDepth)
            ? cur
            : best,
        null,
      );
      if (deepestLoop && deepestLoop.nonFixedDepth >= 2) {
        const rule = getPerformanceRule('PERF-COMPLEXITY-001');
        const severity: PerformanceSeverity =
          deepestLoop.nonFixedDepth >= 3 ? 'high' : 'medium';
        pushFinding({
          findingId: makeFindingId(rule.ruleId, filePath, deepestLoop.line, fn.name),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'performance',
          title: `${rule.title} (${fn.complexity.bigO})`,
          category: rule.category,
          severity,
          confidence: deepestLoop.nonFixedDepth >= 3 ? 0.91 : rule.baseConfidence,
          filePath,
          startLine: deepestLoop.line,
          endLine: deepestLoop.endLine,
          startColumn: deepestLoop.column,
          evidence: safeEvidenceLine(lines, deepestLoop.line),
          explanation: `Function "${fn.name}" nests dynamic loops to depth ${deepestLoop.nonFixedDepth} (${fn.complexity.bigO} ${fn.complexity.certainty}). ${fn.complexity.details}`,
          estimatedComplexity: fn.complexity,
          detectionMethod: 'ast_complexity',
          performanceImpact: `Runtime degrades as ${fn.complexity.bigO} when input collections grow.`,
          suggestedOptimization: rule.remediationGuidance,
          repairEligible: rule.repairEligible,
          repairRisk: rule.repairRisk,
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: deepestLoop.nonFixedDepth >= 3,
          analysisLimitations:
            'Static AST complexity estimate assumes collection sizes are unbounded at runtime.',
        });
      }
    }

    // 2. Sequential loops over identical collection identifier
    const topLoopsByTarget = new Map<string, LoopNodeInfo[]>();
    for (const lp of fn.loops) {
      if (lp.depth === 1 && !lp.isFixedSmallBound && lp.targetCollection && lp.targetCollection !== '[literal]') {
        const list = topLoopsByTarget.get(lp.targetCollection) || [];
        list.push(lp);
        topLoopsByTarget.set(lp.targetCollection, list);
      }
    }
    for (const [target, list] of topLoopsByTarget.entries()) {
      if (list.length >= 3) {
        const rule = getPerformanceRule('PERF-COMPLEXITY-002');
        const first = list[0];
        pushFinding({
          findingId: makeFindingId(rule.ruleId, filePath, first.line, target),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'performance',
          title: `${rule.title} (${list.length} passes over "${target}")`,
          category: rule.category,
          severity: rule.severity,
          confidence: rule.baseConfidence,
          filePath,
          startLine: first.line,
          endLine: list[list.length - 1].endLine,
          startColumn: first.column,
          evidence: safeEvidenceLine(lines, first.line),
          explanation: `Function "${fn.name}" traverses "${target}" in ${list.length} separate sequential loops (lines ${list.map((l) => l.line).join(', ')}).`,
          estimatedComplexity: fn.complexity,
          detectionMethod: 'ast_complexity',
          performanceImpact: 'Multiple linear traversals increase CPU cache misses and loop overhead.',
          suggestedOptimization: rule.suggestedTransformation,
          repairEligible: rule.repairEligible,
          repairRisk: rule.repairRisk,
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: false,
          analysisLimitations: 'Loop fusion requires preserving any side-effect ordering between passes.',
        });
      }
    }

    // 3. Exponential recursion or missing identifiable base case
    if (
      fn.complexity.recursive &&
      (fn.complexity.recursiveBranchingFactor >= 2 || !fn.complexity.hasIdentifiableBaseCase)
    ) {
      const rule = getPerformanceRule('PERF-RECURSION-001');
      pushFinding({
        findingId: makeFindingId(rule.ruleId, filePath, fn.startLine, fn.name),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'performance',
        title:
          fn.complexity.recursiveBranchingFactor >= 2
            ? `Potential exponential multi-branch recursion in "${fn.name}" (${fn.complexity.bigO})`
            : `Recursive function "${fn.name}" lacks identifiable base-case return guard`,
        category: rule.category,
        severity: rule.severity,
        confidence: rule.baseConfidence,
        filePath,
        startLine: fn.startLine,
        endLine: fn.endLine,
        evidence: safeEvidenceLine(lines, fn.startLine),
        explanation: fn.complexity.details,
        estimatedComplexity: fn.complexity,
        detectionMethod: 'ast_complexity',
        performanceImpact:
          fn.complexity.recursiveBranchingFactor >= 2
            ? 'Un-memoized multi-branch recursion grows exponentially (O(2^n)) cleanly exhausting CPU budgets.'
            : 'Recursion without an obvious base-case guard risks unbounded call-stack growth.',
        suggestedOptimization: rule.remediationGuidance,
        repairEligible: rule.repairEligible,
        repairRisk: rule.repairRisk,
        suggestedTransformation: rule.suggestedTransformation,
        manualReviewRequired: true,
        analysisLimitations:
          'Static AST inspection cannot guarantee whether indirect invariants terminate recursion inside called helpers.',
      });
    }

    // 4. Inspect operations enclosed in non-fixed loops
    const isServerCtx = isServerHandlerContext(filePath, code, fn.node);
    const fnQueriesSeen = new Map<string, number>();

    walkSubtree(fn.node, (n, ancestors) => {
      if (n !== fn.node && (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration')) {
        return;
      }

      // Compute enclosing non-fixed loop info
      const enclosingNonFixedLoops = fn.loops.filter(
        (lp) =>
          !lp.isFixedSmallBound &&
          lp.node !== n &&
          ancestors.includes(lp.node),
      );
      const insideLoop = enclosingNonFixedLoops.length > 0;
      const line = getNodeLine(n);
      const endLine = getNodeEndLine(n);
      const col = getNodeCol(n);

      // Large intermediate array chain detection: .filter(...).map(...).filter(...) (>= 3 chained calls)
      if (n.type === 'CallExpression' && !(ancestors[ancestors.length - 1]?.type === 'MemberExpression')) {
        let chainLen = 0;
        let cur: AstNode | undefined = n;
        while (cur && cur.type === 'CallExpression') {
          const ce = cur['callee'] as AstNode | undefined;
          if (ce?.type !== 'MemberExpression') break;
          const m = (ce['property'] as AstNode | undefined)?.['name'];
          if (typeof m !== 'string' || !['filter', 'map', 'flatMap', 'reduce', 'sort', 'slice'].includes(m)) {
            break;
          }
          chainLen += 1;
          cur = ce['object'] as AstNode | undefined;
        }
        if (chainLen >= 3) {
          const rule = getPerformanceRule('PERF-COMPLEXITY-002');
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, `chain_${chainLen}`),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'performance',
            title: `Chained array pipeline creates ${chainLen} intermediate array passes`,
            category: 'array_operation',
            severity: 'low',
            confidence: 0.82,
            filePath,
            startLine: line,
            endLine,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: `${chainLen} chained array methods allocate temporary arrays at each stage.`,
            estimatedComplexity: fn.complexity,
            detectionMethod: 'ast_pattern',
            performanceImpact: 'Reduces memory locality and increases transient GC allocations on large arrays.',
            suggestedOptimization: rule.remediationGuidance,
            repairEligible: rule.repairEligible,
            repairRisk: rule.repairRisk,
            suggestedTransformation: rule.suggestedTransformation,
            manualReviewRequired: false,
            analysisLimitations: 'Impact depends on runtime array length.',
          });
        }
      }

      if (n.type === 'CallExpression') {
        const cp = getCalleePath(n['callee'], code);
        const method = cp.split('.').pop() || '';
        const args = Array.isArray(n['arguments']) ? (n['arguments'] as AstNode[]) : [];

        // String / object clone anti-patterns
        if (
          cp === 'JSON.parse' &&
          args[0]?.type === 'CallExpression' &&
          getCalleePath((args[0] as AstNode)['callee'], code) === 'JSON.stringify'
        ) {
          const rule = getPerformanceRule('PERF-STRING-001');
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, 'json_clone'),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'performance',
            title: 'Expensive JSON.parse(JSON.stringify(...)) deep clone',
            category: rule.category,
            severity: insideLoop ? 'high' : rule.severity,
            confidence: 0.94,
            filePath,
            startLine: line,
            endLine,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: rule.explanation,
            detectionMethod: 'ast_pattern',
            performanceImpact: 'Full JSON serialize + parse blocks JS execution proportionally to object graph size.',
            suggestedOptimization: 'Use structuredClone() or shallow immutable updates.',
            repairEligible: true,
            repairRisk: 'low',
            suggestedTransformation: 'Replace JSON.parse(JSON.stringify(x)) with structuredClone(x).',
            manualReviewRequired: false,
            analysisLimitations: 'structuredClone skips functions/symbols just like JSON cloning.',
          });
        }

        // Server blocking I/O
        if (BLOCKING_SYNC_APIS.has(method) && isServerCtx) {
          const rule = getPerformanceRule('PERF-BLOCKING-001');
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, method),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'performance',
            title: `${rule.title} (${method})`,
            category: rule.category,
            severity: rule.severity,
            confidence: rule.baseConfidence,
            filePath,
            startLine: line,
            endLine,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: `Blocking synchronous API "${method}" called inside server/handler file "${filePath}".`,
            detectionMethod: 'ast_pattern',
            performanceImpact: rule.explanation,
            suggestedOptimization: rule.remediationGuidance,
            repairEligible: rule.repairEligible,
            repairRisk: rule.repairRisk,
            suggestedTransformation: rule.suggestedTransformation,
            manualReviewRequired: false,
            analysisLimitations: 'Startup-only configuration reads before app.listen() are lower risk than per-request handlers.',
          });
        }

        // Duplicate identical query inside same function scope
        if (isDatabaseCall(cp, n, code) && args[0]) {
          const sig = `${cp}:${astSlice(code, args[0]).slice(0, 100)}`;
          if (!insideLoop && fnQueriesSeen.has(sig)) {
            const rule = getPerformanceRule('PERF-DB-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, 'dup_db'),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'performance',
              title: 'Repeated identical database query in same function',
              category: rule.category,
              severity: 'medium',
              confidence: 0.84,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `Database query (${sig}) already executed at line ${fnQueriesSeen.get(sig)} in "${fn.name}".`,
              detectionMethod: 'ast_pattern',
              performanceImpact: 'Redundant DB round trip adds latency and connection pool contention.',
              suggestedOptimization: 'Reuse the fetched result or cache within function scope.',
              repairEligible: false,
              repairRisk: 'manual_only',
              suggestedTransformation: 'Reuse previously fetched result variable if row state did not mutate.',
              manualReviewRequired: true,
              analysisLimitations: 'Intervening mutations could intentionally require re-reading fresh state.',
            });
          } else {
            fnQueriesSeen.set(sig, line);
          }
        }

        if (insideLoop) {
          // Linear array lookup inside loop
          if (LINEAR_SEARCH_WITH_CB.has(method)) {
            const rule = getPerformanceRule('PERF-LOOP-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, method),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'performance',
              title: `${rule.title} (.${method} inside loop)`,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `.${method}() executes inside loop line ${enclosingNonFixedLoops[0].line}, scaling as O(n * m).`,
              estimatedComplexity: {
                ...fn.complexity,
                bigO: 'O(n * m)',
                certainty: 'potential',
              },
              detectionMethod: 'ast_pattern',
              performanceImpact: rule.explanation,
              suggestedOptimization: rule.remediationGuidance,
              repairEligible: true,
              repairRisk: 'low',
              suggestedTransformation: rule.suggestedTransformation,
              manualReviewRequired: false,
              analysisLimitations: 'Exact runtime speedup depends on inner collection cardinality.',
            });
          } else if (LINEAR_SEARCH_VALUE_ARG.has(method) && args.length >= 1) {
            // Skip tiny string-character checks like line.includes('foo')
            const arg0Type = args[0].type;
            const calleeObjSrc = astSlice(code, (n['callee'] as AstNode)?.['object']).toLowerCase();
            const looksLikeStringObj = /(str|text|line|msg|content|path|name|sql|html)$/.test(calleeObjSrc);
            if (!looksLikeStringObj && arg0Type !== 'StringLiteral') {
              const rule = getPerformanceRule('PERF-LOOP-001');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, method),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'performance',
                title: `${rule.title} (.${method} inside loop)`,
                category: rule.category,
                severity: rule.severity,
                confidence: 0.86,
                filePath,
                startLine: line,
                endLine,
                startColumn: col,
                evidence: safeEvidenceLine(lines, line),
                explanation: `.${method}() performs linear equality scan inside loop line ${enclosingNonFixedLoops[0].line}.`,
                estimatedComplexity: {
                  ...fn.complexity,
                  bigO: 'O(n * m)',
                  certainty: 'potential',
                },
                detectionMethod: 'ast_pattern',
                performanceImpact: rule.explanation,
                suggestedOptimization: 'Convert lookup array to a Set once outside the loop for O(1) .has() checks.',
                repairEligible: true,
                repairRisk: 'low',
                suggestedTransformation: rule.suggestedTransformation,
                manualReviewRequired: false,
                analysisLimitations: 'Assumes receiver is an array rather than a dynamic string.',
              });
            }
          }

          // Repeated .sort() inside loop
          if (method === 'sort') {
            const rule = getPerformanceRule('PERF-LOOP-002');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, 'sort'),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'performance',
              title: rule.title,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `Array .sort() called inside loop line ${enclosingNonFixedLoops[0].line}.`,
              estimatedComplexity: {
                ...fn.complexity,
                bigO: 'O(n * m log m)',
                certainty: 'potential',
              },
              detectionMethod: 'ast_pattern',
              performanceImpact: rule.explanation,
              suggestedOptimization: rule.remediationGuidance,
              repairEligible: false,
              repairRisk: 'high',
              suggestedTransformation: rule.suggestedTransformation,
              manualReviewRequired: true,
              analysisLimitations: 'Must verify whether the sorted array varies per outer iteration.',
            });
          }

          // Direct DB query inside loop
          if (isDatabaseCall(cp, n, code)) {
            const rule = getPerformanceRule('PERF-DB-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, cp),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'performance',
              title: `${rule.title} (Potential N+1 query)`,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `Database operation "${cp}(...)" executes inside loop line ${enclosingNonFixedLoops[0].line} (potential N+1 query pattern).`,
              detectionMethod: 'ast_call_graph',
              performanceImpact: rule.explanation,
              suggestedOptimization: rule.remediationGuidance,
              repairEligible: false,
              repairRisk: 'manual_only',
              suggestedTransformation: rule.suggestedTransformation,
              manualReviewRequired: true,
              analysisLimitations: 'Database query inside a loop may be intentional for small bounded batches or ordered transactions.',
            });
          }

          // Direct HTTP request inside loop
          if (HTTP_CALLEE_RE.test(cp)) {
            const rule = getPerformanceRule('PERF-IO-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, cp),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'performance',
              title: rule.title,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine,
              startColumn: col,
              evidence: safeEvidenceLine(lines, line),
              explanation: `Network request "${cp}(...)" executed inside loop line ${enclosingNonFixedLoops[0].line}.`,
              detectionMethod: 'ast_call_graph',
              performanceImpact: rule.explanation,
              suggestedOptimization: rule.remediationGuidance,
              repairEligible: true,
              repairRisk: 'medium',
              suggestedTransformation: rule.suggestedTransformation,
              manualReviewRequired: false,
              analysisLimitations: 'Rate-limited APIs may require bounded concurrency rather than unbounded Promise.all().',
            });
          }

          // Cross-file / inter-procedural helper calls inside loop
          const resolved = resolveHelperCall(
            filePath,
            cp,
            ctx,
            ctx.intelligence.importGraph,
            ctx.intelligence.symbolIndex,
          );
          if (resolved) {
            if (resolved.internalImport) {
              const targetSummary = ctx.summariesByFile
                .get(resolved.targetFile)
                ?.get(resolved.targetName);
              if (targetSummary) {
                const chain = [`${filePath}:${fn.name}`, `${resolved.targetFile}:${resolved.targetName}`];
                if (targetSummary.performsDbIo) {
                  const rule = getPerformanceRule('PERF-DB-001');
                  pushFinding({
                    findingId: makeFindingId(rule.ruleId, filePath, line, `xfile_db_${resolved.targetName}`),
                    ruleId: rule.ruleId,
                    ruleVersion: rule.version,
                    agentId: 'performance',
                    title: `Potential cross-file N+1 DB call via ${resolved.targetName}() inside loop`,
                    category: rule.category,
                    severity: 'high',
                    confidence: 0.89,
                    filePath,
                    startLine: line,
                    endLine,
                    startColumn: col,
                    evidence: safeEvidenceLine(lines, line),
                    explanation: `Loop in "${fn.name}" calls "${resolved.targetName}()" (${resolved.targetFile}), which executes database operation (${targetSummary.dbSampleExpr}).`,
                    detectionMethod: 'ast_call_graph',
                    performanceImpact: rule.explanation,
                    suggestedOptimization: rule.remediationGuidance,
                    repairEligible: false,
                    repairRisk: 'manual_only',
                    suggestedTransformation: rule.suggestedTransformation,
                    manualReviewRequired: true,
                    analysisLimitations: 'Cross-file static trace cannot confirm runtime loop iteration count.',
                    crossFileCallChain: chain,
                  });
                } else if (targetSummary.performsHttpIo) {
                  const rule = getPerformanceRule('PERF-IO-001');
                  pushFinding({
                    findingId: makeFindingId(rule.ruleId, filePath, line, `xfile_io_${resolved.targetName}`),
                    ruleId: rule.ruleId,
                    ruleVersion: rule.version,
                    agentId: 'performance',
                    title: `Cross-file HTTP request via ${resolved.targetName}() inside loop`,
                    category: rule.category,
                    severity: 'high',
                    confidence: 0.88,
                    filePath,
                    startLine: line,
                    endLine,
                    startColumn: col,
                    evidence: safeEvidenceLine(lines, line),
                    explanation: `Loop calls "${resolved.targetName}()" (${resolved.targetFile}), which executes "${targetSummary.httpSampleExpr}".`,
                    detectionMethod: 'ast_call_graph',
                    performanceImpact: rule.explanation,
                    suggestedOptimization: rule.remediationGuidance,
                    repairEligible: true,
                    repairRisk: 'medium',
                    suggestedTransformation: rule.suggestedTransformation,
                    manualReviewRequired: false,
                    analysisLimitations: 'Requires API server concurrency limits check.',
                    crossFileCallChain: chain,
                  });
                } else if (
                  !targetSummary.complexity.fixedBoundOnly &&
                  targetSummary.complexity.loopDepth >= 1
                ) {
                  const rule = getPerformanceRule('PERF-COMPLEXITY-001');
                  pushFinding({
                    findingId: makeFindingId(rule.ruleId, filePath, line, `xfile_loop_${resolved.targetName}`),
                    ruleId: rule.ruleId,
                    ruleVersion: rule.version,
                    agentId: 'performance',
                    title: `Cross-file nested loop complexity via ${resolved.targetName}() inside loop`,
                    category: rule.category,
                    severity: targetSummary.complexity.loopDepth >= 2 ? 'high' : 'medium',
                    confidence: 0.84,
                    filePath,
                    startLine: line,
                    endLine,
                    startColumn: col,
                    evidence: safeEvidenceLine(lines, line),
                    explanation: `Loop in "${fn.name}" invokes "${resolved.targetName}()" (${resolved.targetFile}, complexity ${targetSummary.complexity.bigO}), creating potential quadratic or higher scaling across functions.`,
                    estimatedComplexity: {
                      ...targetSummary.complexity,
                      bigO: targetSummary.complexity.loopDepth >= 2 ? `O(n^${targetSummary.complexity.loopDepth + 1})` : 'O(n^2)',
                      certainty: 'potential',
                    },
                    detectionMethod: 'ast_call_graph',
                    performanceImpact: 'Nested cross-function traversal multiplies outer iterations by inner helper complexity.',
                    suggestedOptimization: 'Batch or pre-index inputs passed to the helper outside the loop.',
                    repairEligible: false,
                    repairRisk: 'manual_only',
                    suggestedTransformation: 'Refactor helper to accept batched Map/Set lookup or bulk input.',
                    manualReviewRequired: true,
                    analysisLimitations: 'Cross-file static complexity estimate assumes non-trivial input sizes at both call sites.',
                    crossFileCallChain: chain,
                  });
                }
              }
            } else if (!resolved.externalImport) {
              // Explicitly report unresolved internal import called inside loop!
              unresolvedLoopCalls.push({
                filePath,
                caller: fn.name,
                callee: cp,
                line,
                note: `Loop invokes unresolved imported helper "${cp}" (${resolved.targetFile}); target source unavailable in workspace AST.`,
              });
            }
          }
        }
      }

      // Loop string +=, array spread, and new RegExp() inside loops
      if (insideLoop) {
        if (n.type === 'AssignmentExpression' && n['operator'] === '+=') {
          const lhs = n['left'] as AstNode | undefined;
          const rhs = n['right'] as AstNode | undefined;
          if (lhs?.type === 'Identifier' && rhs) {
            const rhsStr = astSlice(code, rhs);
            const looksLikeStringConcat =
              rhs.type === 'TemplateLiteral' ||
              rhs.type === 'StringLiteral' ||
              (rhs.type === 'BinaryExpression' && rhs['operator'] === '+' && /['"`]/.test(rhsStr));
            if (looksLikeStringConcat) {
              const rule = getPerformanceRule('PERF-STRING-001');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, 'str_concat'),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'performance',
                title: 'Repeated string += concatenation inside loop',
                category: rule.category,
                severity: 'low',
                confidence: 0.82,
                filePath,
                startLine: line,
                endLine,
                startColumn: col,
                evidence: safeEvidenceLine(lines, line),
                explanation: `Repeated string concatenation (+=) on "${String(lhs['name'])}" inside loop line ${enclosingNonFixedLoops[0].line}.`,
                detectionMethod: 'ast_pattern',
                performanceImpact: 'Creates repeated intermediate string copies across large iterations.',
                suggestedOptimization: 'Push chunks into an array and call .join("") after the loop.',
                repairEligible: true,
                repairRisk: 'low',
                suggestedTransformation: 'Accumulate string fragments in string[] and join after loop.',
                manualReviewRequired: false,
                analysisLimitations: 'V8 rope optimization mitigates small iterations; largest gains appear on large multi-thousand-line builders.',
              });
            }
          }
        } else if (n.type === 'AssignmentExpression' && n['operator'] === '=') {
          const lhs = n['left'] as AstNode | undefined;
          const rhs = n['right'] as AstNode | undefined;
          if (lhs?.type === 'Identifier' && rhs) {
            const lhsName = String(lhs['name']);
            const isSpreadAccum =
              rhs.type === 'ArrayExpression' &&
              Array.isArray(rhs['elements']) &&
              (rhs['elements'] as AstNode[]).some(
                (el) =>
                  el?.type === 'SpreadElement' &&
                  (el['argument'] as AstNode | undefined)?.['name'] === lhsName,
              );
            const isConcatAccum =
              rhs.type === 'CallExpression' &&
              getCalleePath(rhs['callee'], code) === `${lhsName}.concat`;
            if (isSpreadAccum || isConcatAccum) {
              const rule = getPerformanceRule('PERF-ARRAY-001');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, lhsName),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'performance',
                title: rule.title,
                category: rule.category,
                severity: rule.severity,
                confidence: rule.baseConfidence,
                filePath,
                startLine: line,
                endLine,
                startColumn: col,
                evidence: safeEvidenceLine(lines, line),
                explanation: `Reassigning "${lhsName}" via ${isSpreadAccum ? `[...${lhsName}, ...]` : `${lhsName}.concat(...)`} inside loop copies the growing prefix on every iteration (O(n^2)).`,
                estimatedComplexity: { ...fn.complexity, bigO: 'O(n^2)', certainty: 'confirmed_structural' },
                detectionMethod: 'ast_pattern',
                performanceImpact: rule.explanation,
                suggestedOptimization: rule.remediationGuidance,
                repairEligible: true,
                repairRisk: 'low',
                suggestedTransformation: rule.suggestedTransformation,
                manualReviewRequired: false,
                analysisLimitations: 'None on local accumulator arrays.',
              });
            }
          }
        } else if (
          n.type === 'NewExpression' &&
          getCalleePath(n['callee'], code) === 'RegExp' &&
          argsInvariantLiteral(n, code)
        ) {
          const rule = getPerformanceRule('PERF-STRING-001');
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, 'regexp'),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'performance',
            title: 'Repeated invariant new RegExp() compilation inside loop',
            category: rule.category,
            severity: 'low',
            confidence: 0.88,
            filePath,
            startLine: line,
            endLine,
            startColumn: col,
            evidence: safeEvidenceLine(lines, line),
            explanation: 'Compiling the same regular expression inside every loop iteration wastes CPU cycles.',
            detectionMethod: 'ast_pattern',
            performanceImpact: 'Re-parses and compiles regex state machine on every iteration.',
            suggestedOptimization: 'Hoist the RegExp literal or constructor outside the loop.',
            repairEligible: true,
            repairRisk: 'low',
            suggestedTransformation: 'Hoist constant RegExp above the enclosing loop.',
            manualReviewRequired: false,
            analysisLimitations: 'Do not hoist if global `/g` flag stateful `.lastIndex` is relied upon inside the loop without reset.',
          });
        }
      }

      // Independent consecutive await statements inside BlockStatement
      if (n.type === 'BlockStatement' && Array.isArray(n['body'])) {
        const stmts = n['body'] as AstNode[];
        let batchStartLine: number | null = null;
        let batchBoundVars = new Set<string>();
        let independentCount = 0;
        let lastBatchEndLine = 0;

        const flushAsyncBatch = () => {
          if (independentCount >= 2 && batchStartLine !== null) {
            const rule = getPerformanceRule('PERF-ASYNC-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, batchStartLine, 'async_batch'),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'performance',
              title: `${rule.title} (${independentCount} serial awaits)`,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: batchStartLine,
              endLine: lastBatchEndLine,
              evidence: safeEvidenceLine(lines, batchStartLine),
              explanation: `${independentCount} consecutive awaited declarations share no data dependency and execute sequentially.`,
              detectionMethod: 'ast_data_dependency',
              performanceImpact: rule.explanation,
              suggestedOptimization: rule.remediationGuidance,
              repairEligible: rule.repairEligible,
              repairRisk: rule.repairRisk,
              suggestedTransformation: rule.suggestedTransformation,
              manualReviewRequired: false,
              analysisLimitations: 'Assumes the independent async operations have no hidden shared mutable side effects requiring strict order.',
            });
          }
          batchStartLine = null;
          batchBoundVars = new Set();
          independentCount = 0;
        };

        for (const stmt of stmts) {
          if (
            stmt.type === 'VariableDeclaration' &&
            Array.isArray(stmt['declarations']) &&
            stmt['declarations'].length === 1
          ) {
            const decl = stmt['declarations'][0] as AstNode;
            const init = decl['init'] as AstNode | undefined;
            if (init?.type === 'AwaitExpression') {
              const rhsRefs = collectIdentNames(init['argument']);
              const dependsOnBatch = Array.from(batchBoundVars).some((v) => rhsRefs.has(v));
              if (dependsOnBatch) {
                flushAsyncBatch();
              }
              const lhsNames = collectIdentNames(decl['id']);
              if (batchStartLine === null) batchStartLine = getNodeLine(stmt);
              for (const nm of lhsNames) batchBoundVars.add(nm);
              lastBatchEndLine = getNodeEndLine(stmt);
              independentCount += 1;
              continue;
            }
          }
          flushAsyncBatch();
        }
        flushAsyncBatch();
      }
    });
  }

  // Module-level resource retention & large buffered server read checks
  const hasCleanup = /\b(clearInterval|clearTimeout|removeEventListener|\.off\(|cleanup|destroy|dispose|close)\b/.test(code);
  if (!hasCleanup && /\bsetInterval\s*\(/.test(code)) {
    const idx = lines.findIndex((ln) => /\bsetInterval\s*\(/.test(ln));
    if (idx >= 0) {
      const rule = getPerformanceRule('PERF-MEMORY-001');
      pushFinding({
        findingId: makeFindingId(rule.ruleId, filePath, idx + 1, 'setInterval'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'performance',
        title: 'Interval timer registered without identifiable clearInterval cleanup in module',
        category: rule.category,
        severity: rule.severity,
        confidence: rule.baseConfidence,
        filePath,
        startLine: idx + 1,
        endLine: idx + 1,
        evidence: safeEvidenceLine(lines, idx + 1),
        explanation: 'setInterval() is invoked in this module without an observable clearInterval() or lifecycle cleanup hook.',
        detectionMethod: 'ast_pattern',
        performanceImpact: 'Uncleaned timers hold references to closed-over objects for the lifetime of the process/page.',
        suggestedOptimization: rule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: rule.suggestedTransformation,
        manualReviewRequired: true,
        analysisLimitations: 'Cleanup may occur in a caller receiving the returned timer ID.',
      });
    }
  }
}

function argsInvariantLiteral(node: AstNode, code: string): boolean {
  const args = Array.isArray(node['arguments']) ? (node['arguments'] as AstNode[]) : [];
  if (args.length === 0) return false;
  return args[0].type === 'StringLiteral' || astSlice(code, args[0]).startsWith("'") || astSlice(code, args[0]).startsWith('"');
}

function analyzePythonPerformanceRules(
  entry: ScannedFileEntry,
  findings: PerformanceFinding[],
): void {
  type PyFindingDraft = Omit<PerformanceFinding, 'remediationGuidance'> & {
    remediationGuidance?: string;
  };
  const pushPyFinding = (draft: PyFindingDraft) => {
    pushPyFinding({
      ...draft,
      remediationGuidance: draft.remediationGuidance ?? draft.suggestedOptimization,
    });
  };
  const code = entry.content || '';
  const lines = code.split(/\r?\n/);

  interface PyLoop {
    line: number;
    indent: number;
    fixedSmall: boolean;
  }
  const loopStack: PyLoop[] = [];
  let inDefName = '';
  let inDefLine = 0;
  let defRecCount = 0;
  let defHasBaseGuard = false;
  let sawConditionalBeforeRec = false;

  const flushPyDef = () => {
    if (inDefName && (defRecCount >= 2 || (defRecCount >= 1 && !defHasBaseGuard))) {
      const rule = getPerformanceRule('PERF-RECURSION-001');
      pushPyFinding({
        findingId: makeFindingId(rule.ruleId, entry.path, inDefLine, inDefName),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'performance',
        title:
          defRecCount >= 2
            ? `Potential exponential recursion in Python function "${inDefName}"`
            : `Python recursive function "${inDefName}" lacks identifiable base-case return guard`,
        category: rule.category,
        severity: rule.severity,
        confidence: 0.85,
        filePath: entry.path,
        startLine: inDefLine,
        endLine: inDefLine,
        evidence: safeEvidenceLine(lines, inDefLine),
        explanation:
          defRecCount >= 2
            ? `Function "${inDefName}" makes ${defRecCount} recursive calls without memoization.`
            : `Function "${inDefName}" calls itself recursively without a preceding conditional return guard.`,
        estimatedComplexity: {
          bigO: defRecCount >= 2 ? 'O(2^n)' : 'Unknown (unbounded recursion)',
          certainty: defRecCount >= 2 ? 'potential' : 'unknown',
          loopDepth: 0,
          fixedBoundOnly: false,
          sequentialLoops: 0,
          hasHalvingStep: false,
          recursive: true,
          recursiveBranchingFactor: defRecCount,
          hasIdentifiableBaseCase: defHasBaseGuard,
          details: 'Python structural recursion check.',
        },
        detectionMethod: 'deterministic_pattern',
        performanceImpact: rule.explanation,
        suggestedOptimization: rule.remediationGuidance,
        repairEligible: false,
        repairRisk: 'manual_only',
        suggestedTransformation: rule.suggestedTransformation,
        manualReviewRequired: true,
        analysisLimitations: 'Python analysis uses line/indentation heuristics without full Python AST.',
      });
    }
    inDefName = '';
    defRecCount = 0;
    defHasBaseGuard = false;
    sawConditionalBeforeRec = false;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.search(/\S/);

    while (loopStack.length > 0 && indent <= loopStack[loopStack.length - 1].indent) {
      loopStack.pop();
    }

    const defMatch = trimmed.match(/^def\s+([a-zA-Z0-9_]+)\s*\(/);
    if (defMatch) {
      flushPyDef();
      inDefName = defMatch[1];
      inDefLine = lineNum;
      continue;
    }

    if (inDefName) {
      if (/^if\b/.test(trimmed) && (trimmed.includes('return') || (lines[i + 1]?.trim().startsWith('return')))) {
        defHasBaseGuard = true;
        sawConditionalBeforeRec = true;
      }
      const recRe = new RegExp(`\\b${inDefName}\\s*\\(`, 'g');
      const hits = trimmed.match(recRe);
      if (hits) {
        defRecCount += hits.length;
        if (sawConditionalBeforeRec) defHasBaseGuard = true;
      }
    }

    if (/^(?:for\s+.+\s+in\s+.+:|while\s+.+:)$/.test(trimmed)) {
      const rangeLit = trimmed.match(/range\s*\(\s*(\d+)\s*\)/);
      const fixedSmall = Boolean(rangeLit && Number(rangeLit[1]) <= 20);
      loopStack.push({ line: lineNum, indent, fixedSmall });
      const nonFixed = loopStack.filter((l) => !l.fixedSmall);
      if (nonFixed.length >= 2) {
        const rule = getPerformanceRule('PERF-COMPLEXITY-001');
        pushPyFinding({
          findingId: makeFindingId(rule.ruleId, entry.path, lineNum, `py_loop_${nonFixed.length}`),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'performance',
          title: `${rule.title} (O(n^${nonFixed.length}))`,
          category: rule.category,
          severity: nonFixed.length >= 3 ? 'high' : 'medium',
          confidence: 0.85,
          filePath: entry.path,
          startLine: lineNum,
          endLine: lineNum,
          evidence: safeEvidenceLine(lines, lineNum),
          explanation: `Nested Python loop at depth ${nonFixed.length} over non-fixed ranges.`,
          estimatedComplexity: {
            bigO: `O(n^${nonFixed.length})`,
            certainty: 'potential',
            loopDepth: loopStack.length,
            fixedBoundOnly: false,
            sequentialLoops: 1,
            hasHalvingStep: false,
            recursive: false,
            recursiveBranchingFactor: 0,
            hasIdentifiableBaseCase: false,
            details: `Python nested loop depth ${nonFixed.length}.`,
          },
          detectionMethod: 'deterministic_pattern',
          performanceImpact: rule.explanation,
          suggestedOptimization: rule.remediationGuidance,
          repairEligible: true,
          repairRisk: 'medium',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: false,
          analysisLimitations: 'Python analysis relies on indentation nesting structure.',
        });
      }
    }

    if (loopStack.some((l) => !l.fixedSmall)) {
      if (/\.(execute|executemany)\s*\(/.test(trimmed)) {
        const rule = getPerformanceRule('PERF-DB-001');
        pushPyFinding({
          findingId: makeFindingId(rule.ruleId, entry.path, lineNum, 'py_db'),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'performance',
          title: `${rule.title} (Python loop)`,
          category: rule.category,
          severity: rule.severity,
          confidence: 0.88,
          filePath: entry.path,
          startLine: lineNum,
          endLine: lineNum,
          evidence: safeEvidenceLine(lines, lineNum),
          explanation: 'Database query executed inside Python loop.',
          detectionMethod: 'deterministic_pattern',
          performanceImpact: rule.explanation,
          suggestedOptimization: rule.remediationGuidance,
          repairEligible: false,
          repairRisk: 'manual_only',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: true,
          analysisLimitations: 'Single-file Python structural detection.',
        });
      }
      if (/\brequests\.(get|post|put|patch|delete)\s*\(/.test(trimmed)) {
        const rule = getPerformanceRule('PERF-IO-001');
        pushPyFinding({
          findingId: makeFindingId(rule.ruleId, entry.path, lineNum, 'py_http'),
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          agentId: 'performance',
          title: `${rule.title} (Python requests in loop)`,
          category: rule.category,
          severity: rule.severity,
          confidence: 0.88,
          filePath: entry.path,
          startLine: lineNum,
          endLine: lineNum,
          evidence: safeEvidenceLine(lines, lineNum),
          explanation: 'HTTP request executed inside Python loop.',
          detectionMethod: 'deterministic_pattern',
          performanceImpact: rule.explanation,
          suggestedOptimization: rule.remediationGuidance,
          repairEligible: true,
          repairRisk: 'medium',
          suggestedTransformation: rule.suggestedTransformation,
          manualReviewRequired: false,
          analysisLimitations: 'Single-file Python structural detection.',
        });
      }
    }
  }
  flushPyDef();
}

export function runAstPerformanceAnalysis(params: {
  intelligence: RepositoryIntelligenceResult;
  filesByPath: Map<string, ScannedFileEntry>;
  signal?: AbortSignal;
}): {
  findings: PerformanceFinding[];
  functionComplexities: FunctionComplexityProfile[];
  unresolvedLoopCalls: UnresolvedLoopCall[];
  filesAnalyzed: number;
  cancelled: boolean;
} {
  const ctx: PerfContext = {
    intelligence: params.intelligence,
    filesByPath: params.filesByPath,
    parsedAsts: new Map(),
    complexitiesByFile: new Map(),
    summariesByFile: new Map(),
  };

  for (const parsed of params.intelligence.parsedFiles) {
    if (params.signal?.aborted) {
      return {
        findings: [],
        functionComplexities: [],
        unresolvedLoopCalls: [],
        filesAnalyzed: 0,
        cancelled: true,
      };
    }
    if (
      parsed.language !== 'typescript' &&
      parsed.language !== 'tsx' &&
      parsed.language !== 'javascript' &&
      parsed.language !== 'jsx'
    ) {
      continue;
    }
    const entry = params.filesByPath.get(parsed.filePath);
    if (!entry || entry.skipped || typeof entry.content !== 'string') continue;

    const { program } = parseRawAstProgram(parsed.language, entry.content, entry.path);
    if (program) {
      ctx.parsedAsts.set(parsed.filePath, program);
    }
  }

  buildFunctionPerfSummaries(ctx);

  const findings: PerformanceFinding[] = [];
  const functionComplexities: FunctionComplexityProfile[] = [];
  const unresolvedLoopCalls: UnresolvedLoopCall[] = [];
  let filesAnalyzed = 0;

  for (const parsed of params.intelligence.parsedFiles) {
    if (params.signal?.aborted) {
      return {
        findings,
        functionComplexities,
        unresolvedLoopCalls,
        filesAnalyzed,
        cancelled: true,
      };
    }
    const entry = params.filesByPath.get(parsed.filePath);
    if (!entry || entry.skipped || typeof entry.content !== 'string') continue;

    if (parsed.language === 'python') {
      filesAnalyzed += 1;
      analyzePythonPerformanceRules(entry, findings);
      continue;
    }

    const program = ctx.parsedAsts.get(parsed.filePath);
    if (!program) continue;

    filesAnalyzed += 1;
    const fns = ctx.complexitiesByFile.get(parsed.filePath) || [];
    for (const f of fns) {
      functionComplexities.push({
        filePath: parsed.filePath,
        functionName: f.name,
        startLine: f.startLine,
        endLine: f.endLine,
        complexity: f.complexity,
      });
    }
    analyzeAstFilePerformance(
      parsed.filePath,
      program,
      entry,
      ctx,
      findings,
      unresolvedLoopCalls,
    );
  }

  return {
    findings,
    functionComplexities,
    unresolvedLoopCalls,
    filesAnalyzed,
    cancelled: false,
  };
}
