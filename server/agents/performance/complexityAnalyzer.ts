import type { AstNode } from '../../intelligence/index.ts';
import type { ComplexityAssessment, ComplexityCertainty, FunctionComplexityProfile } from './types.ts';

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments']);
const ARRAY_ITER_METHODS = new Set(['forEach', 'map', 'filter', 'reduce', 'some', 'every', 'find', 'flatMap']);
const MAX_SMALL_FIXED_BOUND = 20;

export interface LoopNodeInfo {
  node: AstNode;
  line: number;
  column: number;
  endLine: number;
  depth: number;
  nonFixedDepth: number;
  isFixedSmallBound: boolean;
  targetCollection: string | null;
  hasHalvingStep: boolean;
  loopVar: string | null;
}

export interface AnalyzedFunctionAst {
  name: string;
  startLine: number;
  endLine: number;
  node: AstNode;
  loops: LoopNodeInfo[];
  complexity: ComplexityAssessment;
}

export function astSlice(code: string, node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as AstNode;
  if (typeof n.start === 'number' && typeof n.end === 'number' && n.end >= n.start) {
    return code.slice(n.start, n.end).trim();
  }
  return '';
}

export function getNodeLine(node: AstNode): number {
  return Number(node.loc?.start?.line) || 1;
}

export function getNodeCol(node: AstNode): number {
  return (Number(node.loc?.start?.column) || 0) + 1;
}

export function getNodeEndLine(node: AstNode): number {
  return Number(node.loc?.end?.line) || getNodeLine(node);
}

export function isArrayIterationCall(node: AstNode): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = node['callee'] as AstNode | undefined;
  if (!callee || (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression')) {
    return false;
  }
  const prop = callee['property'] as AstNode | undefined;
  const mName = prop?.type === 'Identifier' ? String(prop['name']) : '';
  if (!ARRAY_ITER_METHODS.has(mName)) return false;
  const args = Array.isArray(node['arguments']) ? (node['arguments'] as AstNode[]) : [];
  if (args.length === 0) return false;
  const cb = args[0];
  return cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression';
}

function getArrayIterTarget(node: AstNode, code: string): { target: string | null; fixedSmall: boolean } {
  const callee = node['callee'] as AstNode | undefined;
  const obj = callee?.['object'] as AstNode | undefined;
  if (!obj) return { target: null, fixedSmall: false };
  if (obj.type === 'ArrayExpression') {
    const elems = Array.isArray(obj['elements']) ? obj['elements'] : [];
    return { target: '[literal]', fixedSmall: elems.length <= MAX_SMALL_FIXED_BOUND };
  }
  if (obj.type === 'CallExpression') {
    const objSrc = astSlice(code, obj);
    const sliceMatch = objSrc.match(/\.slice\s*\(\s*0\s*,\s*(\d+)\s*\)$/);
    if (sliceMatch && Number(sliceMatch[1]) <= MAX_SMALL_FIXED_BOUND) {
      return { target: objSrc, fixedSmall: true };
    }
  }
  return { target: astSlice(code, obj).slice(0, 80) || null, fixedSmall: false };
}

