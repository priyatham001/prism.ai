import { createHash } from 'node:crypto';
import { parseRawAstProgram, type AstNode } from '../../intelligence/index.ts';
import type { UnifiedCoordinatorFinding } from '../coordinator/types.ts';
import type { RepairPatchOperation } from './types.ts';

const SKIP_KEYS = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

export function computeSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function getLineSpan(node: AstNode): { start: number; end: number } {
  const start = Number(node.loc?.start?.line) || 1;
  const end = Number(node.loc?.end?.line) || start;
  return { start, end };
}

function getByteRange(node: AstNode): { start: number; end: number } | null {
  if (typeof node.start === 'number' && typeof node.end === 'number' && node.end >= node.start) {
    return { start: node.start, end: node.end };
  }
  return null;
}

function makeOpId(strategyId: string, filePath: string, startOffset: number, endOffset: number): string {
  const h = createHash('sha256')
    .update(`${strategyId}::${filePath}::${startOffset}:${endOffset}`)
    .digest('hex')
    .slice(0, 12);
  return `op-${h}`;
}

function buildPatchOp(params: {
  strategyId: string;
  filePath: string;
  content: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  replacementText: string;
  astNodeType: string;
}): RepairPatchOperation {
  const originalText = params.content.slice(params.startOffset, params.endOffset);
  return {
    opId: makeOpId(params.strategyId, params.filePath, params.startOffset, params.endOffset),
    filePath: params.filePath,
    startOffset: params.startOffset,
    endOffset: params.endOffset,
    startLine: params.startLine,
    endLine: params.endLine,
    originalText,
    originalTextSha256: computeSha256(originalText),
    replacementText: params.replacementText,
    astNodeType: params.astNodeType,
  };
}

function overlapsTargetLines(node: AstNode, fStart: number, fEnd: number): boolean {
  const span = getLineSpan(node);
  return span.start <= fEnd && span.end >= fStart;
}

function collectNodes(root: AstNode, predicate: (n: AstNode, parent?: AstNode) => boolean): AstNode[] {
  const matches: AstNode[] = [];
  function walk(node: unknown, parent?: AstNode): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const ch of node) walk(ch, parent);
      return;
    }
    const n = node as AstNode;
    if (predicate(n, parent)) matches.push(n);
    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
      walk(v, n);
    }
  }
  walk(root);
  return matches;
}

function collectIdentNames(node: unknown, out = new Set<string>()): Set<string> {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const ch of node) collectIdentNames(ch, out);
    return out;
  }
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') {
    out.add(n['name']);
  }
  for (const [k, v] of Object.entries(n)) {
    if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
    collectIdentNames(v, out);
  }
  return out;
}

function expandLineDeletionRange(content: string, startOffset: number, endOffset: number): { start: number; end: number } {
  let s = startOffset;
  let e = endOffset;
  // Expand backward through whitespace on the same line
  while (s > 0 && (content[s - 1] === ' ' || content[s - 1] === '\t')) {
    s -= 1;
  }
  // If starting right after newline (or byte 0), absorb trailing newline too cleanly
  if (s === 0 || content[s - 1] === '\n') {
    while (e < content.length && (content[e] === ' ' || content[e] === '\t')) e += 1;
    if (content[e] === '\r') e += 1;
    if (content[e] === '\n') e += 1;
  }
  return { start: s, end: e };
}

export type AstRepairBuildResult = {
  strategyId: string;
  operations: RepairPatchOperation[];
  explanation: string;
} | {
  strategyId: null;
  reason: string;
};

