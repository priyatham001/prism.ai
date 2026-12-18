import { parse as babelParse, type ParserPlugin } from '@babel/parser';
import path from 'node:path';
import type {
  AstCallInfo,
  AstClassInfo,
  AstExportInfo,
  AstFunctionInfo,
  AstImportInfo,
  AstMethodInfo,
  AstVariableInfo,
  DependencyMetadata,
  ParameterInfo,
  ParsedFileInfo,
  ScannedFileEntry,
  SourceRange,
  SyntaxErrorRecord,
} from './types.ts';

export type AstNode = Record<string, unknown> & {
  type?: string;
  start?: number | null;
  end?: number | null;
  loc?: {
    start?: { line?: number; column?: number };
    end?: { line?: number; column?: number };
  } | null;
};

function getBabelPluginProfilesForLanguage(language: string): ParserPlugin[][] {
  const baseLegacy: ParserPlugin[] = [
    'decorators-legacy',
    'importAttributes',
    'explicitResourceManagement',
  ];
  const baseStage3: ParserPlugin[] = [
    'decorators',
    'decoratorAutoAccessors',
    'deprecatedImportAssert',
    'explicitResourceManagement',
  ];

  if (language === 'typescript') {
    return [
      ['typescript', ...baseLegacy],
      ['typescript', ...baseStage3],
      [['typescript', { dts: true }], ...baseLegacy],
    ];
  }
  if (language === 'tsx') {
    return [
      ['typescript', 'jsx', ...baseLegacy],
      ['typescript', 'jsx', ...baseStage3],
    ];
  }
  return [
    ['jsx', ...baseLegacy],
    ['jsx', ...baseStage3],
    ['flow', 'jsx', ...baseLegacy],
    ['typescript', 'jsx', ...baseLegacy],
  ];
}

export function parseRawAstProgram(
  language: string,
  content: string,
  filePath = '<memory>',
): { program: AstNode | null; syntaxErrors: SyntaxErrorRecord[] } {
  const syntaxErrors: SyntaxErrorRecord[] = [];
  if (
    language !== 'typescript' &&
    language !== 'tsx' &&
    language !== 'javascript' &&
    language !== 'jsx'
  ) {
    return { program: null, syntaxErrors };
  }

  const profiles = getBabelPluginProfilesForLanguage(language);
  let lastFatalErr: { message?: string; loc?: { line?: number; column?: number } } | null = null;
  let bestPartial: { program: AstNode; syntaxErrors: SyntaxErrorRecord[] } | null = null;

  for (const plugins of profiles) {
    try {
      const astResult = babelParse(content, {
        sourceType: 'unambiguous',
        plugins,
        errorRecovery: true,
        allowReturnOutsideFunction: true,
      }) as unknown as { program?: AstNode; errors?: Array<Record<string, unknown>> };

      const profileErrors: SyntaxErrorRecord[] = [];
      if (Array.isArray(astResult?.errors) && astResult.errors.length > 0) {
        for (const rawErr of astResult.errors) {
          const loc = rawErr['loc'] as { line?: number; column?: number } | undefined;
          profileErrors.push({
            filePath,
            message:
              typeof rawErr['message'] === 'string' ? rawErr['message'] : 'Syntax error recovered',
            line: Number(loc?.line) || 1,
            column: (Number(loc?.column) || 0) + 1,
            fatal: false,
          });
        }
      }

      if (astResult?.program) {
        if (profileErrors.length === 0) {
          return { program: astResult.program, syntaxErrors: [] };
        }
        if (!bestPartial || profileErrors.length < bestPartial.syntaxErrors.length) {
          bestPartial = { program: astResult.program, syntaxErrors: profileErrors };
        }
      }
    } catch (err) {
      if (!lastFatalErr) {
        lastFatalErr = err as { message?: string; loc?: { line?: number; column?: number } };
      }
    }
  }

  if (bestPartial) {
    return bestPartial;
  }

  syntaxErrors.push({
    filePath,
    message: lastFatalErr?.message || 'Fatal syntax parse error',
    line: Number(lastFatalErr?.loc?.line) || 1,
    column: (Number(lastFatalErr?.loc?.column) || 0) + 1,
    fatal: true,
  });
  return { program: null, syntaxErrors };
}