function evaluateLoopNode(node: AstNode, code: string): {
  isFixedSmallBound: boolean;
  targetCollection: string | null;
  hasHalvingStep: boolean;
  loopVar: string | null;
} {
  const nodeSrc = astSlice(code, node);
  const hasHalvingStep =
    /\/=\s*2\b|>>=\s*1\b|>>>=\s*1\b|Math\.(?:floor|trunc|ceil)\s*\([^;\n]+\/\s*2\s*\)|\(\s*\w+\s*\+\s*\w+\s*\)\s*>>>?\s*1\b/.test(
      nodeSrc,
    );

  if (node.type === 'ForStatement') {
    let loopVar: string | null = null;
    let initStart = 0;
    const init = node['init'] as AstNode | undefined;
    if (init?.type === 'VariableDeclaration' && Array.isArray(init['declarations'])) {
      const d0 = init['declarations'][0] as AstNode | undefined;
      if (d0) {
        const d0Id = d0['id'] as AstNode | undefined;
        const d0Init = d0['init'] as AstNode | undefined;
        if (d0Id?.type === 'Identifier') {
          loopVar = String(d0Id['name']);
        }
        if (d0Init?.type === 'NumericLiteral') {
          initStart = Number(d0Init['value']);
        }
      }
    }

    const test = node['test'] as AstNode | undefined;
    let isFixedSmallBound = false;
    let targetCollection: string | null = null;

    if (test?.type === 'BinaryExpression') {
      const right = test['right'] as AstNode | undefined;
      if (right?.type === 'NumericLiteral') {
        const limit = Number(right['value']);
        if (Number.isFinite(limit) && limit - initStart <= MAX_SMALL_FIXED_BOUND && limit >= initStart) {
          isFixedSmallBound = true;
        }
      } else {
        targetCollection = astSlice(code, right).replace(/\.length$/, '').slice(0, 80) || null;
      }
    }

    return { isFixedSmallBound, targetCollection, hasHalvingStep, loopVar };
  }

  if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
    const right = node['right'] as AstNode | undefined;
    let loopVar: string | null = null;
    const left = node['left'] as AstNode | undefined;
    if (left?.type === 'VariableDeclaration' && Array.isArray(left['declarations'])) {
      const d0 = left['declarations'][0] as AstNode | undefined;
      const d0Id = d0?.['id'] as AstNode | undefined;
      if (d0Id?.type === 'Identifier') {
        loopVar = String(d0Id['name']);
      }
    }

    if (right?.type === 'ArrayExpression') {
      const elems = Array.isArray(right['elements']) ? right['elements'] : [];
      return {
        isFixedSmallBound: elems.length <= MAX_SMALL_FIXED_BOUND,
        targetCollection: '[literal]',
        hasHalvingStep,
        loopVar,
      };
    }
    const targetSrc = astSlice(code, right);
    const sliceMatch = targetSrc.match(/\.slice\s*\(\s*0\s*,\s*(\d+)\s*\)$/);
    return {
      isFixedSmallBound: Boolean(sliceMatch && Number(sliceMatch[1]) <= MAX_SMALL_FIXED_BOUND),
      targetCollection: targetSrc.slice(0, 80) || null,
      hasHalvingStep,
      loopVar,
    };
  }

  if (node.type === 'CallExpression') {
    const { target, fixedSmall } = getArrayIterTarget(node, code);
    return { isFixedSmallBound: fixedSmall, targetCollection: target, hasHalvingStep: false, loopVar: null };
  }

  // While / DoWhile
  return { isFixedSmallBound: false, targetCollection: null, hasHalvingStep, loopVar: null };
}

export function extractAllFunctionScopes(program: AstNode): Array<{
  name: string;
  startLine: number;
  endLine: number;
  node: AstNode;
}> {
  const out: Array<{ name: string; startLine: number; endLine: number; node: AstNode }> = [];
  const fnNames = new WeakMap<object, string>();
  const seen = new Set<object>();

  function walk(node: unknown, parent: AstNode | null, className: string | null): void {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);

    const n = node as AstNode;
    let nextClass = className;

    if (n.type === 'VariableDeclarator') {
      const id = n['id'] as AstNode | undefined;
      const init = n['init'] as AstNode | undefined;
      if (
        id?.type === 'Identifier' &&
        typeof id['name'] === 'string' &&
        init &&
        (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')
      ) {
        fnNames.set(init, id['name']);
      }
    }

    if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression') {
      const id = n['id'] as AstNode | undefined;
      nextClass = id?.type === 'Identifier' ? String(id['name']) : 'Class';
    }

    if (
      n.type === 'FunctionDeclaration' ||
      n.type === 'ArrowFunctionExpression' ||
      n.type === 'FunctionExpression' ||
      n.type === 'ClassMethod'
    ) {
      let name = 'anonymous';
      if (n.type === 'FunctionDeclaration') {
        const id = n['id'] as AstNode | undefined;
        name =
          id?.type === 'Identifier'
            ? String(id['name'])
            : parent?.type === 'ExportDefaultDeclaration'
              ? 'default'
              : 'anonymous';
      } else if (n.type === 'ClassMethod') {
        const key = n['key'] as AstNode | undefined;
        const mName = key?.type === 'Identifier' ? String(key['name']) : 'method';
        name = className ? `${className}.${mName}` : mName;
      } else {
        name = fnNames.get(n) || (parent?.type === 'ExportDefaultDeclaration' ? 'default' : 'anonymous');
      }

      // Skip inner trivial callbacks passed to .forEach/.map directly (they belong to parent loop scope)
      const isIterCallback =
        parent && parent.type === 'CallExpression' && isArrayIterationCall(parent);
      if (!isIterCallback) {
        out.push({
          name,
          startLine: getNodeLine(n),
          endLine: getNodeEndLine(n),
          node: n,
        });
      }
    }

    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v) continue;
      if (Array.isArray(v)) {
        for (const ch of v) walk(ch, n, nextClass);
      } else if (typeof v === 'object') {
        walk(v, n, nextClass);
      }
    }
  }

  walk(program, null, null);
  return out;
}

