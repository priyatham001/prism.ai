import crypto from 'node:crypto';
import type {
  ExportStatus,
  ImportGraph,
  ParsedFileInfo,
  SymbolIndex,
  SymbolKind,
  SymbolRecord,
  SymbolReference,
} from './types.ts';

function makeSymbolId(
  filePath: string,
  kind: SymbolKind,
  parentSymbol: string | null,
  name: string,
  line: number,
): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${filePath}::${kind}::${parentSymbol || ''}::${name}::${line}`)
    .digest('hex')
    .slice(0, 12);
  return `sym_${hash}`;
}

export function buildSymbolIndex(
  parsedFiles: ParsedFileInfo[],
  importGraph: ImportGraph,
): SymbolIndex {
  const symbols: SymbolRecord[] = [];
  const byId: Record<string, SymbolRecord> = {};
  const byName: Record<string, string[]> = {};
  const byFile: Record<string, string[]> = {};

  const parsedByPath = new Map(parsedFiles.map((p) => [p.filePath, p]));
  const sortedParsed = [...parsedFiles].sort((a, b) => a.filePath.localeCompare(b.filePath));

  const exportedLookupByFile = new Map<string, Map<string, SymbolRecord>>();

  const registerSymbol = (record: SymbolRecord) => {
    symbols.push(record);
    Object.defineProperty(byId, record.id, {
      value: record,
      enumerable: true,
      writable: true,
      configurable: true,
    });

    if (!Object.hasOwn(byName, record.name)) {
      Object.defineProperty(byName, record.name, {
        value: [] as string[],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    byName[record.name].push(record.id);

    if (!Object.hasOwn(byFile, record.filePath)) {
      Object.defineProperty(byFile, record.filePath, {
        value: [] as string[],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    byFile[record.filePath].push(record.id);

    if (record.exportStatus !== 'internal') {
      if (!exportedLookupByFile.has(record.filePath)) {
        exportedLookupByFile.set(record.filePath, new Map());
      }
      const expMap = exportedLookupByFile.get(record.filePath)!;
      if (record.exportStatus === 'default_export') {
        expMap.set('default', record);
      }
      expMap.set(record.name, record);
    }
  };

  for (const parsed of sortedParsed) {
    const namedExportSet = new Set<string>();
    const defaultExportSet = new Set<string>();
    for (const exp of parsed.exports) {
      if (exp.kind === 'default' && exp.localName) {
        defaultExportSet.add(exp.localName);
      } else if (exp.kind === 'named') {
        if (exp.localName) namedExportSet.add(exp.localName);
        if (exp.name && exp.name !== 'default') namedExportSet.add(exp.name);
      }
    }

    const resolveExportStatus = (
      explicitKind: 'named' | 'default' | 'none',
      name: string,
    ): ExportStatus => {
      if (explicitKind === 'default' || defaultExportSet.has(name)) return 'default_export';
      if (explicitKind === 'named' || namedExportSet.has(name)) return 'named_export';
      return 'internal';
    };

    const functionKeysCovered = new Set<string>();

    for (const fn of parsed.functions) {
      const exportStatus = resolveExportStatus(fn.exportKind, fn.name);
      const id = makeSymbolId(
        parsed.filePath,
        'function',
        fn.parentSymbol,
        fn.name,
        fn.range.start.line,
      );
      if (byId[id]) continue;
      functionKeysCovered.add(`${fn.name}:${fn.range.start.line}`);

      registerSymbol({
        id,
        name: fn.name,
        kind: 'function',
        filePath: parsed.filePath,
        range: fn.range,
        parentSymbol: fn.parentSymbol,
        exportStatus,
        parameters: fn.parameters,
        returnType: fn.returnType,
        references: [],
      });
    }

    for (const cls of parsed.classes) {
      const exportStatus = resolveExportStatus(cls.exportKind, cls.name);
      const id = makeSymbolId(parsed.filePath, 'class', null, cls.name, cls.range.start.line);
      if (byId[id]) continue;
      registerSymbol({
        id,
        name: cls.name,
        kind: 'class',
        filePath: parsed.filePath,
        range: cls.range,
        parentSymbol: null,
        exportStatus,
        references: [],
      });
    }

    for (const m of parsed.methods) {
      const id = makeSymbolId(
        parsed.filePath,
        'method',
        m.className,
        m.name,
        m.range.start.line,
      );
      if (byId[id]) continue;
      registerSymbol({
        id,
        name: m.name,
        kind: 'method',
        filePath: parsed.filePath,
        range: m.range,
        parentSymbol: m.className,
        exportStatus: 'internal',
        parameters: m.parameters,
        returnType: m.returnType,
        references: [],
      });
    }

    for (const v of parsed.variables) {
      // Avoid duplicating arrow functions already registered as function symbols
      if (functionKeysCovered.has(`${v.name}:${v.range.start.line}`)) {
        continue;
      }
      const exportStatus = resolveExportStatus(v.exported ? 'named' : 'none', v.name);
      const id = makeSymbolId(
        parsed.filePath,
        'variable',
        v.parentSymbol,
        v.name,
        v.range.start.line,
      );
      if (byId[id]) continue;
      registerSymbol({
        id,
        name: v.name,
        kind: 'variable',
        filePath: parsed.filePath,
        range: v.range,
        parentSymbol: v.parentSymbol,
        exportStatus,
        returnType: v.typeAnnotation,
        references: [],
      });
    }

    // Intra-file call references
    const fileSymbols = (byFile[parsed.filePath] || []).map((id) => byId[id]);
    const localLookup = new Map<string, SymbolRecord>();
    for (const s of fileSymbols) {
      if (!localLookup.has(s.name)) localLookup.set(s.name, s);
    }
    for (const call of parsed.calls) {
      const target = localLookup.get(call.rootIdentifier);
      if (target) {
        addUniqueRef(target.references, {
          filePath: parsed.filePath,
          line: call.range.start.line,
          column: call.range.start.column,
          kind: 'call',
          callerSymbol: call.callerSymbol,
        });
      }
    }
  }

  // Reliable cross-file references via resolved_internal import edges
  for (const edge of importGraph.edges) {
    if (edge.resolutionStatus !== 'resolved_internal' || !edge.resolvedInternalFile) {
      continue;
    }
    const targetExports = exportedLookupByFile.get(edge.resolvedInternalFile);
    if (!targetExports) continue;

    const importerParsed = parsedByPath.get(edge.sourceFile);

    for (const rawSpec of edge.importedSpecifiers) {
      if (rawSpec.startsWith('* as ')) {
        const nsName = rawSpec.slice(5).trim();
        for (const exportedSym of new Set(targetExports.values())) {
          addUniqueRef(exportedSym.references, {
            filePath: edge.sourceFile,
            line: edge.line,
            column: 1,
            kind: edge.relationship === 'reexport' ? 'reexport' : 'import',
            callerSymbol: null,
          });
          if (importerParsed && nsName) {
            for (const call of importerParsed.calls) {
              if (call.callee === `${nsName}.${exportedSym.name}`) {
                addUniqueRef(exportedSym.references, {
                  filePath: edge.sourceFile,
                  line: call.range.start.line,
                  column: call.range.start.column,
                  kind: 'call',
                  callerSymbol: call.callerSymbol,
                });
              }
            }
          }
        }
        continue;
      }

      if (rawSpec === '*') {
        for (const exportedSym of new Set(targetExports.values())) {
          addUniqueRef(exportedSym.references, {
            filePath: edge.sourceFile,
            line: edge.line,
            column: 1,
            kind: edge.relationship === 'reexport' ? 'reexport' : 'import',
            callerSymbol: null,
          });
        }
        continue;
      }

      const targetSym = targetExports.get(rawSpec);
      if (!targetSym) continue;

      addUniqueRef(targetSym.references, {
        filePath: edge.sourceFile,
        line: edge.line,
        column: 1,
        kind: edge.relationship === 'reexport' ? 'reexport' : 'import',
        callerSymbol: null,
      });

      if (importerParsed) {
        for (const call of importerParsed.calls) {
          if (
            call.rootIdentifier === targetSym.name ||
            (rawSpec === 'default' && call.rootIdentifier === targetSym.name)
          ) {
            addUniqueRef(targetSym.references, {
              filePath: edge.sourceFile,
              line: call.range.start.line,
              column: call.range.start.column,
              kind: 'call',
              callerSymbol: call.callerSymbol,
            });
          }
        }
      }
    }
  }

  // Deterministic ordering
  symbols.sort((a, b) =>
    a.filePath !== b.filePath
      ? a.filePath.localeCompare(b.filePath)
      : a.range.start.line - b.range.start.line || a.name.localeCompare(b.name),
  );
  for (const sym of symbols) {
    sym.references.sort((a, b) =>
      a.filePath !== b.filePath
        ? a.filePath.localeCompare(b.filePath)
        : a.line - b.line || a.column - b.column,
    );
  }

  return { symbols, byId, byName, byFile };
}

function addUniqueRef(list: SymbolReference[], ref: SymbolReference): void {
  const exists = list.some(
    (r) =>
      r.filePath === ref.filePath &&
      r.line === ref.line &&
      r.column === ref.column &&
      r.kind === ref.kind,
  );
  if (!exists) {
    list.push(ref);
  }
}