const CHILD_SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments']);

function toRange(node: AstNode): SourceRange {
  const sLine = Number(node.loc?.start?.line) || 1;
  const sCol = (Number(node.loc?.start?.column) || 0) + 1;
  const eLine = Number(node.loc?.end?.line) || sLine;
  const eCol = (Number(node.loc?.end?.column) || 0) + 1;
  return {
    start: {
      line: sLine,
      column: sCol,
      ...(typeof node.start === 'number' ? { offset: node.start } : {}),
    },
    end: {
      line: eLine,
      column: eCol,
      ...(typeof node.end === 'number' ? { offset: node.end } : {}),
    },
  };
}

function sliceNodeSource(code: string, node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  const n = node as AstNode;
  if (typeof n.start === 'number' && typeof n.end === 'number' && n.end >= n.start) {
    return code.slice(n.start, n.end).trim();
  }
  return null;
}

function extractCalleeName(node: unknown, code: string): { callee: string; rootIdentifier: string } {
  if (!node || typeof node !== 'object') {
    return { callee: 'unknown', rootIdentifier: 'unknown' };
  }
  const n = node as AstNode;
  if (n.type === 'Identifier' && typeof n['name'] === 'string') {
    return { callee: n['name'], rootIdentifier: n['name'] };
  }
  if (n.type === 'Super') {
    return { callee: 'super', rootIdentifier: 'super' };
  }
  if (n.type === 'ThisExpression') {
    return { callee: 'this', rootIdentifier: 'this' };
  }
  if (n.type === 'Import') {
    return { callee: 'import', rootIdentifier: 'import' };
  }
  if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
    const obj = extractCalleeName(n['object'], code);
    const prop = n['property'] as AstNode | undefined;
    const propName =
      prop?.type === 'Identifier' && typeof prop['name'] === 'string'
        ? prop['name']
        : prop?.type === 'PrivateName' && typeof (prop['id'] as AstNode | undefined)?.['name'] === 'string'
          ? `#${String((prop['id'] as AstNode)['name'])}`
          : prop
            ? sliceNodeSource(code, prop) || 'expr'
            : 'unknown';
    return {
      callee: `${obj.callee}.${propName}`.slice(0, 120),
      rootIdentifier: obj.rootIdentifier,
    };
  }
  const raw = sliceNodeSource(code, n);
  return {
    callee: (raw || n.type || 'call').slice(0, 120),
    rootIdentifier: (raw || n.type || 'call').split(/[.(\s]/)[0] || 'call',
  };
}

function extractTypeText(typeAnnotationNode: unknown, code: string): string | null {
  if (!typeAnnotationNode || typeof typeAnnotationNode !== 'object') return null;
  const n = typeAnnotationNode as AstNode;
  const inner = n.type === 'TSTypeAnnotation' ? n['typeAnnotation'] : n;
  const raw = sliceNodeSource(code, inner);
  return raw ? raw.replace(/\s+/g, ' ').slice(0, 160) : null;
}

function extractPatternName(param: AstNode, code: string): string {
  if (param.type === 'Identifier' && typeof param['name'] === 'string') {
    return param['name'];
  }
  if (param.type === 'RestElement' && param['argument'] && typeof param['argument'] === 'object') {
    return `...${extractPatternName(param['argument'] as AstNode, code)}`;
  }
  if (param.type === 'AssignmentPattern' && param['left'] && typeof param['left'] === 'object') {
    return extractPatternName(param['left'] as AstNode, code);
  }
  if (param.type === 'TSParameterProperty' && param['parameter'] && typeof param['parameter'] === 'object') {
    return extractPatternName(param['parameter'] as AstNode, code);
  }
  return (sliceNodeSource(code, param) || 'param').replace(/\s+/g, ' ').slice(0, 80);
}