export function tryBuildAstRepair(params: {
  finding: UnifiedCoordinatorFinding;
  filePath: string;
  content: string;
  language: string;
}): AstRepairBuildResult {
  const { finding, filePath, content, language } = params;
  const fStart = finding.startLine ?? 1;
  const fEnd = finding.endLine ?? fStart;

  if (
    language !== 'typescript' &&
    language !== 'tsx' &&
    language !== 'javascript' &&
    language !== 'jsx'
  ) {
    return {
      strategyId: null,
      reason: `Unsupported AST repair language "${language}"; automated AST patching supports TypeScript/JavaScript only.`,
    };
  }

  const { program, syntaxErrors } = parseRawAstProgram(language, content, filePath);
  if (!program || syntaxErrors.length > 0) {
    return {
      strategyId: null,
      reason: 'Source file failed AST parsing; resolve syntax errors before automated repair.',
    };
  }

  // 1. SEC-TLS-001 -> REP-SEC-TLS
  if (finding.ruleId === 'SEC-TLS-001') {
    const nodes = collectNodes(program, (n) => {
      if (n.type !== 'ObjectProperty' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      const key = n['key'] as AstNode | undefined;
      const val = n['value'] as AstNode | undefined;
      return (
        ((key?.type === 'Identifier' && key['name'] === 'rejectUnauthorized') ||
          (key?.type === 'StringLiteral' && key['value'] === 'rejectUnauthorized')) &&
        val?.type === 'BooleanLiteral' &&
        val['value'] === false
      );
    });
    if (nodes.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: could not uniquely isolate literal `rejectUnauthorized: false` AST property.',
      };
    }
    const valNode = nodes[0]['value'] as AstNode;
    const range = getByteRange(valNode);
    if (!range) return { strategyId: null, reason: 'Missing byte range for AST TLS property.' };
    const span = getLineSpan(valNode);
    return {
      strategyId: 'REP-SEC-TLS',
      operations: [
        buildPatchOp({
          strategyId: 'REP-SEC-TLS',
          filePath,
          content,
          startOffset: range.start,
          endOffset: range.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: 'true',
          astNodeType: 'BooleanLiteral',
        }),
      ],
      explanation: 'Set `rejectUnauthorized` TLS option deterministically from `false` to `true`.',
    };
  }

  // 2. SEC-CRYPTO-001 -> REP-SEC-CRYPTO
  if (finding.ruleId === 'SEC-CRYPTO-001') {
    const calls = collectNodes(program, (n) => {
      if (n.type !== 'CallExpression' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      const callee = n['callee'] as AstNode | undefined;
      if (callee?.type !== 'MemberExpression') return false;
      const prop = callee['property'] as AstNode | undefined;
      if (prop?.type !== 'Identifier' || prop['name'] !== 'createHash') return false;
      const args = Array.isArray(n['arguments']) ? (n['arguments'] as AstNode[]) : [];
      return (
        args.length === 1 &&
        args[0]?.type === 'StringLiteral' &&
        (args[0]['value'] === 'md5' || args[0]['value'] === 'sha1')
      );
    });
    if (calls.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: cryptographic primitive is not a direct literal `createHash("md5" | "sha1")` call.',
      };
    }
    const argNode = (calls[0]['arguments'] as AstNode[])[0];
    const range = getByteRange(argNode);
    if (!range) return { strategyId: null, reason: 'Missing byte offsets for crypto literal.' };
    const span = getLineSpan(argNode);
    const quote = content[range.start] === "'" ? "'" : '"';
    return {
      strategyId: 'REP-SEC-CRYPTO',
      operations: [
        buildPatchOp({
          strategyId: 'REP-SEC-CRYPTO',
          filePath,
          content,
          startOffset: range.start,
          endOffset: range.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: `${quote}sha256${quote}`,
          astNodeType: 'StringLiteral',
        }),
      ],
      explanation: `Upgrade weak hash algorithm ${content.slice(range.start, range.end)} to ${quote}sha256${quote}.`,
    };
  }

  // 3. SEC-SQLI-001 -> REP-SEC-SQLI (only direct single-template query/execute call!)
  if (finding.ruleId === 'SEC-SQLI-001') {
    const calls = collectNodes(program, (n) => {
      if (n.type !== 'CallExpression' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      const callee = n['callee'] as AstNode | undefined;
      if (!callee || (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression')) {
        return false;
      }
      const prop = callee['property'] as AstNode | undefined;
      const mName = prop?.type === 'Identifier' ? String(prop['name']) : '';
      if (mName !== 'query' && mName !== 'execute') return false;
      const args = Array.isArray(n['arguments']) ? (n['arguments'] as AstNode[]) : [];
      return args.length === 1 && args[0]?.type === 'TemplateLiteral';
    });

    if (calls.length !== 1) {
      return {
        strategyId: null,
        reason:
          'Manual review required: SQL query uses a custom wrapper or dynamic concatenation whose parameterized API cannot be established safely.',
      };
    }

    const tpl = (calls[0]['arguments'] as AstNode[])[0];
    const quasis = Array.isArray(tpl['quasis']) ? (tpl['quasis'] as AstNode[]) : [];
    const exprs = Array.isArray(tpl['expressions']) ? (tpl['expressions'] as AstNode[]) : [];
    if (exprs.length === 0 || quasis.length !== exprs.length + 1) {
      return { strategyId: null, reason: 'Manual review required: malformed or non-interpolated template.' };
    }

    const sqlText = quasis
      .map((q, idx) => {
        const val = (q['value'] as Record<string, unknown> | undefined)?.['raw'];
        return String(val ?? '') + (idx < exprs.length ? '?' : '');
      })
      .join('');

    // Reject if SQL interpolation occurs directly after structural SQL keywords like TABLE/FROM/ORDER BY column without safe literal
    if (/\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s*\?$/i.test(sqlText.trim()) || /\b(?:ORDER\s+BY|GROUP\s+BY)\s*\?/i.test(sqlText)) {
      return {
        strategyId: null,
        reason: 'Manual review required: SQL template interpolates an identifier/clause rather than a bindable value.',
      };
    }

    const paramSlices: string[] = [];
    for (const ex of exprs) {
      const r = getByteRange(ex);
      if (!r) return { strategyId: null, reason: 'Missing expression byte range for SQL binding.' };
      paramSlices.push(content.slice(r.start, r.end).trim());
    }

    const tplRange = getByteRange(tpl);
    if (!tplRange) return { strategyId: null, reason: 'Missing template literal byte range.' };
    const span = getLineSpan(tpl);
    const replacementText = `${JSON.stringify(sqlText)}, [${paramSlices.join(', ')}]`;
    return {
      strategyId: 'REP-SEC-SQLI',
      operations: [
        buildPatchOp({
          strategyId: 'REP-SEC-SQLI',
          filePath,
          content,
          startOffset: tplRange.start,
          endOffset: tplRange.end,
          startLine: span.start,
          endLine: span.end,
          replacementText,
          astNodeType: 'TemplateLiteral',
        }),
      ],
      explanation: `Convert SQL template interpolation into parameterized query (${sqlText}) with bound parameter array.`,
    };
  }

  // 4. SEC-SECRET-001 / SEC-SECRET-002 -> REP-SEC-SECRET
  if (finding.ruleId === 'SEC-SECRET-001' || finding.ruleId === 'SEC-SECRET-002') {
    const decls = collectNodes(program, (n) => {
      if (n.type !== 'VariableDeclarator' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      const id = n['id'] as AstNode | undefined;
      const init = n['init'] as AstNode | undefined;
      return (
        id?.type === 'Identifier' &&
        typeof id['name'] === 'string' &&
        init?.type === 'StringLiteral'
      );
    });
    if (decls.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: secret is not stored in a simple top-level/local StringLiteral variable initializer.',
      };
    }
    const decl = decls[0];
    const varName = String((decl['id'] as AstNode)['name'])
      .replace(/[^A-Za-z0-9_]/g, '_')
      .toUpperCase();
    const initNode = decl['init'] as AstNode;
    const range = getByteRange(initNode);
    if (!range) return { strategyId: null, reason: 'Missing secret initializer byte offsets.' };
    const span = getLineSpan(initNode);
    return {
      strategyId: 'REP-SEC-SECRET',
      operations: [
        buildPatchOp({
          strategyId: 'REP-SEC-SECRET',
          filePath,
          content,
          startOffset: range.start,
          endOffset: range.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: `process.env.${varName} ?? ''`,
          astNodeType: 'StringLiteral',
        }),
      ],
      explanation: `Replace hardcoded literal credential with environment lookup \`process.env.${varName} ?? ''\`.`,
    };
  }

  // 5. QUAL-VAR-001 -> REP-QUAL-VAR
  if (finding.ruleId === 'QUAL-VAR-001') {
    const varDecls = collectNodes(program, (n, parent) => {
      if (n.type !== 'VariableDeclaration' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      if (n['kind'] !== 'var' && n['kind'] !== 'let') return false;
      // Avoid `for (var i = ...)` or uninitialized declarations unless proven invariant
      if (parent?.type === 'ForStatement' && parent['init'] === n) return false;
      const decls = Array.isArray(n['declarations']) ? (n['declarations'] as AstNode[]) : [];
      return decls.length === 1 && (decls[0]['id'] as AstNode | undefined)?.type === 'Identifier' && Boolean(decls[0]['init']);
    });

    if (varDecls.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: variable declaration is a loop binding, multi-declarator, or uninitialized `let`.',
      };
    }

    const vd = varDecls[0];
    const range = getByteRange(vd);
    if (!range) return { strategyId: null, reason: 'Missing variable declaration byte range.' };
    const span = getLineSpan(vd);
    const kind = String(vd['kind']);
    const declName = String(((vd['declarations'] as AstNode[])[0]['id'] as AstNode)['name']);

    // Verify whole-file safety against reassignment for this variable name (conservative check)
    const mutations = collectNodes(program, (n) => {
      if (n.type === 'AssignmentExpression') {
        const leftIdents = collectIdentNames(n['left']);
        return leftIdents.has(declName);
      }
      if (n.type === 'UpdateExpression') {
        return collectIdentNames(n['argument']).has(declName);
      }
      return false;
    });

    if (kind === 'let' && mutations.length > 0) {
      return {
        strategyId: null,
        reason: `Variable \`${declName}\` is reassigned in scope; cannot convert to \`const\`.`,
      };
    }

    const kwSlice = content.slice(range.start, range.start + kind.length);
    if (kwSlice !== kind) {
      return { strategyId: null, reason: 'Unexpected keyword prefix mismatch on VariableDeclaration.' };
    }

    const nextKeyword = mutations.length === 0 ? 'const' : 'let';
    return {
      strategyId: 'REP-QUAL-VAR',
      operations: [
        buildPatchOp({
          strategyId: 'REP-QUAL-VAR',
          filePath,
          content,
          startOffset: range.start,
          endOffset: range.start + kind.length,
          startLine: span.start,
          endLine: span.start,
          replacementText: nextKeyword,
          astNodeType: 'VariableDeclaration',
        }),
      ],
      explanation: `Convert \`${kind} ${declName}\` to block-scoped \`${nextKeyword}\`.`,
    };
  }

  // 6. QUAL-DEAD-001 (unreachable trailing statements ONLY, not internal functions) -> REP-QUAL-DEAD
  if (finding.ruleId === 'QUAL-DEAD-001') {
    if (!finding.title.includes('Unreachable')) {
      return {
        strategyId: null,
        reason: 'Manual review required: unused internal function removal requires confirming no dynamic reflection calls.',
      };
    }
    const terminators = new Set(['ReturnStatement', 'ThrowStatement', 'BreakStatement', 'ContinueStatement']);
    const hoistedOrType = new Set([
      'FunctionDeclaration',
      'EmptyStatement',
      'TSTypeAliasDeclaration',
      'TSInterfaceDeclaration',
      'TSDeclareFunction',
    ]);
    const blocks = collectNodes(program, (n) => n.type === 'BlockStatement' && overlapsTargetLines(n, fStart, fEnd));
    for (const blk of blocks) {
      const stmts = Array.isArray(blk['body']) ? (blk['body'] as AstNode[]) : [];
      for (let i = 0; i < stmts.length; i += 1) {
        if (!terminators.has(String(stmts[i].type))) continue;
        const dead = stmts.slice(i + 1).filter((s) => !hoistedOrType.has(String(s.type)));
        if (dead.length > 0 && overlapsTargetLines(dead[0], fStart, fEnd)) {
          const rStart = getByteRange(dead[0]);
          const rEnd = getByteRange(dead[dead.length - 1]);
          if (!rStart || !rEnd) continue;
          const del = expandLineDeletionRange(content, rStart.start, rEnd.end);
          return {
            strategyId: 'REP-QUAL-DEAD',
            operations: [
              buildPatchOp({
                strategyId: 'REP-QUAL-DEAD',
                filePath,
                content,
                startOffset: del.start,
                endOffset: del.end,
                startLine: getLineSpan(dead[0]).start,
                endLine: getLineSpan(dead[dead.length - 1]).end,
                replacementText: '',
                astNodeType: 'BlockStatement.unreachableTail',
              }),
            ],
            explanation: `Remove ${dead.length} provably unreachable statement(s) after control-flow terminator.`,
          };
        }
      }
    }
    return { strategyId: null, reason: 'Could not isolate contiguous unreachable statement tail.' };
  }

  // 7. QUAL-DEBUG-001 (debugger or standalone console.log/debug) -> REP-QUAL-DEBUG
  if (finding.ruleId === 'QUAL-DEBUG-001') {
    const debugNodes = collectNodes(program, (n) => {
      if (!overlapsTargetLines(n, fStart, fEnd)) return false;
      if (n.type === 'DebuggerStatement') return true;
      if (n.type === 'ExpressionStatement' && (n['expression'] as AstNode | undefined)?.type === 'CallExpression') {
        const call = n['expression'] as AstNode;
        const callee = call['callee'] as AstNode | undefined;
        if (callee?.type === 'MemberExpression') {
          const obj = callee['object'] as AstNode | undefined;
          const prop = callee['property'] as AstNode | undefined;
          return (
            obj?.type === 'Identifier' &&
            obj['name'] === 'console' &&
            prop?.type === 'Identifier' &&
            (prop['name'] === 'log' || prop['name'] === 'debug')
          );
        }
      }
      return false;
    });

    if (debugNodes.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: debug finding is a TODO/FIXME comment marker or compound expression.',
      };
    }

    const target = debugNodes[0];
    const r = getByteRange(target);
    if (!r) return { strategyId: null, reason: 'Missing byte offsets for debug statement.' };
    const del = expandLineDeletionRange(content, r.start, r.end);
    const span = getLineSpan(target);
    return {
      strategyId: 'REP-QUAL-DEBUG',
      operations: [
        buildPatchOp({
          strategyId: 'REP-QUAL-DEBUG',
          filePath,
          content,
          startOffset: del.start,
          endOffset: del.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: '',
          astNodeType: String(target.type),
        }),
      ],
      explanation: `Remove stray \`${target.type === 'DebuggerStatement' ? 'debugger' : 'console.log/debug'}\` statement.`,
    };
  }

  // 8. QUAL-TYPE-001 (`: any` / `as any`) -> REP-QUAL-TYPE
  if (finding.ruleId === 'QUAL-TYPE-001') {
    if (finding.title.includes('@ts-ignore') || finding.title.includes('double type assertion')) {
      return {
        strategyId: null,
        reason: 'Manual review required: `@ts-ignore` directives and double casts require structural type refactoring.',
      };
    }
    const anyNodes = collectNodes(program, (n) => n.type === 'TSAnyKeyword' && overlapsTargetLines(n, fStart, fEnd));
    if (anyNodes.length === 0) {
      return { strategyId: null, reason: 'Expected TSAnyKeyword AST node was not found at target line.' };
    }
    const target = anyNodes[0];
    const r = getByteRange(target);
    if (!r || content.slice(r.start, r.end) !== 'any') {
      return { strategyId: null, reason: 'Exact `any` token could not be verified at target range.' };
    }
    const span = getLineSpan(target);
    return {
      strategyId: 'REP-QUAL-TYPE',
      operations: [
        buildPatchOp({
          strategyId: 'REP-QUAL-TYPE',
          filePath,
          content,
          startOffset: r.start,
          endOffset: r.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: 'unknown',
          astNodeType: 'TSAnyKeyword',
        }),
      ],
      explanation: 'Replace explicit `any` type keyword with stricter `unknown`.',
    };
  }

  // 9. PERF-STRING-001 (`JSON.parse(JSON.stringify(x))`) -> REP-PERF-STRING-CLONE
  if (finding.ruleId === 'PERF-STRING-001') {
    const cloneCalls = collectNodes(program, (n) => {
      if (n.type !== 'CallExpression' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      const callee = n['callee'] as AstNode | undefined;
      const obj = callee?.['object'] as AstNode | undefined;
      const prop = callee?.['property'] as AstNode | undefined;
      if (obj?.type !== 'Identifier' || obj['name'] !== 'JSON' || prop?.type !== 'Identifier' || prop['name'] !== 'parse') {
        return false;
      }
      const args = Array.isArray(n['arguments']) ? (n['arguments'] as AstNode[]) : [];
      if (args.length !== 1 || args[0].type !== 'CallExpression') return false;
      const innerCall = args[0];
      const icCallee = innerCall['callee'] as AstNode | undefined;
      const icObj = icCallee?.['object'] as AstNode | undefined;
      const icProp = icCallee?.['property'] as AstNode | undefined;
      const icArgs = Array.isArray(innerCall['arguments']) ? (innerCall['arguments'] as AstNode[]) : [];
      return (
        icObj?.type === 'Identifier' &&
        icObj['name'] === 'JSON' &&
        icProp?.type === 'Identifier' &&
        icProp['name'] === 'stringify' &&
        icArgs.length === 1
      );
    });

    if (cloneCalls.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: only direct `JSON.parse(JSON.stringify(arg))` calls can be deterministically rewritten to `structuredClone(arg)`.',
      };
    }

    const outer = cloneCalls[0];
    const inner = (outer['arguments'] as AstNode[])[0];
    const innerArg = (inner['arguments'] as AstNode[])[0];
    const outerRange = getByteRange(outer);
    const argRange = getByteRange(innerArg);
    if (!outerRange || !argRange) return { strategyId: null, reason: 'Missing byte ranges for JSON clone AST.' };
    const span = getLineSpan(outer);
    const argSlice = content.slice(argRange.start, argRange.end);
    return {
      strategyId: 'REP-PERF-STRING-CLONE',
      operations: [
        buildPatchOp({
          strategyId: 'REP-PERF-STRING-CLONE',
          filePath,
          content,
          startOffset: outerRange.start,
          endOffset: outerRange.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: `structuredClone(${argSlice})`,
          astNodeType: 'CallExpression',
        }),
      ],
      explanation: `Replace \`JSON.parse(JSON.stringify(${argSlice}))\` with native \`structuredClone(${argSlice})\`.`,
    };
  }

  // 10. PERF-ARRAY-001 (`arr = [...arr, item]`) -> REP-PERF-ARRAY-SPREAD
  if (finding.ruleId === 'PERF-ARRAY-001') {
    const stmts = collectNodes(program, (n) => {
      if (n.type !== 'ExpressionStatement' || !overlapsTargetLines(n, fStart, fEnd)) return false;
      const expr = n['expression'] as AstNode | undefined;
      if (expr?.type !== 'AssignmentExpression' || expr['operator'] !== '=') return false;
      const left = expr['left'] as AstNode | undefined;
      const right = expr['right'] as AstNode | undefined;
      if (left?.type !== 'Identifier' || right?.type !== 'ArrayExpression') return false;
      const elems = Array.isArray(right['elements']) ? (right['elements'] as AstNode[]) : [];
      if (elems.length !== 2 || elems[0]?.type !== 'SpreadElement') return false;
      const spreadArg = elems[0]['argument'] as AstNode | undefined;
      return spreadArg?.type === 'Identifier' && spreadArg['name'] === left['name'];
    });

    if (stmts.length !== 1) {
      return {
        strategyId: null,
        reason: 'Manual review required: only direct `arr = [...arr, item]` loop statements support safe `arr.push(item)` rewrite.',
      };
    }

    const stmt = stmts[0];
    const expr = stmt['expression'] as AstNode;
    const arrName = String((expr['left'] as AstNode)['name']);
    const pushedNode = ((expr['right'] as AstNode)['elements'] as AstNode[])[1];
    const stmtRange = getByteRange(stmt);
    const itemRange = getByteRange(pushedNode);
    if (!stmtRange || !itemRange) return { strategyId: null, reason: 'Missing byte ranges for spread assignment.' };
    const span = getLineSpan(stmt);
    const itemText = content.slice(itemRange.start, itemRange.end);
    return {
      strategyId: 'REP-PERF-ARRAY-SPREAD',
      operations: [
        buildPatchOp({
          strategyId: 'REP-PERF-ARRAY-SPREAD',
          filePath,
          content,
          startOffset: stmtRange.start,
          endOffset: stmtRange.end,
          startLine: span.start,
          endLine: span.end,
          replacementText: `${arrName}.push(${itemText});`,
          astNodeType: 'ExpressionStatement',
        }),
      ],
      explanation: `Replace O(n^2) array spread copy with O(1) amortized \`${arrName}.push(${itemText});\`.`,
    };
  }

  // 11. PERF-ASYNC-001 (consecutive independent awaits) -> REP-PERF-ASYNC-ALL
  if (finding.ruleId === 'PERF-ASYNC-001') {
    const blocks = collectNodes(program, (n) => n.type === 'BlockStatement' && overlapsTargetLines(n, fStart, fEnd));
    for (const blk of blocks) {
      const stmts = Array.isArray(blk['body']) ? (blk['body'] as AstNode[]) : [];
      const matching = stmts.filter((st) => {
        const sp = getLineSpan(st);
        return sp.start >= fStart && sp.end <= fEnd;
      });
      if (matching.length < 2 || matching.length > 4) continue;
      const validAll = matching.every((st) => {
        if (st.type !== 'VariableDeclaration') return false;
        const decls = Array.isArray(st['declarations']) ? (st['declarations'] as AstNode[]) : [];
        return (
          decls.length === 1 &&
          (decls[0]['id'] as AstNode | undefined)?.type === 'Identifier' &&
          (decls[0]['init'] as AstNode | undefined)?.type === 'AwaitExpression'
        );
      });
      if (!validAll) continue;

      const firstRange = getByteRange(matching[0]);
      const lastRange = getByteRange(matching[matching.length - 1]);
      if (!firstRange || !lastRange) continue;

      const varNames: string[] = [];
      const awaitArgs: string[] = [];
      for (const st of matching) {
        const decl = (st['declarations'] as AstNode[])[0];
        varNames.push(String((decl['id'] as AstNode)['name']));
        const awaitNode = decl['init'] as AstNode;
        const argRange = getByteRange(awaitNode['argument'] as AstNode);
        if (!argRange) continue;
        awaitArgs.push(content.slice(argRange.start, argRange.end));
      }
      if (varNames.length !== awaitArgs.length) continue;

      return {
        strategyId: 'REP-PERF-ASYNC-ALL',
        operations: [
          buildPatchOp({
            strategyId: 'REP-PERF-ASYNC-ALL',
            filePath,
            content,
            startOffset: firstRange.start,
            endOffset: lastRange.end,
            startLine: getLineSpan(matching[0]).start,
            endLine: getLineSpan(matching[matching.length - 1]).end,
            replacementText: `const [${varNames.join(', ')}] = await Promise.all([${awaitArgs.join(', ')}]);`,
            astNodeType: 'VariableDeclarationBatch',
          }),
        ],
        explanation: `Run ${varNames.length} independent awaited operations concurrently via \`Promise.all([...])\`.`,
      };
    }
    return {
      strategyId: null,
      reason: 'Manual review required: awaited declarations use destructuring or exceed deterministic batch rewrite preconditions.',
    };
  }

  return {
    strategyId: null,
    reason: `Unsupported automated AST repair for rule "${finding.ruleId}".`,
  };
}
