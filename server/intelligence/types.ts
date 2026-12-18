export type LanguageSupportStatus =
  | 'supported'
  | 'partially_supported'
  | 'unsupported'
  | 'parse_failed';

export type DetectionReason =
  | 'extension'
  | 'filename'
  | 'content_indicator'
  | 'binary_signature'
  | 'oversized'
  | 'ignored_pattern'
  | 'unreadable'
  | 'invalid_path';

export interface SourcePosition {
  line: number;
  column: number;
  offset?: number;
}

export interface SourceRange {
  start: SourcePosition;
  end: SourcePosition;
}

export interface ScannedFileEntry {
  path: string;
  name: string;
  extension: string;
  directory: string;
  sizeBytes: number;
  lineCount: number;
  sha256: string;
  language: string;
  languageStatus: LanguageSupportStatus;
  detectionReason: DetectionReason;
  isBinary: boolean;
  skipped: boolean;
  skipReason?: string;
  readError?: string;
  content?: string;
  changed?: boolean;
  changedLines?: number[];
}

export interface ParameterInfo {
  name: string;
  typeAnnotation: string | null;
  optional: boolean;
  rest: boolean;
  defaultValue: string | null;
}

export interface AstFunctionInfo {
  name: string;
  range: SourceRange;
  parameters: ParameterInfo[];
  returnType: string | null;
  isAsync: boolean;
  isGenerator: boolean;
  isArrow: boolean;
  exported: boolean;
  exportKind: 'named' | 'default' | 'none';
  parentSymbol: string | null;
}

export interface AstClassInfo {
  name: string;
  range: SourceRange;
  superClass: string | null;
  exported: boolean;
  exportKind: 'named' | 'default' | 'none';
  methods: string[];
}

export interface AstMethodInfo {
  name: string;
  className: string;
  kind: 'constructor' | 'method' | 'get' | 'set';
  range: SourceRange;
  parameters: ParameterInfo[];
  returnType: string | null;
  isStatic: boolean;
  isAsync: boolean;
  accessibility: 'public' | 'private' | 'protected' | null;
}

export interface AstVariableInfo {
  name: string;
  declarationKind: 'const' | 'let' | 'var';
  typeAnnotation: string | null;
  initializerKind: string | null;
  range: SourceRange;
  exported: boolean;
  parentSymbol: string | null;
}

export interface AstImportInfo {
  source: string;
  relationship: 'es_import' | 'dynamic_import' | 'commonjs_require' | 'reexport';
  specifiers: string[];
  isTypeOnly: boolean;
  range: SourceRange;
}

export interface AstExportInfo {
  name: string;
  localName: string | null;
  kind: 'named' | 'default' | 'all' | 'reexport';
  source: string | null;
  range: SourceRange;
}

export interface AstCallInfo {
  callee: string;
  rootIdentifier: string;
  argumentCount: number;
  isConstructorCall: boolean;
  callerSymbol: string | null;
  range: SourceRange;
}

export interface SyntaxErrorRecord {
  filePath: string;
  message: string;
  line: number;
  column: number;
  fatal: boolean;
}

export interface DependencyMetadata {
  manifestPath: string;
  ecosystem: 'npm' | 'pypi';
  packageName: string;
  versionSpec: string;
  section:
    | 'dependencies'
    | 'devDependencies'
    | 'peerDependencies'
    | 'optionalDependencies'
    | 'requirements';
  line: number;
}

export interface ParsedFileInfo {
  filePath: string;
  language: string;
  status: LanguageSupportStatus;
  parserUsed: 'babel-ts-js-ast' | 'json-parser' | 'manifest-parser' | 'none';
  functions: AstFunctionInfo[];
  classes: AstClassInfo[];
  methods: AstMethodInfo[];
  variables: AstVariableInfo[];
  imports: AstImportInfo[];
  exports: AstExportInfo[];
  calls: AstCallInfo[];
  syntaxErrors: SyntaxErrorRecord[];
  dependencies: DependencyMetadata[];
}

export type SymbolKind =
  | 'function'
  | 'class'
  | 'method'
  | 'variable'
  | 'import'
  | 'export';

export type ExportStatus =
  | 'named_export'
  | 'default_export'
  | 'reexport'
  | 'internal';

export interface SymbolReference {
  filePath: string;
  line: number;
  column: number;
  kind: 'call' | 'import' | 'reexport';
  callerSymbol: string | null;
}

export interface SymbolRecord {
  id: string;
  name: string;
  kind: SymbolKind;
  filePath: string;
  range: SourceRange;
  parentSymbol: string | null;
  exportStatus: ExportStatus;
  parameters?: ParameterInfo[];
  returnType?: string | null;
  references: SymbolReference[];
}

export interface SymbolIndex {
  symbols: SymbolRecord[];
  byId: Record<string, SymbolRecord>;
  byName: Record<string, string[]>;
  byFile: Record<string, string[]>;
}

export type ImportResolutionStatus =
  | 'resolved_internal'
  | 'external_package'
  | 'unresolved';

export interface ImportGraphEdge {
  sourceFile: string;
  importedModule: string;
  resolvedInternalFile: string | null;
  externalPackage: string | null;
  importedSpecifiers: string[];
  relationship: 'es_import' | 'dynamic_import' | 'commonjs_require' | 'reexport';
  resolutionStatus: ImportResolutionStatus;
  line: number;
}

export interface ImportGraph {
  edges: ImportGraphEdge[];
  adjacency: Record<string, string[]>;
  reverseAdjacency: Record<string, string[]>;
}

export interface LanguageStatisticsEntry {
  files: number;
  bytes: number;
  supported: number;
  partiallySupported: number;
  unsupported: number;
  parseFailed: number;
}

export interface UnsupportedFileInfo {
  path: string;
  language: string;
  status: 'unsupported' | 'partially_supported';
  reason: string;
  sizeBytes: number;
}

export interface ParsingErrorSummary {
  filePath: string;
  language: string;
  message: string;
  line: number;
  column: number;
  fatal: boolean;
}

export interface RepositorySummary {
  rootLabel: string;
  mode: 'directory' | 'in_memory';
  truncated: boolean;
  warnings: string[];
  languageCounts: Record<string, number>;
}

export interface AnalysisMetrics {
  totalFilesDiscovered: number;
  totalFilesScanned: number;
  supportedFiles: number;
  partiallySupportedFiles: number;
  parsedFiles: number;
  failedFiles: number;
  unsupportedFiles: number;
  ignoredFiles: number;
  binaryFilesSkipped: number;
  oversizedFilesSkipped: number;
  unreadableFiles: number;
  totalSymbols: number;
  totalImports: number;
  totalInternalEdges: number;
  totalExternalDependencies: number;
  totalCrossFileReferences: number;
  scanDurationMs: number;
}

export interface RepositoryIntelligenceResult {
  schemaVersion: '1.0.0';
  repository: RepositorySummary;
  files: ScannedFileEntry[];
  languageStats: Record<string, LanguageStatisticsEntry>;
  parsedFiles: ParsedFileInfo[];
  symbolIndex: SymbolIndex;
  importGraph: ImportGraph;
  dependencies: DependencyMetadata[];
  parsingErrors: ParsingErrorSummary[];
  unsupportedFiles: UnsupportedFileInfo[];
  metrics: AnalysisMetrics;
}

export interface RepositoryScanOptions {
  rootLabel?: string;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  includeContentInInventory?: boolean;
  includeLockfiles?: boolean;
  extraIgnoredDirs?: string[];
}

export interface MemoryCodeFileInput {
  path: string;
  content: string | Buffer;
  changed?: boolean;
  changedLines?: number[];
}