function extractParameters(rawParams: unknown, code: string): ParameterInfo[] {
  if (!Array.isArray(rawParams)) return [];
  const out: ParameterInfo[] = [];

  for (const item of rawParams) {
    if (!item || typeof item !== 'object') continue;
    let node = item as AstNode;
    if (node.type === 'TSParameterProperty' && node['parameter'] && typeof node['parameter'] === 'object') {
      node = node['parameter'] as AstNode;
    }

    let rest = false;
    let defaultValue: string | null = null;
    let targetNode: AstNode = node;

    if (node.type === 'RestElement' && node['argument'] && typeof node['argument'] === 'object') {
      rest = true;
      targetNode = node['argument'] as AstNode;
    } else if (
      node.type === 'AssignmentPattern' &&
      node['left'] &&
      typeof node['left'] === 'object'
    ) {
      targetNode = node['left'] as AstNode;
      defaultValue = sliceNodeSource(code, node['right'])?.slice(0, 80) ?? null;
    }

    const name = extractPatternName(targetNode, code);
    const typeAnnotation =
      extractTypeText(node['typeAnnotation'], code) ??
      extractTypeText(targetNode['typeAnnotation'], code);
    const optional = Boolean(node['optional'] || targetNode['optional'] || defaultValue !== null);

    out.push({
      name,
      typeAnnotation,
      optional,
      rest,
      defaultValue,
    });
  }

  return out;
}

// Plugin profiles computed in getBabelPluginProfilesForLanguage above

function parseJsonManifest(
  filePath: string,
  content: string,
): ParsedFileInfo {
  const baseName = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  const syntaxErrors: SyntaxErrorRecord[] = [];
  const dependencies: DependencyMetadata[] = [];
  const variables: AstVariableInfo[] = [];

  try {
    const parsed = JSON.parse(content) as unknown;
    const lines = content.split(/\r?\n/);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        const lineIdx = lines.findIndex((ln) => ln.includes(`"${key}"`));
        const lineNum = lineIdx >= 0 ? lineIdx + 1 : 1;
        variables.push({
          name: key,
          declarationKind: 'const',
          typeAnnotation: Array.isArray(obj[key]) ? 'array' : typeof obj[key],
          initializerKind: Array.isArray(obj[key]) ? 'ArrayExpression' : typeof obj[key],
          range: { start: { line: lineNum, column: 1 }, end: { line: lineNum, column: 1 } },
          exported: true,
          parentSymbol: null,
        });
      }

      if (baseName === 'package.json') {
        const sections: Array<
          'dependencies' | 'devDependencies' | 'peerDependencies' | 'optionalDependencies'
        > = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
        for (const section of sections) {
          const block = obj[section];
          if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
          for (const [pkgName, ver] of Object.entries(block as Record<string, unknown>)) {
            if (typeof ver !== 'string') continue;
            const lineIdx = lines.findIndex(
              (ln) => ln.includes(`"${pkgName}"`) && ln.includes(ver),
            );
            dependencies.push({
              manifestPath: filePath,
              ecosystem: 'npm',
              packageName: pkgName,
              versionSpec: ver,
              section,
              line: lineIdx >= 0 ? lineIdx + 1 : 1,
            });
          }
        }
      }
    }

    return {
      filePath,
      language: 'json',
      status: 'supported',
      parserUsed: 'json-parser',
      functions: [],
      classes: [],
      methods: [],
      variables,
      imports: [],
      exports: [],
      calls: [],
      syntaxErrors,
      dependencies,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    const posMatch = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    syntaxErrors.push({
      filePath,
      message: msg,
      line: posMatch ? Number(posMatch[1]) : 1,
      column: posMatch ? Number(posMatch[2]) : 1,
      fatal: true,
    });
    return {
      filePath,
      language: 'json',
      status: 'parse_failed',
      parserUsed: 'json-parser',
      functions: [],
      classes: [],
      methods: [],
      variables: [],
      imports: [],
      exports: [],
      calls: [],
      syntaxErrors,
      dependencies: [],
    };
  }
}

