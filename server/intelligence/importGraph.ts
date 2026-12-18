import path from 'node:path';
import type { ImportGraph, ImportGraphEdge, ParsedFileInfo, ScannedFileEntry } from './types.ts';

const RESOLVABLE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
];

function extractExternalPackageName(specifier: string): string {
  const clean = specifier.trim();
  if (clean.startsWith('node:')) return clean;
  if (clean.startsWith('@')) {
    const parts = clean.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : clean;
  }
  return clean.split('/')[0] || clean;
}

function resolveInternalModulePath(
  sourceFile: string,
  importedModule: string,
  scannedPaths: Set<string>,
): string | null {
  const raw = importedModule.trim();
  if (!raw) return null;

  const isRelative = raw.startsWith('./') || raw.startsWith('../') || raw === '.' || raw === '..';
  const isRootSlash = raw.startsWith('/');
  if (!isRelative && !isRootSlash) {
    return null;
  }

  const baseDir = path.posix.dirname(sourceFile);
  const joined = isRootSlash
    ? path.posix.normalize(raw).replace(/^\/+/, '')
    : path.posix.normalize(path.posix.join(baseDir === '.' ? '' : baseDir, raw));

  if (!joined || joined.startsWith('..')) {
    return null;
  }

  if (scannedPaths.has(joined)) {
    return joined;
  }

  // Handle TypeScript ESM imports referencing .js/.jsx/.mjs/.cjs mapped to source .ts/.tsx
  const mappedJsExt = joined.match(/^(.*)\.(m?js|c?js|jsx)$/i);
  if (mappedJsExt) {
    const stem = mappedJsExt[1];
    const tsCandidates =
      mappedJsExt[2].toLowerCase() === 'jsx'
        ? [`${stem}.tsx`, `${stem}.jsx`]
        : mappedJsExt[2].toLowerCase() === 'mjs'
          ? [`${stem}.mts`, `${stem}.mjs`]
          : mappedJsExt[2].toLowerCase() === 'cjs'
            ? [`${stem}.cts`, `${stem}.cjs`]
            : [`${stem}.ts`, `${stem}.tsx`];
    for (const candidate of tsCandidates) {
      if (scannedPaths.has(candidate)) {
        return candidate;
      }
    }
  }

  for (const ext of RESOLVABLE_EXTENSIONS) {
    const withExt = `${joined}${ext}`;
    if (scannedPaths.has(withExt)) {
      return withExt;
    }
  }

  for (const ext of RESOLVABLE_EXTENSIONS) {
    const indexCandidate = path.posix.join(joined, `index${ext}`);
    if (scannedPaths.has(indexCandidate)) {
      return indexCandidate;
    }
  }

  return null;
}

export function buildImportGraph(
  files: ScannedFileEntry[],
  parsedFiles: ParsedFileInfo[],
): ImportGraph {
  const scannedPaths = new Set(files.filter((f) => !f.skipped).map((f) => f.path));
  const edges: ImportGraphEdge[] = [];
  const adjacencySets = new Map<string, Set<string>>();
  const reverseSets = new Map<string, Set<string>>();

  const sortedParsed = [...parsedFiles].sort((a, b) => a.filePath.localeCompare(b.filePath));

  for (const parsed of sortedParsed) {
    for (const imp of parsed.imports) {
      const spec = imp.source.trim();
      const isInternalSyntax =
        spec.startsWith('./') ||
        spec.startsWith('../') ||
        spec.startsWith('/') ||
        spec === '.' ||
        spec === '..';

      if (isInternalSyntax) {
        const resolved = resolveInternalModulePath(parsed.filePath, spec, scannedPaths);
        edges.push({
          sourceFile: parsed.filePath,
          importedModule: spec,
          resolvedInternalFile: resolved,
          externalPackage: null,
          importedSpecifiers: [...imp.specifiers],
          relationship: imp.relationship,
          resolutionStatus: resolved ? 'resolved_internal' : 'unresolved',
          line: imp.range.start.line,
        });

        if (resolved) {
          if (!adjacencySets.has(parsed.filePath)) adjacencySets.set(parsed.filePath, new Set());
          adjacencySets.get(parsed.filePath)!.add(resolved);

          if (!reverseSets.has(resolved)) reverseSets.set(resolved, new Set());
          reverseSets.get(resolved)!.add(parsed.filePath);
        }
      } else {
        edges.push({
          sourceFile: parsed.filePath,
          importedModule: spec,
          resolvedInternalFile: null,
          externalPackage: extractExternalPackageName(spec),
          importedSpecifiers: [...imp.specifiers],
          relationship: imp.relationship,
          resolutionStatus: 'external_package',
          line: imp.range.start.line,
        });
      }
    }
  }

  const adjacency: Record<string, string[]> = {};
  for (const [k, set] of Array.from(adjacencySets.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    adjacency[k] = Array.from(set).sort();
  }

  const reverseAdjacency: Record<string, string[]> = {};
  for (const [k, set] of Array.from(reverseSets.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    reverseAdjacency[k] = Array.from(set).sort();
  }

  return { edges, adjacency, reverseAdjacency };
}
