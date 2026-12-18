import crypto from 'node:crypto';
import type {
  AstNode,
  ImportGraph,
  RepositoryIntelligenceResult,
  ScannedFileEntry,
  SymbolIndex,
} from '../../intelligence/index.ts';
import { parseRawAstProgram } from '../../intelligence/index.ts';
import { maskSecretForEvidence } from './secretScanner.ts';
import { getSecurityRule } from './rules.ts';
import type {
  SecurityFinding,
  SecurityVulnerabilityCategory,
  SourceSinkTrace,
  TaintStep,
} from './types.ts';

interface FunctionSummary {
  filePath: string;
  name: string;
  params: string[];
  returnsTaintedParams: Set<number>;
  paramSinks: Array<{
    paramIndex: number;
    ruleId: string;
    category: SecurityVulnerabilityCategory;
    sinkExpression: string;
    line: number;
    column: number;
  }>;
}

interface VariableTaintState {
  root: TaintStep;
  path: TaintStep[];
  sanitizedFor: Set<SecurityVulnerabilityCategory>;
}

interface AnalysisContext {
  intelligence: RepositoryIntelligenceResult;
  filesByPath: Map<string, ScannedFileEntry>;
  parsedAsts: Map<string, AstNode>;
  functionSummaries: Map<string, Map<string, FunctionSummary>>;
}

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments']);
const SQL_KEYWORD_RE = /\b(SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+.+\s+SET|DELETE\s+FROM|UNION\s+SELECT|DROP\s+TABLE|WHERE\s+)/i;
const SQL_PARAMETER_PLACEHOLDER_RE = /(\?|\$\d+|@\w+|:\w+|%s)/;
const SQL_SINK_METHODS = new Set([
  'query',
  'execute',
  'executeQuery',
  'raw',
  '$queryRawUnsafe',
  '$executeRawUnsafe',
  'all',
  'get',
  'run',
  'prepare',
]);
const FS_SINK_METHODS = new Set([
  'readFile',
  'readFileSync',
  'writeFile',
  'writeFileSync',
  'createReadStream',
  'createWriteStream',
  'unlink',
  'unlinkSync',
  'rm',
  'rmSync',
  'readdir',
  'readdirSync',
  'sendFile',
  'download',
  'open',
]);
const TAINT_ROOT_BASES = new Set([
  'req.query',
  'req.params',
  'req.body',
  'req.headers',
  'req.cookies',
  'request.args',
  'request.form',
  'request.json',
  'ctx.query',
  'ctx.params',
  'ctx.request.body',
  'window.location',
  'document.location',
  'location.search',
  'location.hash',
  'process.argv',
]);
const SECURITY_TOKEN_NAME_RE =
  /(token|secret|session|csrf|auth|salt|nonce|otp|password|apikey|api_key|key)/i;
const PUBLIC_EXPRESS_ROUTE_RE =
  /\/(health|status|ping|login|signin|signup|register|guest|auth|oauth|callback|webhook|verify-email|forgot-password|reset-password)\b/i;