function parseRequirementsTxt(filePath: string, content: string): ParsedFileInfo {
  const dependencies: DependencyMetadata[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const clean = lines[i].split('#')[0].trim();
    if (!clean || clean.startsWith('-')) continue;
    const match = clean.match(/^([a-zA-Z0-9_.-]+)\s*(?:(==|>=|<=|~=|!=|>|<)\s*([^\s;]+))?/);
    if (!match) continue;
    dependencies.push({
      manifestPath: filePath,
      ecosystem: 'pypi',
      packageName: match[1],
      versionSpec: match[2] && match[3] ? `${match[2]}${match[3]}` : '*',
      section: 'requirements',
      line: i + 1,
    });
  }

  return {
    filePath,
    language: 'python',
    status: 'partially_supported',
    parserUsed: 'manifest-parser',
    functions: [],
    classes: [],
    methods: [],
    variables: [],
    imports: [],
    exports: [],
    calls: [],
    syntaxErrors: [],
    dependencies,
  };
}

export function parseSourceFileAst(entry: ScannedFileEntry): ParsedFileInfo {
  const content = entry.content ?? '';

  if (entry.skipped) {
    return {
      filePath: entry.path,
      language: entry.language,
      status: entry.languageStatus,
      parserUsed: 'none',
      functions: [],
      classes: [],
      methods: [],
      variables: [],
      imports: [],
      exports: [],
      calls: [],
      syntaxErrors: [],
      dependencies: [],
    };
  }

  if (entry.language === 'json') {
    return parseJsonManifest(entry.path, content);
  }

  if (path.posix.basename(entry.path).toLowerCase().startsWith('requirements') && entry.path.endsWith('.txt')) {
    return parseRequirementsTxt(entry.path, content);
  }

  if (
    entry.language !== 'typescript' &&
    entry.language !== 'tsx' &&
    entry.language !== 'javascript' &&
    entry.language !== 'jsx'
  ) {
    return {
      filePath: entry.path,
      language: entry.language,
      status: entry.languageStatus,
      parserUsed: 'none',
      functions: [],
      classes: [],
      methods: [],
      variables: [],
      imports: [],
      exports: [],
      calls: [],
      syntaxErrors: [],
      dependencies: [],
    };
  }

  const functions: AstFunctionInfo[] = [];
  const classes: AstClassInfo[] = [];
  const methods: AstMethodInfo[] = [];
  const variables: AstVariableInfo[] = [];
  const imports: AstImportInfo[] = [];
  const exportsList: AstExportInfo[] = [];
  const calls: AstCallInfo[] = [];

  const { program, syntaxErrors } = parseRawAstProgram(entry.language, content, entry.path);
  if (!program) {
    return {
      filePath: entry.path,
      language: entry.language,
      status: 'parse_failed',
      parserUsed: 'babel-ts-js-ast',
      functions,
      classes,
      methods,
      variables,
      imports,
      exports: exportsList,
      calls,
      syntaxErrors,
      dependencies: [],
    };
  }

  const visited = new Set<object>();
  const scopeStack: string[] = [];
  const classStack: string[] = [];
  const exportNodes = new WeakMap<object, 'named' | 'default'>();
  const functionExprNames = new WeakMap<object, string>();

  const currentParent = () =>
    scopeStack.length > 0 ? scopeStack[scopeStack.length - 1] : null;

  const collectDeclaredNames = (idNode: unknown): string[] => {
    if (!idNode || typeof idNode !== 'object') return [];
    const n = idNode as AstNode;
    if (n.type === 'Identifier' && typeof n['name'] === 'string') {
      return [n['name']];
    }
    if (n.type === 'ObjectPattern' && Array.isArray(n['properties'])) {
      const out: string[] = [];
      for (const prop of n['properties']) {
        if (!prop || typeof prop !== 'object') continue;
        const p = prop as AstNode;
        if (p.type === 'RestElement') out.push(...collectDeclaredNames(p['argument']));
        else out.push(...collectDeclaredNames(p['value'] ?? p['key']));
      }
      return out;
    }
    if (n.type === 'ArrayPattern' && Array.isArray(n['elements'])) {
      const out: string[] = [];
      for (const el of n['elements']) {
        if (el) out.push(...collectDeclaredNames(el));
      }
      return out;
    }
    return [];
  };

  function visit(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    const n = node as AstNode;
    const type = n.type || '';
    let pushedScope = false;
    let pushedClass = false;

    if (type === 'ExportNamedDeclaration') {
      const decl = n['declaration'] as AstNode | undefined;
      if (decl && typeof decl === 'object') {
        exportNodes.set(decl, 'named');
      }
      const sourceNode = n['source'] as AstNode | undefined;
      const sourceVal =
        sourceNode?.type === 'StringLiteral' && typeof sourceNode['value'] === 'string'
          ? sourceNode['value']
          : null;
      const specifiers = Array.isArray(n['specifiers']) ? (n['specifiers'] as AstNode[]) : [];

      if (sourceVal) {
        const specNames = specifiers
          .map((s) => {
            const exp = s['exported'] as AstNode | undefined;
            return exp?.type === 'Identifier'
              ? String(exp['name'])
              : exp?.type === 'StringLiteral'
                ? String(exp['value'])
                : '*';
          })
          .filter(Boolean);
        imports.push({
          source: sourceVal,
          relationship: 'reexport',
          specifiers: specNames,
          isTypeOnly: n['exportKind'] === 'type',
          range: toRange(n),
        });
        for (const s of specifiers) {
          const exp = s['exported'] as AstNode | undefined;
          const loc = s['local'] as AstNode | undefined;
          const expName =
            exp?.type === 'Identifier'
              ? String(exp['name'])
              : sliceNodeSource(content, exp) || 'reexport';
          exportsList.push({
            name: expName,
            localName: loc?.type === 'Identifier' ? String(loc['name']) : null,
            kind: 'reexport',
            source: sourceVal,
            range: toRange(s),
          });
        }
      } else {
        for (const s of specifiers) {
          const exp = s['exported'] as AstNode | undefined;
          const loc = s['local'] as AstNode | undefined;
          exportsList.push({
            name:
              exp?.type === 'Identifier'
                ? String(exp['name'])
                : sliceNodeSource(content, exp) || 'export',
            localName: loc?.type === 'Identifier' ? String(loc['name']) : null,
            kind: 'named',
            source: null,
            range: toRange(s),
          });
        }
        if (decl) {
          if (
            (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') &&
            typeof (decl['id'] as AstNode | undefined)?.['name'] === 'string'
          ) {
            const nm = String((decl['id'] as AstNode)['name']);
            exportsList.push({
              name: nm,
              localName: nm,
              kind: 'named',
              source: null,
              range: toRange(decl),
            });
          } else if (decl.type === 'VariableDeclaration' && Array.isArray(decl['declarations'])) {
            for (const vd of decl['declarations'] as AstNode[]) {
              for (const nm of collectDeclaredNames(vd['id'])) {
                exportsList.push({
                  name: nm,
                  localName: nm,
                  kind: 'named',
                  source: null,
                  range: toRange(vd),
                });
              }
            }
          }
        }
      }
    } else if (type === 'ExportDefaultDeclaration') {
      const decl = n['declaration'] as AstNode | undefined;
      if (decl && typeof decl === 'object') {
        exportNodes.set(decl, 'default');
      }
      const localName =
        decl?.type === 'Identifier'
          ? String(decl['name'])
          : typeof (decl?.['id'] as AstNode | undefined)?.['name'] === 'string'
            ? String((decl?.['id'] as AstNode)['name'])
            : null;
      exportsList.push({
        name: 'default',
        localName,
        kind: 'default',
        source: null,
        range: toRange(n),
      });
    } else if (type === 'ExportAllDeclaration') {
      const src = n['source'] as AstNode | undefined;
      const srcVal = src?.type === 'StringLiteral' ? String(src['value']) : null;
      if (srcVal) {
        imports.push({
          source: srcVal,
          relationship: 'reexport',
          specifiers: ['*'],
          isTypeOnly: n['exportKind'] === 'type',
          range: toRange(n),
        });
        exportsList.push({
          name: '*',
          localName: null,
          kind: 'all',
          source: srcVal,
          range: toRange(n),
        });
      }
    } else if (type === 'ImportDeclaration') {
      const src = n['source'] as AstNode | undefined;
      const srcVal = src?.type === 'StringLiteral' ? String(src['value']) : '';
      if (srcVal) {
        const specs = Array.isArray(n['specifiers']) ? (n['specifiers'] as AstNode[]) : [];
        const specNames = specs.map((sp) => {
          if (sp.type === 'ImportDefaultSpecifier') return 'default';
          if (sp.type === 'ImportNamespaceSpecifier') {
            return `* as ${String((sp['local'] as AstNode | undefined)?.['name'] || 'ns')}`;
          }
          const imported = sp['imported'] as AstNode | undefined;
          return imported?.type === 'Identifier'
            ? String(imported['name'])
            : String((sp['local'] as AstNode | undefined)?.['name'] || 'specifier');
        });
        imports.push({
          source: srcVal,
          relationship: 'es_import',
          specifiers: specNames,
          isTypeOnly: n['importKind'] === 'type',
          range: toRange(n),
        });
      }
    } else if (type === 'FunctionDeclaration') {
      const exportKind = exportNodes.get(n) || 'none';
      const id = n['id'] as AstNode | undefined;
      const name =
        id?.type === 'Identifier' && typeof id['name'] === 'string'
          ? id['name']
          : exportKind === 'default'
            ? 'default'
            : 'anonymous';
      functions.push({
        name,
        range: toRange(n),
        parameters: extractParameters(n['params'], content),
        returnType: extractTypeText(n['returnType'], content),
        isAsync: Boolean(n['async']),
        isGenerator: Boolean(n['generator']),
        isArrow: false,
        exported: exportKind !== 'none',
        exportKind,
        parentSymbol: currentParent(),
      });
      scopeStack.push(name);
      pushedScope = true;
    } else if (type === 'ClassDeclaration' || type === 'ClassExpression') {
      const exportKind = exportNodes.get(n) || 'none';
      const id = n['id'] as AstNode | undefined;
      const name =
        id?.type === 'Identifier' && typeof id['name'] === 'string'
          ? id['name']
          : exportKind === 'default'
            ? 'default'
            : 'AnonymousClass';
      const superName = n['superClass']
        ? extractCalleeName(n['superClass'], content).callee
        : null;
      const bodyObj = n['body'] as AstNode | undefined;
      const bodyItems = Array.isArray(bodyObj?.['body']) ? (bodyObj['body'] as AstNode[]) : [];
      const methodNames: string[] = [];
      for (const m of bodyItems) {
        if (m.type === 'ClassMethod' || m.type === 'ClassPrivateMethod' || m.type === 'ClassProperty') {
          const key = m['key'] as AstNode | undefined;
          const mName =
            key?.type === 'Identifier' && typeof key['name'] === 'string'
              ? key['name']
              : sliceNodeSource(content, key);
          if (mName) methodNames.push(mName);
        }
      }
      classes.push({
        name,
        range: toRange(n),
        superClass: superName,
        exported: exportKind !== 'none',
        exportKind,
        methods: methodNames,
      });
      classStack.push(name);
      scopeStack.push(name);
      pushedClass = true;
      pushedScope = true;
    } else if (type === 'ClassMethod' || type === 'ClassPrivateMethod') {
      const clsName = classStack[classStack.length - 1] || 'AnonymousClass';
      const key = n['key'] as AstNode | undefined;
      const name =
        key?.type === 'Identifier' && typeof key['name'] === 'string'
          ? key['name']
          : key?.type === 'PrivateName' && typeof (key['id'] as AstNode | undefined)?.['name'] === 'string'
            ? `#${String((key['id'] as AstNode)['name'])}`
            : sliceNodeSource(content, key) || 'method';
      const kind =
        n['kind'] === 'constructor' || n['kind'] === 'get' || n['kind'] === 'set'
          ? (n['kind'] as 'constructor' | 'get' | 'set')
          : 'method';
      const acc = n['accessibility'];
      const accessibility =
        acc === 'public' || acc === 'private' || acc === 'protected' ? acc : null;

      methods.push({
        name,
        className: clsName,
        kind,
        range: toRange(n),
        parameters: extractParameters(n['params'], content),
        returnType: extractTypeText(n['returnType'], content),
        isStatic: Boolean(n['static']),
        isAsync: Boolean(n['async']),
        accessibility,
      });
      scopeStack.push(`${clsName}.${name}`);
      pushedScope = true;
    } else if (type === 'VariableDeclaration') {
      const exportKind = exportNodes.get(n) || 'none';
      const declKind =
        n['kind'] === 'const' || n['kind'] === 'let' || n['kind'] === 'var'
          ? (n['kind'] as 'const' | 'let' | 'var')
          : 'const';
      const decls = Array.isArray(n['declarations']) ? (n['declarations'] as AstNode[]) : [];
      for (const d of decls) {
        if (!d || typeof d !== 'object') continue;
        const init = d['init'] as AstNode | undefined;
        const initType = init?.type || null;
        const idNode = d['id'] as AstNode | undefined;
        const names = collectDeclaredNames(idNode);

        for (const varName of names) {
          variables.push({
            name: varName,
            declarationKind: declKind,
            typeAnnotation: extractTypeText(idNode?.['typeAnnotation'], content),
            initializerKind: initType,
            range: toRange(d),
            exported: exportKind !== 'none',
            parentSymbol: currentParent(),
          });
        }

        // Record enclosing scope name and extract arrow/function expression declarations
        if (
          names.length === 1 &&
          init &&
          (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')
        ) {
          functionExprNames.set(init, names[0]);
          functions.push({
            name: names[0],
            range: toRange(d),
            parameters: extractParameters(init['params'], content),
            returnType: extractTypeText(init['returnType'], content),
            isAsync: Boolean(init['async']),
            isGenerator: Boolean(init['generator']),
            isArrow: init.type === 'ArrowFunctionExpression',
            exported: exportKind !== 'none',
            exportKind,
            parentSymbol: currentParent(),
          });
        }
      }
    } else if (type === 'ArrowFunctionExpression' || type === 'FunctionExpression') {
      const assignedName = functionExprNames.get(n);
      if (assignedName) {
        scopeStack.push(assignedName);
        pushedScope = true;
      }
    } else if (type === 'CallExpression' || type === 'NewExpression') {
      const calleeNode = n['callee'] as AstNode | undefined;
      const args = Array.isArray(n['arguments']) ? (n['arguments'] as AstNode[]) : [];
      const { callee, rootIdentifier } = extractCalleeName(calleeNode, content);

      if (type === 'CallExpression' && callee === 'require' && args.length >= 1) {
        const arg0 = args[0];
        if (arg0?.type === 'StringLiteral' && typeof arg0['value'] === 'string') {
          imports.push({
            source: arg0['value'],
            relationship: 'commonjs_require',
            specifiers: ['default'],
            isTypeOnly: false,
            range: toRange(n),
          });
        }
      } else if (type === 'CallExpression' && calleeNode?.type === 'Import' && args.length >= 1) {
        const arg0 = args[0];
        if (arg0?.type === 'StringLiteral' && typeof arg0['value'] === 'string') {
          imports.push({
            source: arg0['value'],
            relationship: 'dynamic_import',
            specifiers: ['*'],
            isTypeOnly: false,
            range: toRange(n),
          });
        }
      }

      calls.push({
        callee,
        rootIdentifier,
        argumentCount: args.length,
        isConstructorCall: type === 'NewExpression',
        callerSymbol: currentParent(),
        range: toRange(n),
      });
    }

    for (const [k, val] of Object.entries(n)) {
      if (CHILD_SKIP_KEYS.has(k) || !val) continue;
      if (Array.isArray(val)) {
        for (const child of val) {
          if (child && typeof child === 'object') {
            visit(child);
          }
        }
      } else if (typeof val === 'object') {
        visit(val);
      }
    }

    if (pushedScope) scopeStack.pop();
    if (pushedClass) classStack.pop();
  }

  visit(program);

  return {
    filePath: entry.path,
    language: entry.language,
    status: syntaxErrors.length > 0 ? 'parse_failed' : 'supported',
    parserUsed: 'babel-ts-js-ast',
    functions,
    classes,
    methods,
    variables,
    imports,
    exports: exportsList,
    calls,
    syntaxErrors,
    dependencies: [],
  };
}