export function analyzeFunctionAstComplexity(
  fnName: string,
  fnNode: AstNode,
  code: string,
): { loops: LoopNodeInfo[]; complexity: ComplexityAssessment } {
  const loops: LoopNodeInfo[] = [];
  const seen = new Set<object>();
  let topLevelSequentialLoops = 0;
  let maxDepth = 0;
  let maxNonFixedDepth = 0;
  let allFixed = true;
  let hasAnyLoop = false;
  let hasHalvingStep = false;
  let recursiveCalls = 0;
  let hasConditionalEarlyReturn = false;
  let sawConditionalBeforeRec = false;

  const bareFnName = fnName.includes('.') ? fnName.split('.').pop()! : fnName;

  function walk(node: unknown, loopDepth: number, nonFixedDepth: number, afterGuard: boolean): void {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);

    const n = node as AstNode;
    // Do not cross into separate declared nested named functions
    if (
      n !== fnNode &&
      (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration')
    ) {
      return;
    }

    // Track early base case guards (if (...) return ... / throw ...)
    let nextAfterGuard = afterGuard;
    if (n.type === 'IfStatement') {
      const consequent = astSlice(code, n['consequent']);
      if (/\b(return|throw|break)\b/.test(consequent) && (!bareFnName || !consequent.includes(`${bareFnName}(`))) {
        hasConditionalEarlyReturn = true;
        nextAfterGuard = true;
      }
    } else if (n.type === 'ConditionalExpression') {
      const testClean = astSlice(code, n);
      if (testClean.includes('?')) {
        hasConditionalEarlyReturn = true;
        nextAfterGuard = true;
      }
    }

    // Recursion detection
    if (n.type === 'CallExpression' && bareFnName && bareFnName !== 'anonymous' && bareFnName !== 'default') {
      const callee = n['callee'] as AstNode | undefined;
      const directSelf =
        callee?.type === 'Identifier' && String(callee['name']) === bareFnName;
      const methodSelf =
        fnName.includes('.') &&
        callee?.type === 'MemberExpression' &&
        (callee['object'] as AstNode | undefined)?.type === 'ThisExpression' &&
        (callee['property'] as AstNode | undefined)?.['name'] === bareFnName;
      if (directSelf || methodSelf) {
        recursiveCalls += 1;
        if (nextAfterGuard) sawConditionalBeforeRec = true;
      }
    }

    const isLoop =
      n.type === 'ForStatement' ||
      n.type === 'ForInStatement' ||
      n.type === 'ForOfStatement' ||
      n.type === 'WhileStatement' ||
      n.type === 'DoWhileStatement' ||
      isArrayIterationCall(n);

    let nextLoopDepth = loopDepth;
    let nextNonFixedDepth = nonFixedDepth;

    if (isLoop) {
      hasAnyLoop = true;
      const meta = evaluateLoopNode(n, code);
      if (meta.hasHalvingStep) hasHalvingStep = true;
      if (!meta.isFixedSmallBound) allFixed = false;

      nextLoopDepth = loopDepth + 1;
      nextNonFixedDepth = meta.isFixedSmallBound ? nonFixedDepth : nonFixedDepth + 1;

      if (loopDepth === 0 && !meta.isFixedSmallBound) {
        topLevelSequentialLoops += 1;
      }
      if (nextLoopDepth > maxDepth) maxDepth = nextLoopDepth;
      if (nextNonFixedDepth > maxNonFixedDepth) maxNonFixedDepth = nextNonFixedDepth;

      loops.push({
        node: n,
        line: getNodeLine(n),
        column: getNodeCol(n),
        endLine: getNodeEndLine(n),
        depth: nextLoopDepth,
        nonFixedDepth: nextNonFixedDepth,
        isFixedSmallBound: meta.isFixedSmallBound,
        targetCollection: meta.targetCollection,
        hasHalvingStep: meta.hasHalvingStep,
        loopVar: meta.loopVar,
      });
    }

    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v) continue;
      if (Array.isArray(v)) {
        for (const ch of v) walk(ch, nextLoopDepth, nextNonFixedDepth, nextAfterGuard);
      } else if (typeof v === 'object') {
        walk(v, nextLoopDepth, nextNonFixedDepth, nextAfterGuard);
      }
    }
  }

  walk(fnNode, 0, 0, false);

  // Conservative Big-O Classification
  const recursive = recursiveCalls > 0;
  const hasIdentifiableBaseCase = recursive && (hasConditionalEarlyReturn || sawConditionalBeforeRec);
  let bigO = 'O(1)';
  let certainty: ComplexityCertainty = 'confirmed_structural';
  let details = 'Constant-time statement structure with no loops or recursion.';

  if (recursive) {
    if (recursiveCalls >= 2) {
      bigO = 'O(2^n)';
      certainty = 'potential';
      details = `${recursiveCalls} recursive self-calls without memoization indicate potential exponential branching.`;
    } else if (!hasIdentifiableBaseCase) {
      bigO = 'Unknown (unbounded recursion)';
      certainty = 'unknown';
      details = 'Recursive call found without a clear base-case early return guard.';
    } else if (maxNonFixedDepth >= 1) {
      bigO = 'O(n^2)';
      certainty = 'estimated';
      details = 'Linear recursion combined with an inner loop.';
    } else {
      bigO = 'O(n)';
      certainty = 'estimated';
      details = 'Single recursive step with an identifiable early termination guard.';
    }
  } else if (!hasAnyLoop) {
    bigO = 'O(1)';
    certainty = 'confirmed_structural';
  } else if (allFixed) {
    bigO = 'O(1)';
    certainty = 'confirmed_structural';
    details = `Fixed constant-bounded loop(s) (depth ${maxDepth}, <= ${MAX_SMALL_FIXED_BOUND} iterations).`;
  } else if (maxNonFixedDepth >= 3) {
    bigO = `O(n^${maxNonFixedDepth})`;
    certainty = 'potential';
    details = `${maxNonFixedDepth} levels of nested non-constant iteration detected.`;
  } else if (maxNonFixedDepth === 2) {
    bigO = 'O(n^2)';
    certainty = 'potential';
    details = 'Two levels of nested dynamic iteration detected.';
  } else if (hasHalvingStep && maxNonFixedDepth === 1) {
    bigO = 'O(log n)';
    certainty = 'estimated';
    details = 'Single loop reduces index/search interval by half per iteration.';
  } else {
    bigO = 'O(n)';
    certainty = topLevelSequentialLoops > 1 ? 'estimated' : 'confirmed_structural';
    details =
      topLevelSequentialLoops > 1
        ? `${topLevelSequentialLoops} sequential linear loops at depth 1.`
        : 'Single linear iteration over input.';
  }

  return {
    loops,
    complexity: {
      bigO,
      certainty,
      loopDepth: maxDepth,
      fixedBoundOnly: hasAnyLoop && allFixed,
      sequentialLoops: topLevelSequentialLoops,
      hasHalvingStep,
      recursive,
      recursiveBranchingFactor: recursiveCalls,
      hasIdentifiableBaseCase,
      details,
    },
  };
}

export function profileFileComplexities(
  filePath: string,
  program: AstNode,
  code: string,
): { functions: AnalyzedFunctionAst[]; profiles: FunctionComplexityProfile[] } {
  const scopes = extractAllFunctionScopes(program);
  const functions: AnalyzedFunctionAst[] = [];
  const profiles: FunctionComplexityProfile[] = [];

  for (const sc of scopes) {
    const { loops, complexity } = analyzeFunctionAstComplexity(sc.name, sc.node, code);
    functions.push({
      name: sc.name,
      startLine: sc.startLine,
      endLine: sc.endLine,
      node: sc.node,
      loops,
      complexity,
    });
    profiles.push({
      filePath,
      functionName: sc.name,
      startLine: sc.startLine,
      endLine: sc.endLine,
      complexity,
    });
  }

  return { functions, profiles };
}