function makeFindingId(ruleId: string, filePath: string, line: number, extra: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${ruleId}::${filePath}::${line}::${extra}`)
    .digest('hex')
    .slice(0, 12);
  return `sec_${hash}`;
}

function getLine(node: AstNode): number {
  return Number(node.loc?.start?.line) || 1;
}

function getCol(node: AstNode): number {
  return (Number(node.loc?.start?.column) || 0) + 1;
}

function getEndLine(node: AstNode): number {
  return Number(node.loc?.end?.line) || getLine(node);
}

function getEndCol(node: AstNode): number {
  return (Number(node.loc?.end?.column) || 0) + 1;
}

function srcSlice(code: string, node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as AstNode;
  if (typeof n.start === 'number' && typeof n.end === 'number' && n.end >= n.start) {
    return code.slice(n.start, n.end).trim();
  }
  return '';
}

function calleePath(node: unknown, code: string): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') return n['name'];
  if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
    const obj = calleePath(n['object'], code);
    const prop = n['property'] as AstNode | undefined;
    const pName =
      prop?.type === 'Identifier' && typeof prop['name'] === 'string'
        ? prop['name']
        : prop?.type === 'StringLiteral' && typeof prop['value'] === 'string'
          ? prop['value']
          : '';
    return obj && pName ? `${obj}.${pName}` : obj || pName;
  }
  return srcSlice(code, n).slice(0, 100);
}

function extractStringLiteral(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  const n = node as AstNode;
  if (n.type === 'StringLiteral' && typeof n['value'] === 'string') {
    return n['value'];
  }
  if (
    n.type === 'TemplateLiteral' &&
    Array.isArray(n['expressions']) &&
    n['expressions'].length === 0 &&
    Array.isArray(n['quasis']) &&
    n['quasis'].length === 1
  ) {
    const q = n['quasis'][0] as AstNode;
    const cooked = (q['value'] as Record<string, unknown> | undefined)?.['cooked'];
    return typeof cooked === 'string' ? cooked : null;
  }
  return null;
}

function collectIdentifiers(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') {
    out.push(n['name']);
    return out;
  }
  if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
    collectIdentifiers(n['object'], out);
    if (n['computed']) collectIdentifiers(n['property'], out);
    return out;
  }
  for (const [k, v] of Object.entries(n)) {
    if (SKIP_KEYS.has(k) || !v) continue;
    if (Array.isArray(v)) {
      for (const ch of v) collectIdentifiers(ch, out);
    } else if (typeof v === 'object') {
      collectIdentifiers(v, out);
    }
  }
  return out;
}

function isDirectUntrustedSourceExpr(node: unknown, code: string): string | null {
  if (!node || typeof node !== 'object') return null;
  const exprText = calleePath(node, code);
  for (const base of TAINT_ROOT_BASES) {
    if (exprText === base || exprText.startsWith(`${base}.`) || exprText.startsWith(`${base}[`)) {
      return exprText;
    }
  }
  const n = node as AstNode;
  if (n.type === 'CallExpression') {
    const cp = calleePath(n['callee'], code);
    if (cp.includes('URLSearchParams') && cp.endsWith('.get')) return `${cp}(...)`;
  }
  if (n.type === 'NewExpression' && calleePath(n['callee'], code) === 'URLSearchParams') {
    return 'new URLSearchParams(...)';
  }
  return null;
}

function detectSanitizerCategories(
  node: unknown,
  code: string,
): SecurityVulnerabilityCategory[] {
  if (!node || typeof node !== 'object') return [];
  const n = node as AstNode;
  if (n.type !== 'CallExpression') return [];
  const cp = calleePath(n['callee'], code);
  const lower = cp.toLowerCase();

  if (cp === 'Number' || cp === 'parseInt' || cp === 'parseFloat' || lower.includes('escapesql')) {
    return ['sql_injection'];
  }
  if (
    lower.includes('dompurify.sanitize') ||
    lower.includes('sanitizehtml') ||
    lower.includes('escapehtml') ||
    cp === 'encodeURIComponent' ||
    cp === 'encodeURI'
  ) {
    return ['xss'];
  }
  if (lower === 'path.basename' || lower === 'basename' || lower.includes('shellescape')) {
    return ['path_traversal', 'command_injection'];
  }
  return [];
}

function walkNodes(root: unknown, visitor: (node: AstNode, ancestors: AstNode[]) => void): void {
  const seen = new Set<object>();
  const stack: AstNode[] = [];

  function walk(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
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

function resolveCalleeAcrossRepo(
  sourceFile: string,
  calleeName: string,
  parsedAsts: Map<string, AstNode>,
  importGraph: ImportGraph,
  symbolIndex: SymbolIndex,
): { targetFile: string; targetName: string } | null {
  const cleanName = calleeName.split('.')[0];
  const rootProgram = parsedAsts.get(sourceFile);
  if (!rootProgram) return null;

  // Check same-file function definition first
  const fileSymIds = symbolIndex.byFile[sourceFile] || [];
  for (const sid of fileSymIds) {
    const sym = symbolIndex.byId[sid];
    if (sym && sym.kind === 'function' && sym.name === cleanName) {
      return { targetFile: sourceFile, targetName: cleanName };
    }
  }

  // Check resolved internal import edges
  const body = Array.isArray(rootProgram['body']) ? (rootProgram['body'] as AstNode[]) : [];
  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const modSrc = (stmt['source'] as AstNode | undefined)?.['value'];
    if (typeof modSrc !== 'string') continue;

    const specs = Array.isArray(stmt['specifiers']) ? (stmt['specifiers'] as AstNode[]) : [];
    for (const sp of specs) {
      const localName = (sp['local'] as AstNode | undefined)?.['name'];
      if (localName !== cleanName) continue;

      const edge = importGraph.edges.find(
        (e) =>
          e.sourceFile === sourceFile &&
          e.importedModule === modSrc &&
          e.resolutionStatus === 'resolved_internal' &&
          e.resolvedInternalFile,
      );
      if (!edge || !edge.resolvedInternalFile) return null;

      const importedName =
        sp.type === 'ImportDefaultSpecifier'
          ? 'default'
          : String(((sp['imported'] as AstNode | undefined)?.['name']) || localName);

      return { targetFile: edge.resolvedInternalFile, targetName: importedName };
    }
  }

  return null;
}

function exprUsesDynamicInterpolation(node: unknown, code: string): boolean {
  if (!node || typeof node !== 'object') return false;
  const n = node as AstNode;
  if (n.type === 'TemplateLiteral') {
    return Array.isArray(n['expressions']) && n['expressions'].length > 0;
  }
  if (n.type === 'BinaryExpression' && n['operator'] === '+') {
    const leftLit = extractStringLiteral(n['left']);
    const rightLit = extractStringLiteral(n['right']);
    return leftLit === null || rightLit === null;
  }
  const txt = srcSlice(code, n);
  return txt.includes('${') || txt.includes('+');
}

function hasObjectPropFalse(objNode: unknown, propName: string): boolean {
  if (!objNode || typeof objNode !== 'object') return false;
  const n = objNode as AstNode;
  if (n.type !== 'ObjectExpression' || !Array.isArray(n['properties'])) return false;
  for (const prop of n['properties'] as AstNode[]) {
    if (prop.type !== 'ObjectProperty') continue;
    const key = prop['key'] as AstNode | undefined;
    const kName =
      key?.type === 'Identifier'
        ? String(key['name'])
        : key?.type === 'StringLiteral'
          ? String(key['value'])
          : '';
    if (kName === propName) {
      const val = prop['value'] as AstNode | undefined;
      if (val?.type === 'BooleanLiteral' && val['value'] === false) return true;
    }
  }
  return false;
}

function hasObjectPropTruthy(objNode: unknown, propName: string): boolean {
  if (!objNode || typeof objNode !== 'object') return false;
  const n = objNode as AstNode;
  if (n.type !== 'ObjectExpression' || !Array.isArray(n['properties'])) return false;
  return (n['properties'] as AstNode[]).some((prop) => {
    if (prop.type !== 'ObjectProperty' && prop.type !== 'ObjectMethod') return false;
    const key = prop['key'] as AstNode | undefined;
    const kName =
      key?.type === 'Identifier'
        ? String(key['name'])
        : key?.type === 'StringLiteral'
          ? String(key['value'])
          : '';
    return kName === propName;
  });
}

function isPathContainmentGuardedInFunction(
  fnNode: AstNode,
  varNames: string[],
  code: string,
): boolean {
  const fnSource = srcSlice(code, fnNode);
  if (!fnSource) return false;
  const hasContainmentHelper =
    fnSource.includes('startsWith(') &&
    (fnSource.includes('path.resolve') || fnSource.includes('realpath') || fnSource.includes('isInsideRoot'));
  const hasTraversalCheck =
    fnSource.includes("includes('..')") ||
    fnSource.includes('includes("..")') ||
    fnSource.includes('path.basename(');
  if (hasContainmentHelper || hasTraversalCheck) {
    return varNames.length === 0 || varNames.some((v) => fnSource.includes(v));
  }
  return false;
}

function extractFunctionNodes(
  program: AstNode,
  filePath: string,
): Array<{ name: string; params: string[]; node: AstNode }> {
  const out: Array<{ name: string; params: string[]; node: AstNode }> = [];
  const fnExprName = new WeakMap<object, string>();

  walkNodes(program, (n) => {
    if (n.type === 'VariableDeclarator') {
      const id = n['id'] as AstNode | undefined;
      const init = n['init'] as AstNode | undefined;
      if (
        id?.type === 'Identifier' &&
        typeof id['name'] === 'string' &&
        init &&
        (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')
      ) {
        fnExprName.set(init, id['name']);
      }
    }
  });

  walkNodes(program, (n, ancestors) => {
    if (
      n.type !== 'FunctionDeclaration' &&
      n.type !== 'ArrowFunctionExpression' &&
      n.type !== 'FunctionExpression' &&
      n.type !== 'ClassMethod'
    ) {
      return;
    }

    let name = 'anonymous';
    if (n.type === 'FunctionDeclaration') {
      const id = n['id'] as AstNode | undefined;
      const parent = ancestors[ancestors.length - 1];
      name =
        id?.type === 'Identifier' && typeof id['name'] === 'string'
          ? id['name']
          : parent?.type === 'ExportDefaultDeclaration'
            ? 'default'
            : 'anonymous';
    } else if (n.type === 'ClassMethod') {
      const key = n['key'] as AstNode | undefined;
      name = key?.type === 'Identifier' ? String(key['name']) : 'method';
    } else {
      name = fnExprName.get(n) || 'anonymous';
      const parent = ancestors[ancestors.length - 1];
      if (name === 'anonymous' && parent?.type === 'ExportDefaultDeclaration') {
        name = 'default';
      }
    }

    const rawParams = Array.isArray(n['params']) ? (n['params'] as AstNode[]) : [];
    const params = rawParams.map((p) => {
      let cur = p;
      if (cur.type === 'TSParameterProperty' && cur['parameter']) cur = cur['parameter'] as AstNode;
      if (cur.type === 'AssignmentPattern' && cur['left']) cur = cur['left'] as AstNode;
      if (cur.type === 'RestElement' && cur['argument']) cur = cur['argument'] as AstNode;
      return cur.type === 'Identifier' && typeof cur['name'] === 'string' ? cur['name'] : '';
    });

    out.push({ name, params, node: n });
  });

  void filePath;
  return out;
}

function buildFunctionSummaries(ctx: AnalysisContext): void {
  for (const [filePath, program] of ctx.parsedAsts.entries()) {
    const fileEntry = ctx.filesByPath.get(filePath);
    const code = fileEntry?.content || '';
    const fnMap = new Map<string, FunctionSummary>();
    const fnNodes = extractFunctionNodes(program, filePath);

    for (const fn of fnNodes) {
      if (!fn.name || fn.name === 'anonymous') continue;
      const paramIndexMap = new Map<string, number>();
      fn.params.forEach((p, idx) => {
        if (p) paramIndexMap.set(p, idx);
      });
      if (paramIndexMap.size === 0) {
        fnMap.set(fn.name, {
          filePath,
          name: fn.name,
          params: fn.params,
          returnsTaintedParams: new Set(),
          paramSinks: [],
        });
        continue;
      }

      const taintedFromParam = new Map<string, number>();
      for (const [pName, idx] of paramIndexMap.entries()) {
        taintedFromParam.set(pName, idx);
      }

      const returnsTaintedParams = new Set<number>();
      const paramSinks: FunctionSummary['paramSinks'] = [];

      const findParamTaint = (expr: unknown, targetCategory?: SecurityVulnerabilityCategory): number | null => {
        const sanCats = detectSanitizerCategories(expr, code);
        if (targetCategory && sanCats.includes(targetCategory)) return null;
        if (!targetCategory && sanCats.length > 0) return null;

        const ids = collectIdentifiers(expr);
        for (const id of ids) {
          if (taintedFromParam.has(id)) {
            return taintedFromParam.get(id)!;
          }
        }
        return null;
      };

      walkNodes(fn.node, (node) => {
        if (node.type === 'VariableDeclarator') {
          const id = node['id'] as AstNode | undefined;
          const init = node['init'] as AstNode | undefined;
          if (id?.type === 'Identifier' && typeof id['name'] === 'string' && init) {
            const pIdx = findParamTaint(init);
            if (pIdx !== null) taintedFromParam.set(id['name'], pIdx);
          }
        } else if (node.type === 'ReturnStatement' && node['argument']) {
          const pIdx = findParamTaint(node['argument']);
          if (pIdx !== null) returnsTaintedParams.add(pIdx);
        } else if (node.type === 'CallExpression') {
          const cp = calleePath(node['callee'], code);
          const method = cp.split('.').pop() || '';
          const args = Array.isArray(node['arguments']) ? (node['arguments'] as AstNode[]) : [];

          if (SQL_SINK_METHODS.has(method) && args.length >= 1) {
            const sqlText = srcSlice(code, args[0]);
            const lit0 = extractStringLiteral(args[0]);
            const isParameterized =
              lit0 !== null && args.length >= 2 && SQL_PARAMETER_PLACEHOLDER_RE.test(lit0);
            if (!isParameterized && (SQL_KEYWORD_RE.test(sqlText) || /query|sql|stmt/i.test(sqlText))) {
              const pIdx = findParamTaint(args[0], 'sql_injection');
              if (pIdx !== null) {
                paramSinks.push({
                  paramIndex: pIdx,
                  ruleId: 'SEC-SQLI-001',
                  category: 'sql_injection',
                  sinkExpression: srcSlice(code, node).slice(0, 180),
                  line: getLine(node),
                  column: getCol(node),
                });
              }
            }
          } else if (
            cp === 'exec' ||
            cp === 'execSync' ||
            cp === 'child_process.exec' ||
            cp === 'child_process.execSync' ||
            ((cp === 'spawn' || cp === 'spawnSync' || cp.endsWith('.spawn')) &&
              args.length >= 3 &&
              hasObjectPropTruthy(args[2], 'shell'))
          ) {
            if (args[0]) {
              const pIdx = findParamTaint(args[0], 'command_injection');
              if (pIdx !== null) {
                paramSinks.push({
                  paramIndex: pIdx,
                  ruleId: 'SEC-CMD-001',
                  category: 'command_injection',
                  sinkExpression: srcSlice(code, node).slice(0, 180),
                  line: getLine(node),
                  column: getCol(node),
                });
              }
            }
          } else if (FS_SINK_METHODS.has(method) && args.length >= 1) {
            const pIdx = findParamTaint(args[0], 'path_traversal');
            if (pIdx !== null && !isPathContainmentGuardedInFunction(fn.node, [fn.params[pIdx] || ''], code)) {
              paramSinks.push({
                paramIndex: pIdx,
                ruleId: 'SEC-PATH-001',
                category: 'path_traversal',
                sinkExpression: srcSlice(code, node).slice(0, 180),
                line: getLine(node),
                column: getCol(node),
              });
            }
          }
        }
      });

      fnMap.set(fn.name, {
        filePath,
        name: fn.name,
        params: fn.params,
        returnsTaintedParams,
        paramSinks,
      });
    }

    ctx.functionSummaries.set(filePath, fnMap);
  }
}

function analyzeAstFileSecurity(
  filePath: string,
  program: AstNode,
  entry: ScannedFileEntry,
  ctx: AnalysisContext,
  findings: SecurityFinding[],
  unresolvedFlows: SourceSinkTrace[],
): void {
  const code = entry.content || '';
  const lines = code.split(/\r?\n/);
  const getEvidence = (line: number) =>
    maskSecretForEvidence(lines[Math.max(0, line - 1)] || '');

  const fnNodes = extractFunctionNodes(program, filePath);
  const scopes: Array<{ name: string; params: string[]; node: AstNode; isTopLevel: boolean }> = [
    ...fnNodes.map((f) => ({ ...f, isTopLevel: false })),
    { name: '<module>', params: [], node: program, isTopLevel: true },
  ];

  // Track which AST nodes were handled inside a function scope so <module> doesn't duplicate them
  const visitedCallLines = new Set<string>();

  const pushFinding = (f: SecurityFinding) => {
    const key = `${f.ruleId}::${f.startLine}`;
    if (visitedCallLines.has(key)) return;
    visitedCallLines.add(key);
    findings.push(f);
  };

  for (const scope of scopes) {
    const varTaint = new Map<string, VariableTaintState>();
    const sanitizedVars = new Map<string, Set<SecurityVulnerabilityCategory>>();

    const isExprSanitizedFor = (expr: unknown, category: SecurityVulnerabilityCategory): boolean => {
      if (!expr || typeof expr !== 'object') return false;
      const n = expr as AstNode;
      if (detectSanitizerCategories(n, code).includes(category)) return true;
      if (extractStringLiteral(n) !== null) return true;
      if (n.type === 'NumericLiteral' || n.type === 'BooleanLiteral') return true;
      if (n.type === 'Identifier' && typeof n['name'] === 'string') {
        return Boolean(sanitizedVars.get(n['name'])?.has(category));
      }
      if (n.type === 'TemplateLiteral' && Array.isArray(n['expressions'])) {
        return (n['expressions'] as unknown[]).length > 0 &&
          (n['expressions'] as unknown[]).every((sub) => isExprSanitizedFor(sub, category));
      }
      if (n.type === 'BinaryExpression' && n['operator'] === '+') {
        return isExprSanitizedFor(n['left'], category) && isExprSanitizedFor(n['right'], category);
      }
      return false;
    };

    const findEmbeddedDirectSource = (
      node: unknown,
      targetCategory?: SecurityVulnerabilityCategory,
    ): { expression: string; node: AstNode } | null => {
      if (!node || typeof node !== 'object') return null;
      const n = node as AstNode;
      const san = detectSanitizerCategories(n, code);
      if (targetCategory && san.includes(targetCategory)) return null;
      if (!targetCategory && san.length > 0) return null;

      const direct = isDirectUntrustedSourceExpr(n, code);
      if (direct) return { expression: direct, node: n };

      if (n.type === 'CallExpression' && Array.isArray(n['arguments'])) {
        for (const arg of n['arguments']) {
          const hit = findEmbeddedDirectSource(arg, targetCategory);
          if (hit) return hit;
        }
        return null;
      }
      if (n.type === 'TemplateLiteral' && Array.isArray(n['expressions'])) {
        for (const sub of n['expressions']) {
          const hit = findEmbeddedDirectSource(sub, targetCategory);
          if (hit) return hit;
        }
        return null;
      }
      if (n.type === 'BinaryExpression') {
        return (
          findEmbeddedDirectSource(n['left'], targetCategory) ||
          findEmbeddedDirectSource(n['right'], targetCategory)
        );
      }
      if (n.type === 'ObjectExpression' && Array.isArray(n['properties'])) {
        for (const prop of n['properties']) {
          const pVal = (prop as AstNode | undefined)?.['value'];
          const hit = findEmbeddedDirectSource(pVal, targetCategory);
          if (hit) return hit;
        }
      }
      if (n.type === 'JSXExpressionContainer') {
        return findEmbeddedDirectSource(n['expression'], targetCategory);
      }
      return null;
    };

    const inspectExprTaint = (
      expr: unknown,
      targetCategory?: SecurityVulnerabilityCategory,
    ): VariableTaintState | null => {
      if (!expr || typeof expr !== 'object') return null;

      const sanitized = detectSanitizerCategories(expr, code);
      if (targetCategory && sanitized.includes(targetCategory)) {
        return null;
      }
      if (targetCategory && isExprSanitizedFor(expr, targetCategory)) {
        return null;
      }

      const embeddedDirect = findEmbeddedDirectSource(expr, targetCategory);
      if (embeddedDirect) {
        const step: TaintStep = {
          filePath,
          line: getLine(embeddedDirect.node),
          column: getCol(embeddedDirect.node),
          expression: embeddedDirect.expression,
          kind: 'source',
        };
        return { root: step, path: [step], sanitizedFor: new Set(sanitized) };
      }

      const n = expr as AstNode;

      // Cross-file / local function return transfer: const user = getUser(req.query.id)
      if (n.type === 'CallExpression') {
        const cp = calleePath(n['callee'], code);
        const args = Array.isArray(n['arguments']) ? (n['arguments'] as AstNode[]) : [];
        const resolved = resolveCalleeAcrossRepo(
          filePath,
          cp,
          ctx.parsedAsts,
          ctx.intelligence.importGraph,
          ctx.intelligence.symbolIndex,
        );
        if (resolved) {
          const targetSummary = ctx.functionSummaries
            .get(resolved.targetFile)
            ?.get(resolved.targetName);
          if (targetSummary) {
            for (let i = 0; i < args.length; i += 1) {
              if (!targetSummary.returnsTaintedParams.has(i)) continue;
              const argState = inspectExprTaint(args[i], targetCategory);
              if (argState) {
                const transferStep: TaintStep = {
                  filePath: resolved.targetFile,
                  line: getLine(n),
                  column: getCol(n),
                  symbol: `${resolved.targetName}(...)`,
                  expression: srcSlice(code, n).slice(0, 120),
                  kind: 'call_transfer',
                };
                return {
                  root: argState.root,
                  path: [...argState.path, transferStep],
                  sanitizedFor: argState.sanitizedFor,
                };
              }
            }
          }
        }
      }

      // Check identifiers inside composite expression (templates, binary +, call args)
      const ids = collectIdentifiers(expr);
      for (const id of ids) {
        const state = varTaint.get(id);
        if (!state) continue;
        if (targetCategory && (state.sanitizedFor.has(targetCategory) || sanitizedVars.get(id)?.has(targetCategory))) continue;
        return state;
      }
      return null;
    };

    const scopeVisitor = (node: AstNode, ancestors: AstNode[]) => {
      // Do not descend into inner nested function scopes when scanning outer scope
      if (
        node !== scope.node &&
        (node.type === 'FunctionDeclaration' ||
          node.type === 'ArrowFunctionExpression' ||
          node.type === 'FunctionExpression' ||
          node.type === 'ClassMethod')
      ) {
        return;
      }

      const insideNestedFn =
        ancestors.some(
          (a) =>
            a !== scope.node &&
            (a.type === 'FunctionDeclaration' ||
              a.type === 'ArrowFunctionExpression' ||
              a.type === 'FunctionExpression' ||
              a.type === 'ClassMethod'),
        );
      if (insideNestedFn) return;

      // 1. Track variable taint assignments & sanitized assignments
      if (node.type === 'VariableDeclarator') {
        const id = node['id'] as AstNode | undefined;
        const init = node['init'] as AstNode | undefined;
        if (!id || !init) return;

        const targetNames =
          id.type === 'Identifier' && typeof id['name'] === 'string'
            ? [id['name']]
            : id.type === 'ObjectPattern'
              ? collectIdentifiers(id)
              : [];

        const direct = isDirectUntrustedSourceExpr(init, code);
        const sanCats = detectSanitizerCategories(init, code);
        const inherited = sanCats.length === 0 ? inspectExprTaint(init) : null;

        if (direct) {
          const step: TaintStep = {
            filePath,
            line: getLine(node),
            column: getCol(node),
            symbol: targetNames[0] || null,
            expression: direct,
            kind: 'source',
          };
          for (const nm of targetNames) {
            varTaint.set(nm, { root: step, path: [step], sanitizedFor: new Set() });
          }
        } else if (inherited) {
          const assignStep: TaintStep = {
            filePath,
            line: getLine(node),
            column: getCol(node),
            symbol: targetNames[0] || null,
            expression: srcSlice(code, node).slice(0, 140),
            kind: 'assignment',
          };
          for (const nm of targetNames) {
            varTaint.set(nm, {
              root: inherited.root,
              path: [...inherited.path, assignStep],
              sanitizedFor: new Set(inherited.sanitizedFor),
            });
          }
        } else if (sanCats.length > 0) {
          for (const nm of targetNames) {
            const sanSet = new Set(sanitizedVars.get(nm) || []);
            for (const c of sanCats) sanSet.add(c);
            sanitizedVars.set(nm, sanSet);
            const existing = varTaint.get(nm);
            if (existing) {
              const nextSet = new Set(existing.sanitizedFor);
              for (const c of sanCats) nextSet.add(c);
              varTaint.set(nm, { ...existing, sanitizedFor: nextSet });
            }
          }
        }
      } else if (node.type === 'AssignmentExpression') {
        const left = node['left'] as AstNode | undefined;
        const right = node['right'] as AstNode | undefined;
        if (!left || !right) return;

        // DOM XSS Sink: el.innerHTML = expr / el.outerHTML = expr
        if (left.type === 'MemberExpression') {
          const prop = (left['property'] as AstNode | undefined)?.['name'];
          if (prop === 'innerHTML' || prop === 'outerHTML') {
            const literalVal = extractStringLiteral(right);
            const sanCats = detectSanitizerCategories(right, code);
            if (literalVal === null && !sanCats.includes('xss')) {
              const taint = inspectExprTaint(right, 'xss');
              const rule = getSecurityRule('SEC-XSS-001');
              const line = getLine(node);
              const sinkStep: TaintStep = {
                filePath,
                line,
                column: getCol(node),
                expression: `${calleePath(left, code)} = ...`,
                kind: 'sink',
              };
              const trace: SourceSinkTrace | undefined = taint
                ? {
                    status: 'confirmed_flow',
                    category: 'xss',
                    ruleId: rule.ruleId,
                    source: taint.root,
                    sink: sinkStep,
                    path: [...taint.path, sinkStep],
                    crossFile: taint.path.some((p) => p.filePath !== filePath),
                  }
                : undefined;

              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, prop),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: `${rule.title} (.${prop})`,
                category: rule.category,
                severity: taint ? 'critical' : rule.severity,
                confidence: taint ? 0.96 : 0.85,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                endColumn: getEndCol(node),
                evidence: getEvidence(line),
                explanation: taint
                  ? `Untrusted source (${taint.root.expression}) flows into DOM HTML sink .${prop} without sanitization.`
                  : `Dynamic expression assigned directly to .${prop} without recognized HTML sanitization.`,
                sourceSinkTrace: trace,
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: taint ? 'ast_taint_flow' : 'ast_pattern',
              });
            }
          }

          // process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
          const lhsText = calleePath(left, code);
          if (
            lhsText.includes('NODE_TLS_REJECT_UNAUTHORIZED') &&
            extractStringLiteral(right) === '0'
          ) {
            const rule = getSecurityRule('SEC-TLS-001');
            const line = getLine(node);
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, lhsText),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'security',
              title: rule.title,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine: getEndLine(node),
              startColumn: getCol(node),
              evidence: getEvidence(line),
              explanation: 'Global TLS certificate verification disabled via NODE_TLS_REJECT_UNAUTHORIZED="0".',
              remediationGuidance: rule.remediationGuidance,
              repairEligible: rule.autoFixSupported,
              detectionMethod: 'ast_pattern',
            });
          }
        } else if (left.type === 'Identifier' && typeof left['name'] === 'string') {
          const inherited = inspectExprTaint(right);
          if (inherited) {
            varTaint.set(left['name'], inherited);
          }
        }
      } else if (node.type === 'JSXAttribute') {
        const attrName = (node['name'] as AstNode | undefined)?.['name'];
        if (attrName === 'dangerouslySetInnerHTML') {
          const valExpr = node['value'] as AstNode | undefined;
          const jsxInnerExpr = valExpr?.['expression'] as AstNode | undefined;
          const rawProps = jsxInnerExpr?.['properties'];
          const firstPropVal = Array.isArray(rawProps)
            ? (rawProps[0] as AstNode | undefined)?.['value']
            : undefined;
          const sanCats = detectSanitizerCategories(firstPropVal ?? valExpr, code);
          if (!sanCats.includes('xss')) {
            const rule = getSecurityRule('SEC-XSS-001');
            const line = getLine(node);
            const exprText = srcSlice(code, valExpr);
            const propIds = collectIdentifiers(firstPropVal ?? valExpr);
            const propVarSanitized =
              propIds.length > 0 && propIds.every((id) => Boolean(sanitizedVars.get(id)?.has('xss')));
            const sanitizedInline =
              propVarSanitized || /DOMPurify\.sanitize|sanitizeHtml|escapeHtml/i.test(exprText);
            if (!sanitizedInline) {
              const taint = inspectExprTaint(valExpr, 'xss');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, 'dangerouslySetInnerHTML'),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: `${rule.title} (dangerouslySetInnerHTML)`,
                category: rule.category,
                severity: taint ? 'critical' : rule.severity,
                confidence: taint ? 0.96 : 0.91,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation:
                  'React dangerouslySetInnerHTML bypasses automatic JSX escaping and renders raw HTML without DOMPurify sanitization.',
                sourceSinkTrace: taint
                  ? {
                      status: 'confirmed_flow',
                      category: 'xss',
                      ruleId: rule.ruleId,
                      source: taint.root,
                      sink: {
                        filePath,
                        line,
                        column: getCol(node),
                        expression: 'dangerouslySetInnerHTML',
                        kind: 'sink',
                      },
                      path: [
                        ...taint.path,
                        {
                          filePath,
                          line,
                          column: getCol(node),
                          expression: 'dangerouslySetInnerHTML',
                          kind: 'sink',
                        },
                      ],
                      crossFile: taint.path.some((p) => p.filePath !== filePath),
                    }
                  : undefined,
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: taint ? 'ast_taint_flow' : 'ast_pattern',
              });
            }
          }
        }
      } else if (node.type === 'ObjectProperty') {
        const key = node['key'] as AstNode | undefined;
        const kName =
          key?.type === 'Identifier'
            ? String(key['name'])
            : key?.type === 'StringLiteral'
              ? String(key['value'])
              : '';
        const val = node['value'] as AstNode | undefined;
        if (kName === 'rejectUnauthorized' && val?.type === 'BooleanLiteral' && val['value'] === false) {
          const rule = getSecurityRule('SEC-TLS-001');
          const line = getLine(node);
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, 'rejectUnauthorized'),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'security',
            title: rule.title,
            category: rule.category,
            severity: rule.severity,
            confidence: rule.baseConfidence,
            filePath,
            startLine: line,
            endLine: getEndLine(node),
            startColumn: getCol(node),
            evidence: getEvidence(line),
            explanation: 'TLS option rejectUnauthorized: false disables certificate chain validation.',
            remediationGuidance: rule.remediationGuidance,
            repairEligible: rule.autoFixSupported,
            detectionMethod: 'ast_pattern',
          });
        }
      } else if (node.type === 'CallExpression' || node.type === 'NewExpression') {
        const cp = calleePath(node['callee'], code);
        const method = cp.split('.').pop() || '';
        const args = Array.isArray(node['arguments']) ? (node['arguments'] as AstNode[]) : [];
        const line = getLine(node);

        // Cross-file / inter-procedural sink evaluation
        if (node.type === 'CallExpression') {
          const resolved = resolveCalleeAcrossRepo(
            filePath,
            cp,
            ctx.parsedAsts,
            ctx.intelligence.importGraph,
            ctx.intelligence.symbolIndex,
          );
          if (resolved) {
            const summary = ctx.functionSummaries.get(resolved.targetFile)?.get(resolved.targetName);
            if (summary && summary.paramSinks.length > 0) {
              for (const sinkInfo of summary.paramSinks) {
                const argNode = args[sinkInfo.paramIndex];
                if (!argNode) continue;
                const taint = inspectExprTaint(argNode, sinkInfo.category);
                if (!taint) continue;

                const rule = getSecurityRule(sinkInfo.ruleId);
                const transferStep: TaintStep = {
                  filePath,
                  line,
                  column: getCol(node),
                  symbol: resolved.targetName,
                  expression: srcSlice(code, node).slice(0, 120),
                  kind: 'call_transfer',
                };
                const sinkStep: TaintStep = {
                  filePath: resolved.targetFile,
                  line: sinkInfo.line,
                  column: sinkInfo.column,
                  symbol: resolved.targetName,
                  expression: sinkInfo.sinkExpression,
                  kind: 'sink',
                };
                const crossFile = taint.root.filePath !== resolved.targetFile || filePath !== resolved.targetFile;

                pushFinding({
                  findingId: makeFindingId(
                    rule.ruleId,
                    resolved.targetFile,
                    sinkInfo.line,
                    `${filePath}:${line}`,
                  ),
                  ruleId: rule.ruleId,
                  ruleVersion: rule.version,
                  agentId: 'security',
                  title: crossFile ? `${rule.title} (Cross-file taint flow)` : rule.title,
                  category: rule.category,
                  severity: rule.severity,
                  confidence: 0.96,
                  filePath: resolved.targetFile,
                  startLine: sinkInfo.line,
                  endLine: sinkInfo.line,
                  startColumn: sinkInfo.column,
                  evidence: maskSecretForEvidence(
                    (ctx.filesByPath.get(resolved.targetFile)?.content || '').split(/\r?\n/)[
                      Math.max(0, sinkInfo.line - 1)
                    ] || sinkInfo.sinkExpression,
                  ),
                  explanation: `Confirmed cross-file taint flow: untrusted input (${taint.root.expression} at ${taint.root.filePath}:${taint.root.line}) passes via ${resolved.targetName}(...) into sink ${sinkInfo.sinkExpression} at ${resolved.targetFile}:${sinkInfo.line}.`,
                  sourceSinkTrace: {
                    status: 'confirmed_flow',
                    category: sinkInfo.category,
                    ruleId: rule.ruleId,
                    source: taint.root,
                    sink: sinkStep,
                    path: [...taint.path, transferStep, sinkStep],
                    crossFile,
                  },
                  remediationGuidance: rule.remediationGuidance,
                  repairEligible: rule.autoFixSupported,
                  detectionMethod: 'ast_taint_flow',
                });
              }
            }
          } else {
            // If tainted argument passes to an unresolvable custom helper (neither built-in sanitizer nor resolved internal callee), report honest unresolved flow!
            const sanitizedCall = detectSanitizerCategories(node, code).length > 0;
            const isKnownSafeStd =
              cp.startsWith('console.') ||
              cp.startsWith('res.') ||
              cp.startsWith('JSON.') ||
              cp.startsWith('Object.') ||
              cp.startsWith('Array.') ||
              cp.startsWith('Math.') ||
              cp.startsWith('String.') ||
              cp.startsWith('crypto.') ||
              cp.startsWith('path.') ||
              cp.startsWith('fs.') ||
              cp === 'exec' ||
              cp === 'execSync' ||
              cp === 'spawn' ||
              cp === 'execFile' ||
              cp === 'eval' ||
              cp === 'String' ||
              cp === 'Boolean';
            if (!sanitizedCall && !isKnownSafeStd && !SQL_SINK_METHODS.has(method) && !FS_SINK_METHODS.has(method)) {
              for (const arg of args) {
                const taint = inspectExprTaint(arg);
                if (taint) {
                  unresolvedFlows.push({
                    status: 'unresolved_flow',
                    category: 'sql_injection',
                    ruleId: 'UNRESOLVED_CALL',
                    source: taint.root,
                    sink: {
                      filePath,
                      line,
                      column: getCol(node),
                      symbol: cp,
                      expression: srcSlice(code, node).slice(0, 140),
                      kind: 'call_transfer',
                    },
                    path: [
                      ...taint.path,
                      {
                        filePath,
                        line,
                        column: getCol(node),
                        symbol: cp,
                        expression: srcSlice(code, node).slice(0, 140),
                        kind: 'call_transfer',
                      },
                    ],
                    crossFile: false,
                    limitationNote: `Tainted data passed to unresolved or external function "${cp}"; target body unavailable in workspace AST.`,
                  });
                  break;
                }
              }
            }
          }
        }

        // Direct SQL Sinks
        if (node.type === 'CallExpression' && SQL_SINK_METHODS.has(method) && args.length >= 1) {
          const arg0Text = srcSlice(code, args[0]);
          const lit0 = extractStringLiteral(args[0]);
          const isParameterized =
            lit0 !== null && args.length >= 2 && SQL_PARAMETER_PLACEHOLDER_RE.test(lit0);

          if (!isParameterized) {
            const taint = inspectExprTaint(args[0], 'sql_injection');
            const looksLikeSql =
              SQL_KEYWORD_RE.test(arg0Text) ||
              (taint && SQL_KEYWORD_RE.test(taint.path.map((p) => p.expression).join(' ')));
            const isDynamic =
              exprUsesDynamicInterpolation(args[0], code) ||
              Boolean(taint && taint.path.some((s) => s.kind === 'assignment'));

            if (taint && looksLikeSql && isDynamic) {
              const rule = getSecurityRule('SEC-SQLI-001');
              const sinkStep: TaintStep = {
                filePath,
                line,
                column: getCol(node),
                expression: srcSlice(code, node).slice(0, 160),
                kind: 'sink',
              };
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, cp),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: rule.title,
                category: rule.category,
                severity: rule.severity,
                confidence: rule.baseConfidence,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation: `Untrusted input (${taint.root.expression}) flows into non-parameterized SQL sink ${cp}(...) via dynamic string construction.`,
                sourceSinkTrace: {
                  status: 'confirmed_flow',
                  category: 'sql_injection',
                  ruleId: rule.ruleId,
                  source: taint.root,
                  sink: sinkStep,
                  path: [...taint.path, sinkStep],
                  crossFile: taint.path.some((p) => p.filePath !== filePath),
                },
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: 'ast_taint_flow',
              });
            } else if (
              looksLikeSql &&
              exprUsesDynamicInterpolation(args[0], code) &&
              !isExprSanitizedFor(args[0], 'sql_injection')
            ) {
              const rule = getSecurityRule('SEC-SQLI-002');
              const sinkStep: TaintStep = {
                filePath,
                line,
                column: getCol(node),
                expression: srcSlice(code, node).slice(0, 160),
                kind: 'sink',
              };
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, cp),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: rule.title,
                category: rule.category,
                severity: rule.severity,
                confidence: rule.baseConfidence,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation: `SQL string passed to ${cp}(...) is dynamically built without parameter binding.`,
                sourceSinkTrace: {
                  status: 'potential_flow',
                  category: 'sql_injection',
                  ruleId: rule.ruleId,
                  source: {
                    filePath,
                    line,
                    column: getCol(args[0]),
                    expression: arg0Text.slice(0, 140),
                    kind: 'assignment',
                  },
                  sink: sinkStep,
                  path: [sinkStep],
                  crossFile: false,
                },
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: 'ast_pattern',
              });
            }
          }
        }

        // Command Injection Sinks
        if (
          node.type === 'CallExpression' &&
          (cp === 'exec' ||
            cp === 'execSync' ||
            cp === 'child_process.exec' ||
            cp === 'child_process.execSync' ||
            ((cp === 'spawn' || cp === 'spawnSync' || cp === 'execFile' || cp.endsWith('.spawn')) &&
              args.length >= 3 &&
              hasObjectPropTruthy(args[2], 'shell')))
        ) {
          const lit0 = extractStringLiteral(args[0]);
          const taint = args[0] ? inspectExprTaint(args[0], 'command_injection') : null;
          if (lit0 === null || taint) {
            const rule = getSecurityRule('SEC-CMD-001');
            const sinkStep: TaintStep = {
              filePath,
              line,
              column: getCol(node),
              expression: srcSlice(code, node).slice(0, 160),
              kind: 'sink',
            };
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, cp),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'security',
              title: rule.title,
              category: rule.category,
              severity: rule.severity,
              confidence: taint ? 0.96 : 0.88,
              filePath,
              startLine: line,
              endLine: getEndLine(node),
              startColumn: getCol(node),
              evidence: getEvidence(line),
              explanation: taint
                ? `Untrusted input (${taint.root.expression}) flows into shell command execution ${cp}(...).`
                : `Dynamic shell command executed via ${cp}(...) instead of argument-array spawn/execFile without shell.`,
              sourceSinkTrace: taint
                ? {
                    status: 'confirmed_flow',
                    category: 'command_injection',
                    ruleId: rule.ruleId,
                    source: taint.root,
                    sink: sinkStep,
                    path: [...taint.path, sinkStep],
                    crossFile: taint.path.some((p) => p.filePath !== filePath),
                  }
                : undefined,
              remediationGuidance: rule.remediationGuidance,
              repairEligible: rule.autoFixSupported,
              detectionMethod: taint ? 'ast_taint_flow' : 'ast_pattern',
            });
          }
        }

        // Path Traversal Sinks
        if (node.type === 'CallExpression' && FS_SINK_METHODS.has(method) && args.length >= 1) {
          const arg0 = args[0];
          const lit0 = extractStringLiteral(arg0);
          if (lit0 === null) {
            const taint = inspectExprTaint(arg0, 'path_traversal');
            const argIds = collectIdentifiers(arg0);
            const guarded = isPathContainmentGuardedInFunction(scope.node, argIds, code);
            if (taint && !guarded) {
              const rule = getSecurityRule('SEC-PATH-001');
              const sinkStep: TaintStep = {
                filePath,
                line,
                column: getCol(node),
                expression: srcSlice(code, node).slice(0, 160),
                kind: 'sink',
              };
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, cp),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: rule.title,
                category: rule.category,
                severity: rule.severity,
                confidence: rule.baseConfidence,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation: `Untrusted path value (${taint.root.expression}) flows into filesystem call ${cp}(...) without path.basename or base-directory containment check.`,
                sourceSinkTrace: {
                  status: 'confirmed_flow',
                  category: 'path_traversal',
                  ruleId: rule.ruleId,
                  source: taint.root,
                  sink: sinkStep,
                  path: [...taint.path, sinkStep],
                  crossFile: taint.path.some((p) => p.filePath !== filePath),
                },
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: 'ast_taint_flow',
              });
            }
          }
        }

        // Unsafe Express raw HTML response: res.send(`<div>${tainted}</div>`)
        if (node.type === 'CallExpression' && (cp === 'res.send' || cp === 'reply.send') && args.length >= 1) {
          const exprTxt = srcSlice(code, args[0]);
          const looksLikeHtml = /<(?:html|body|div|span|p|h[1-6]|script|iframe|svg)\b/i.test(exprTxt);
          const sanCats = detectSanitizerCategories(args[0], code);
          if (looksLikeHtml && !sanCats.includes('xss') && exprUsesDynamicInterpolation(args[0], code)) {
            const taint = inspectExprTaint(args[0], 'xss');
            const rule = getSecurityRule('SEC-XSS-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, 'res.send'),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'security',
              title: `${rule.title} (raw HTML response)`,
              category: rule.category,
              severity: taint ? 'critical' : rule.severity,
              confidence: taint ? 0.94 : 0.85,
              filePath,
              startLine: line,
              endLine: getEndLine(node),
              startColumn: getCol(node),
              evidence: getEvidence(line),
              explanation: 'HTML response body interpolates dynamic/untrusted data directly in res.send().',
              remediationGuidance: rule.remediationGuidance,
              repairEligible: rule.autoFixSupported,
              detectionMethod: taint ? 'ast_taint_flow' : 'ast_pattern',
            });
          }
        }

        // Unsafe Deserialization
        if (
          node.type === 'CallExpression' &&
          (method === 'unserialize' || (cp === 'yaml.load' && !/SafeLoader/i.test(srcSlice(code, node))))
        ) {
          const rule = getSecurityRule('SEC-DESER-001');
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, cp),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'security',
            title: rule.title,
            category: rule.category,
            severity: rule.severity,
            confidence: rule.baseConfidence,
            filePath,
            startLine: line,
            endLine: getEndLine(node),
            startColumn: getCol(node),
            evidence: getEvidence(line),
            explanation: `Call to ${cp}(...) deserializes untrusted input without safe loader restrictions.`,
            remediationGuidance: rule.remediationGuidance,
            repairEligible: rule.autoFixSupported,
            detectionMethod: 'ast_pattern',
          });
        }

        // Weak Cryptography
        if (node.type === 'CallExpression') {
          if (method === 'createHash' && args[0]) {
            const alg = extractStringLiteral(args[0])?.toLowerCase();
            if (alg === 'md5' || alg === 'sha1') {
              const rule = getSecurityRule('SEC-CRYPTO-001');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, alg),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: `${rule.title} (${alg.toUpperCase()})`,
                category: rule.category,
                severity: rule.severity,
                confidence: rule.baseConfidence,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation: `${alg.toUpperCase()} is cryptographically broken for collision resistance and unsuitable for security hashing.`,
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: 'ast_pattern',
              });
            }
          } else if (method === 'createCipheriv' && args[0]) {
            const alg = extractStringLiteral(args[0])?.toLowerCase() || '';
            const staticIv = args[2] ? extractStringLiteral(args[2]) : null;
            if (alg.includes('ecb') || alg.includes('rc4') || alg.includes('des') || staticIv !== null) {
              const rule = getSecurityRule('SEC-CRYPTO-001');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, 'cipher'),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: `${rule.title} (${staticIv !== null ? 'Static IV' : alg})`,
                category: rule.category,
                severity: 'high',
                confidence: 0.91,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation:
                  staticIv !== null
                    ? 'Hardcoded static IV reused across encryptions leaks plaintext patterns.'
                    : `Weak cipher mode/algorithm "${alg}" used in createCipheriv().`,
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: 'ast_pattern',
              });
            }
          } else if (cp === 'Math.random') {
            const enclosingNames = [
              scope.name,
              ...ancestors
                .filter((a) => a.type === 'VariableDeclarator')
                .map((a) => ((a['id'] as AstNode | undefined)?.['name'] as string) || ''),
            ].join(' ');
            if (SECURITY_TOKEN_NAME_RE.test(enclosingNames)) {
              const rule = getSecurityRule('SEC-CRYPTO-001');
              pushFinding({
                findingId: makeFindingId(rule.ruleId, filePath, line, 'Math.random'),
                ruleId: rule.ruleId,
                ruleVersion: rule.version,
                agentId: 'security',
                title: `${rule.title} (Math.random in security context)`,
                category: rule.category,
                severity: 'high',
                confidence: 0.86,
                filePath,
                startLine: line,
                endLine: getEndLine(node),
                startColumn: getCol(node),
                evidence: getEvidence(line),
                explanation: `Math.random() is predictable PRNG output and unsafe inside security context "${enclosingNames.trim()}".`,
                remediationGuidance: rule.remediationGuidance,
                repairEligible: rule.autoFixSupported,
                detectionMethod: 'ast_pattern',
              });
            }
          }
        }

        // Dynamic code execution: eval() / new Function()
        if (
          (node.type === 'CallExpression' && cp === 'eval' && args.length >= 1 && extractStringLiteral(args[0]) === null) ||
          (node.type === 'NewExpression' && cp === 'Function') ||
          (node.type === 'CallExpression' &&
            (cp === 'setTimeout' || cp === 'setInterval') &&
            args[0] &&
            exprUsesDynamicInterpolation(args[0], code))
        ) {
          const rule = getSecurityRule('SEC-EXEC-001');
          pushFinding({
            findingId: makeFindingId(rule.ruleId, filePath, line, cp),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'security',
            title: rule.title,
            category: rule.category,
            severity: rule.severity,
            confidence: rule.baseConfidence,
            filePath,
            startLine: line,
            endLine: getEndLine(node),
            startColumn: getCol(node),
            evidence: getEvidence(line),
            explanation: `Dynamic code evaluation via ${node.type === 'NewExpression' ? 'new Function()' : `${cp}()`} risks arbitrary code execution.`,
            remediationGuidance: rule.remediationGuidance,
            repairEligible: rule.autoFixSupported,
            detectionMethod: 'ast_pattern',
          });
        }

        // Insecure upload middleware (multer without limits or fileFilter)
        if (node.type === 'CallExpression' && cp === 'multer') {
          const optArg = args[0];
          const hasLimits = optArg && hasObjectPropTruthy(optArg, 'limits');
          const hasFilter = optArg && hasObjectPropTruthy(optArg, 'fileFilter');
          if (!optArg || !hasLimits || !hasFilter) {
            const rule = getSecurityRule('SEC-UPLOAD-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, 'multer'),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'security',
              title: rule.title,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine: getEndLine(node),
              startColumn: getCol(node),
              evidence: getEvidence(line),
              explanation: `multer() configured without ${!hasLimits && !hasFilter ? 'size limits and fileFilter' : !hasLimits ? 'size limits' : 'fileFilter'}.`,
              remediationGuidance: rule.remediationGuidance,
              repairEligible: rule.autoFixSupported,
              detectionMethod: 'ast_pattern',
            });
          }
        }

        // Express missing authentication check on mutating route
        if (
          node.type === 'CallExpression' &&
          /^(app|router)\.(post|put|patch|delete)$/.test(cp) &&
          args.length === 2
        ) {
          const routePath = extractStringLiteral(args[0]);
          const handler = args[1];
          const handlerSrc = srcSlice(code, handler);
          if (
            routePath &&
            !PUBLIC_EXPRESS_ROUTE_RE.test(routePath) &&
            /\.(query|execute|save|create|update|delete|writeFile|unlink|rm)\b/.test(handlerSrc) &&
            !/req\.(user|session|auth)|requireAuth|verifyToken|authenticate|authorization/i.test(handlerSrc)
          ) {
            const rule = getSecurityRule('SEC-AUTH-001');
            pushFinding({
              findingId: makeFindingId(rule.ruleId, filePath, line, routePath),
              ruleId: rule.ruleId,
              ruleVersion: rule.version,
              agentId: 'security',
              title: `${rule.title} (${cp} "${routePath}")`,
              category: rule.category,
              severity: rule.severity,
              confidence: rule.baseConfidence,
              filePath,
              startLine: line,
              endLine: getEndLine(node),
              startColumn: getCol(node),
              evidence: getEvidence(line),
              explanation: `Route "${routePath}" executes a state-changing database or filesystem operation without authentication middleware or session verification in the handler.`,
              remediationGuidance: rule.remediationGuidance,
              repairEligible: rule.autoFixSupported,
              detectionMethod: 'ast_pattern',
            });
          }
        }
      }
    };

    walkNodes(scope.node, scopeVisitor);
  }
}

function scanPythonSecurityRules(entry: ScannedFileEntry): SecurityFinding[] {
  const code = entry.content || '';
  const lines = code.split(/\r?\n/);
  const findings: SecurityFinding[] = [];
  const taintedVars = new Map<string, { line: number; expr: string; safeForPath: boolean; safeForSql: boolean }>();

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Reset scope inside new function def cleanly
    if (/^def\s+[a-zA-Z0-9_]+\s*\(([^)]*)\)/.test(trimmed)) {
      taintedVars.clear();
      const paramStr = trimmed.match(/^def\s+[a-zA-Z0-9_]+\s*\(([^)]*)\)/)?.[1] || '';
      for (const p of paramStr.split(',')) {
        const cleanParam = p.split(':')[0].split('=')[0].trim();
        if (cleanParam && cleanParam !== 'self' && cleanParam !== 'cls') {
          taintedVars.set(cleanParam, {
            line: lineNum,
            expr: `param:${cleanParam}`,
            safeForPath: false,
            safeForSql: false,
          });
        }
      }
      continue;
    }

    const assign = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/);
    if (assign) {
      const lhs = assign[1];
      const rhs = assign[2];
      const isHttpSource = /\brequest\.(args|form|json|values|headers)\b/.test(rhs);
      const safeBasename = /\bos\.path\.basename\s*\(/.test(rhs);
      const safeInt = /\bint\s*\(/.test(rhs);

      if (isHttpSource) {
        taintedVars.set(lhs, { line: lineNum, expr: rhs.slice(0, 120), safeForPath: false, safeForSql: false });
      } else {
        for (const [tv, tState] of taintedVars.entries()) {
          if (new RegExp(`\\b${tv}\\b`).test(rhs)) {
            taintedVars.set(lhs, {
              line: tState.line,
              expr: rhs.slice(0, 120),
              safeForPath: tState.safeForPath || safeBasename,
              safeForSql: tState.safeForSql || safeInt,
            });
            break;
          }
        }
      }
    }

    // Python SQL Injection check (ignores safe cursor.execute("... ?", (param,)))
    if (/\.(execute|executemany)\s*\(/.test(trimmed)) {
      const isParameterized =
        /execute(?:many)?\s*\(\s*r?(['"])[^'"]*(?:\?|%s)\1\s*,/.test(trimmed);
      if (!isParameterized && (SQL_KEYWORD_RE.test(trimmed) || [...taintedVars.keys()].some((k) => new RegExp(`\\b${k}\\b`).test(trimmed)))) {
        const dynamicSql = /f(['"])|\+|%|\.format\(/.test(trimmed) ||
          lines.slice(Math.max(0, i - 5), i).some((prev) => /(f['"]|\+|\.format\()/.test(prev) && SQL_KEYWORD_RE.test(prev));
        if (dynamicSql) {
          const rule = getSecurityRule('SEC-SQLI-001');
          findings.push({
            findingId: makeFindingId(rule.ruleId, entry.path, lineNum, 'py-sql'),
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            agentId: 'security',
            title: rule.title,
            category: rule.category,
            severity: rule.severity,
            confidence: 0.94,
            filePath: entry.path,
            startLine: lineNum,
            endLine: lineNum,
            evidence: maskSecretForEvidence(rawLine),
            explanation: 'Python SQL execution uses non-parameterized interpolated or concatenated query strings.',
            remediationGuidance: rule.remediationGuidance,
            repairEligible: rule.autoFixSupported,
            detectionMethod: 'deterministic_pattern',
          });
        }
      }
    }

    // Python shell=True / os.system
    if (
      (/subprocess\.(?:run|Popen|call|check_output)\s*\(/.test(trimmed) && /shell\s*=\s*True/.test(trimmed)) ||
      /\bos\.system\s*\(/.test(trimmed)
    ) {
      const rule = getSecurityRule('SEC-CMD-001');
      findings.push({
        findingId: makeFindingId(rule.ruleId, entry.path, lineNum, 'py-cmd'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'security',
        title: rule.title,
        category: rule.category,
        severity: rule.severity,
        confidence: rule.baseConfidence,
        filePath: entry.path,
        startLine: lineNum,
        endLine: lineNum,
        evidence: maskSecretForEvidence(rawLine),
        explanation: 'Python subprocess/system executes commands through an OS shell.',
        remediationGuidance: rule.remediationGuidance,
        repairEligible: rule.autoFixSupported,
        detectionMethod: 'deterministic_pattern',
      });
    }

    // Python unsafe deserialization
    if (/\bpickle\.(?:loads|load)\s*\(/.test(trimmed) || (/\byaml\.load\s*\(/.test(trimmed) && !/SafeLoader/.test(trimmed))) {
      const rule = getSecurityRule('SEC-DESER-001');
      findings.push({
        findingId: makeFindingId(rule.ruleId, entry.path, lineNum, 'py-deser'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'security',
        title: rule.title,
        category: rule.category,
        severity: rule.severity,
        confidence: rule.baseConfidence,
        filePath: entry.path,
        startLine: lineNum,
        endLine: lineNum,
        evidence: maskSecretForEvidence(rawLine),
        explanation: 'Unsafe deserialization call in Python can execute arbitrary code on untrusted input.',
        remediationGuidance: rule.remediationGuidance,
        repairEligible: rule.autoFixSupported,
        detectionMethod: 'deterministic_pattern',
      });
    }

    // Python weak crypto / TLS verify=False / eval
    if (/\bhashlib\.(md5|sha1)\s*\(/.test(trimmed)) {
      const rule = getSecurityRule('SEC-CRYPTO-001');
      findings.push({
        findingId: makeFindingId(rule.ruleId, entry.path, lineNum, 'py-crypto'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'security',
        title: rule.title,
        category: rule.category,
        severity: rule.severity,
        confidence: rule.baseConfidence,
        filePath: entry.path,
        startLine: lineNum,
        endLine: lineNum,
        evidence: maskSecretForEvidence(rawLine),
        explanation: 'MD5/SHA-1 hash algorithm used instead of SHA-256 or password KDF.',
        remediationGuidance: rule.remediationGuidance,
        repairEligible: rule.autoFixSupported,
        detectionMethod: 'deterministic_pattern',
      });
    }

    if (/\brequests\.\w+\([^)]*verify\s*=\s*False/.test(trimmed)) {
      const rule = getSecurityRule('SEC-TLS-001');
      findings.push({
        findingId: makeFindingId(rule.ruleId, filePathSafe(entry.path), lineNum, 'py-tls'),
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        agentId: 'security',
        title: rule.title,
        category: rule.category,
        severity: rule.severity,
        confidence: rule.baseConfidence,
        filePath: entry.path,
        startLine: lineNum,
        endLine: lineNum,
        evidence: maskSecretForEvidence(rawLine),
        explanation: 'HTTP request disables TLS certificate verification via verify=False.',
        remediationGuidance: rule.remediationGuidance,
        repairEligible: rule.autoFixSupported,
        detectionMethod: 'deterministic_pattern',
      });
    }
  }

  return findings;
}

function filePathSafe(p: string): string {
  return p;
}

export function runTaintAndAstSecurityAnalysis(params: {
  intelligence: RepositoryIntelligenceResult;
  filesByPath: Map<string, ScannedFileEntry>;
  signal?: AbortSignal;
}): {
  findings: SecurityFinding[];
  unresolvedFlows: SourceSinkTrace[];
  filesAnalyzed: number;
  cancelled: boolean;
} {
  const ctx: AnalysisContext = {
    intelligence: params.intelligence,
    filesByPath: params.filesByPath,
    parsedAsts: new Map(),
    functionSummaries: new Map(),
  };

  for (const parsed of params.intelligence.parsedFiles) {
    if (params.signal?.aborted) {
      return { findings: [], unresolvedFlows: [], filesAnalyzed: 0, cancelled: true };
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

  buildFunctionSummaries(ctx);

  const findings: SecurityFinding[] = [];
  const unresolvedFlows: SourceSinkTrace[] = [];
  let filesAnalyzed = 0;

  for (const parsed of params.intelligence.parsedFiles) {
    if (params.signal?.aborted) {
      return { findings, unresolvedFlows, filesAnalyzed, cancelled: true };
    }
    const entry = params.filesByPath.get(parsed.filePath);
    if (!entry || entry.skipped || typeof entry.content !== 'string') continue;

    if (parsed.language === 'python') {
      filesAnalyzed += 1;
      findings.push(...scanPythonSecurityRules(entry));
      continue;
    }

    const program = ctx.parsedAsts.get(parsed.filePath);
    if (!program) continue;

    filesAnalyzed += 1;
    analyzeAstFileSecurity(parsed.filePath, program, entry, ctx, findings, unresolvedFlows);
  }

  return { findings, unresolvedFlows, filesAnalyzed, cancelled: false };
}
