import { parseSourceFileAst } from './astParser.ts';
import { buildImportGraph } from './importGraph.ts';
import {
  type RepositoryScanOutput,
  scanDirectoryRepository,
  scanMemoryFiles,
} from './repositoryScanner.ts';
import { buildSymbolIndex } from './symbolIndex.ts';
import type {
  AnalysisMetrics,
  DependencyMetadata,
  LanguageStatisticsEntry,
  MemoryCodeFileInput,
  ParsedFileInfo,
  ParsingErrorSummary,
  RepositoryIntelligenceResult,
  RepositoryScanOptions,
  ScannedFileEntry,
  UnsupportedFileInfo,
} from './types.ts';

export * from './types.ts';
export { detectLanguage, getLanguageSupportStatus, hasBinarySignature } from './languageDetector.ts';
export {
  DEFAULT_IGNORED_DIRS,
  isIgnoredPath,
  normalizePosixPath,
  scanDirectoryRepository,
  scanMemoryFiles,
} from './repositoryScanner.ts';
export { parseRawAstProgram, parseSourceFileAst, type AstNode } from './astParser.ts';
export { buildImportGraph } from './importGraph.ts';
export { buildSymbolIndex } from './symbolIndex.ts';

function buildIntelligenceResult(
  scan: RepositoryScanOutput,
  startedAt: number,
  includeContentInInventory = false,
): RepositoryIntelligenceResult {
  const parsedFiles: ParsedFileInfo[] = [];
  const parsedByPath = new Map<string, ParsedFileInfo>();
  const dependencies: DependencyMetadata[] = [];
  const parsingErrors: ParsingErrorSummary[] = [];

  for (const entry of scan.entries) {
    if (entry.skipped) continue;
    const parsed = parseSourceFileAst(entry);
    parsedFiles.push(parsed);
    parsedByPath.set(entry.path, parsed);

    if (parsed.dependencies.length > 0) {
      dependencies.push(...parsed.dependencies);
    }
    if (parsed.syntaxErrors.length > 0) {
      for (const err of parsed.syntaxErrors) {
        parsingErrors.push({
          filePath: err.filePath,
          language: parsed.language,
          message: err.message,
          line: err.line,
          column: err.column,
          fatal: err.fatal,
        });
      }
    }
  }

  // Propagate parse_failed status back onto scanned file inventory cleanly
  const files: ScannedFileEntry[] = scan.entries.map((entry) => {
    const parsed = parsedByPath.get(entry.path);
    const updatedStatus = parsed ? parsed.status : entry.languageStatus;
    const baseEntry: ScannedFileEntry = {
      ...entry,
      languageStatus: updatedStatus,
    };
    if (!includeContentInInventory) {
      delete baseEntry.content;
    }
    return baseEntry;
  });

  const importGraph = buildImportGraph(files, parsedFiles);
  const symbolIndex = buildSymbolIndex(parsedFiles, importGraph);

  const languageCounts: Record<string, number> = {};
  const languageStats: Record<string, LanguageStatisticsEntry> = {};
  const unsupportedFiles: UnsupportedFileInfo[] = [];

  let supportedFiles = 0;
  let partiallySupportedFiles = 0;
  let unsupportedCount = 0;
  let failedFiles = 0;
  let parsedSuccessCount = 0;

  for (const f of files) {
    languageCounts[f.language] = (languageCounts[f.language] || 0) + 1;
    if (!languageStats[f.language]) {
      languageStats[f.language] = {
        files: 0,
        bytes: 0,
        supported: 0,
        partiallySupported: 0,
        unsupported: 0,
        parseFailed: 0,
      };
    }
    const stat = languageStats[f.language];
    stat.files += 1;
    stat.bytes += f.sizeBytes;

    if (f.languageStatus === 'supported') {
      stat.supported += 1;
      if (!f.skipped) supportedFiles += 1;
    } else if (f.languageStatus === 'partially_supported') {
      stat.partiallySupported += 1;
      if (!f.skipped) {
        partiallySupportedFiles += 1;
        unsupportedFiles.push({
          path: f.path,
          language: f.language,
          status: 'partially_supported',
          reason: `Language "${f.language}" uses structural/manifest handling without full AST parsing.`,
          sizeBytes: f.sizeBytes,
        });
      }
    } else if (f.languageStatus === 'parse_failed') {
      stat.parseFailed += 1;
      failedFiles += 1;
    } else {
      stat.unsupported += 1;
      if (!f.skipped) {
        unsupportedCount += 1;
        unsupportedFiles.push({
          path: f.path,
          language: f.language,
          status: 'unsupported',
          reason: `Language "${f.language}" is unsupported by the AST parser.`,
          sizeBytes: f.sizeBytes,
        });
      }
    }
  }

  for (const p of parsedFiles) {
    if (p.parserUsed !== 'none' && p.status !== 'parse_failed') {
      parsedSuccessCount += 1;
    }
  }

  dependencies.sort((a, b) =>
    a.manifestPath !== b.manifestPath
      ? a.manifestPath.localeCompare(b.manifestPath)
      : a.line - b.line || a.packageName.localeCompare(b.packageName),
  );

  let totalCrossFileReferences = 0;
  for (const sym of symbolIndex.symbols) {
    for (const ref of sym.references) {
      if (ref.filePath !== sym.filePath) {
        totalCrossFileReferences += 1;
      }
    }
  }

  const metrics: AnalysisMetrics = {
    totalFilesDiscovered: files.length + scan.ignoredFiles,
    totalFilesScanned: files.filter((f) => !f.skipped).length,
    supportedFiles,
    partiallySupportedFiles,
    parsedFiles: parsedSuccessCount,
    failedFiles,
    unsupportedFiles: unsupportedCount,
    ignoredFiles: scan.ignoredFiles,
    binaryFilesSkipped: scan.binaryFilesSkipped,
    oversizedFilesSkipped: scan.oversizedFilesSkipped,
    unreadableFiles: scan.unreadableFiles,
    totalSymbols: symbolIndex.symbols.length,
    totalImports: importGraph.edges.length,
    totalInternalEdges: importGraph.edges.filter(
      (e) => e.resolutionStatus === 'resolved_internal',
    ).length,
    totalExternalDependencies: dependencies.length,
    totalCrossFileReferences,
    scanDurationMs: Math.max(0, Date.now() - startedAt),
  };

  return {
    schemaVersion: '1.0.0',
    repository: {
      rootLabel: scan.rootLabel,
      mode: scan.mode,
      truncated: scan.truncated,
      warnings: scan.warnings,
      languageCounts,
    },
    files,
    languageStats,
    parsedFiles,
    symbolIndex,
    importGraph,
    dependencies,
    parsingErrors,
    unsupportedFiles,
    metrics,
  };
}

export async function analyzeRepositoryDirectory(
  rootDir: string,
  options: RepositoryScanOptions = {},
): Promise<RepositoryIntelligenceResult> {
  const startedAt = Date.now();
  const scan = await scanDirectoryRepository(rootDir, options);
  return buildIntelligenceResult(scan, startedAt, Boolean(options.includeContentInInventory));
}

export function analyzeWorkspaceFiles(
  files: MemoryCodeFileInput[],
  options: RepositoryScanOptions = {},
): RepositoryIntelligenceResult {
  const startedAt = Date.now();
  const scan = scanMemoryFiles(files, options);
  return buildIntelligenceResult(scan, startedAt, Boolean(options.includeContentInInventory));
}
