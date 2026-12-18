import path from 'node:path';
import type {
  AgentContextSummary,
  ImportedFileEntry,
  ReviewAgentId,
} from '../../src/types/contracts.ts';
import type { StaticCandidateFinding } from '../staticAnalyzers.ts';

export interface FileStructuralMetadata {
  path: string;
  language: string;
  lines: number;
  isTestFile: boolean;
  isChanged: boolean;
  imports: string[];
  resolvedDependencies: string[];
  symbols: string[];
  securitySignals: string[];
  performanceSignals: string[];
  qualitySignals: string[];
}

export interface DependencyEdge {
  from: string;
  to: string;
}

export interface WorkspaceAnalysisContext {
  summary: AgentContextSummary;
  fileMetadata: Map<string, FileStructuralMetadata>;
  dependencyGraph: DependencyEdge[];
  reverseDependencyMap: Map<string, string[]>;
  testFiles: ImportedFileEntry[];
  allFiles: ImportedFileEntry[];
}

export interface BoundedAgentContext {
  agent: ReviewAgentId;
  assignedTask: string;
  analysisCategories: string[];
  files: ImportedFileEntry[];
  testFiles: string[];
  dependencyDigest: string[];
  astDigest: string[];
  numberedCodeContext: string;
}

const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[a-z0-9]+$|^test_.*\.py$/i;

function normalizeRepoPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function extractImports(content: string, language: string): string[] {
  const imports = new Set<string>();
  const lang = language.toLowerCase();

  if (lang === 'typescript' || lang === 'javascript' || lang === 'tsx' || lang === 'jsx') {
    const esm = content.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g);
    for (const m of esm) {
      if (m[1]) imports.add(m[1]);
    }
    const req = content.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g);
    for (const m of req) {
      if (m[1]) imports.add(m[1]);
    }
  } else if (lang === 'python') {
    const pyFrom = content.matchAll(/^\s*from\s+([a-zA-Z0-9_.]+)\s+import\b/gm);
    for (const m of pyFrom) {
      if (m[1]) imports.add(m[1]);
    }
    const pyImp = content.matchAll(/^\s*import\s+([a-zA-Z0-9_.]+)/gm);
    for (const m of pyImp) {
      if (m[1]) imports.add(m[1]);
    }
  } else if (lang === 'go') {
    const goImp = content.matchAll(/^\s*"([^"]+)"/gm);
    for (const m of goImp) {
      if (m[1]) imports.add(m[1]);
    }
  }

  return Array.from(imports).slice(0, 30);
}

function resolveRelativeImport(
  fromPath: string,
  specifier: string,
  knownPaths: Set<string>,
): string | null {
  if (!specifier.startsWith('.')) return null;
  const baseDir = path.posix.dirname(normalizeRepoPath(fromPath));
  const rawTarget = normalizeRepoPath(path.posix.join(baseDir, specifier));
  const candidates = [
    rawTarget,
    `${rawTarget}.ts`,
    `${rawTarget}.tsx`,
    `${rawTarget}.js`,
    `${rawTarget}.jsx`,
    `${rawTarget}.py`,
    `${rawTarget}/index.ts`,
    `${rawTarget}/index.tsx`,
    `${rawTarget}/index.js`,
  ];
  for (const cand of candidates) {
    if (knownPaths.has(cand)) return cand;
  }
  const stripped = rawTarget.replace(/\.(js|jsx|mjs|cjs)$/, '');
  for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
    if (knownPaths.has(`${stripped}${ext}`)) return `${stripped}${ext}`;
  }
  return null;
}

function extractSymbols(content: string, language: string): string[] {
  const symbols = new Set<string>();
  const lang = language.toLowerCase();

  if (lang === 'typescript' || lang === 'javascript' || lang === 'tsx' || lang === 'jsx') {
    const fnMatches = content.matchAll(
      /\b(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
    );
    for (const m of fnMatches) if (m[1]) symbols.add(m[1]);

    const clsMatches = content.matchAll(/\b(?:export\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/g);
    for (const m of clsMatches) if (m[1]) symbols.add(m[1]);

    const arrowMatches = content.matchAll(
      /\b(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\(/g,
    );
    for (const m of arrowMatches) if (m[1]) symbols.add(m[1]);
  } else if (lang === 'python') {
    const pyDef = content.matchAll(/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/gm);
    for (const m of pyDef) if (m[1]) symbols.add(m[1]);

    const pyCls = content.matchAll(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/gm);
    for (const m of pyCls) if (m[1]) symbols.add(m[1]);
  } else if (lang === 'go') {
    const goFn = content.matchAll(/^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)/gm);
    for (const m of goFn) if (m[1]) symbols.add(m[1]);
  }

  return Array.from(symbols).slice(0, 25);
}

function detectSignals(content: string): {
  securitySignals: string[];
  performanceSignals: string[];
  qualitySignals: string[];
} {
  const securitySignals: string[] = [];
  const performanceSignals: string[] = [];
  const qualitySignals: string[] = [];

  if (/\b(?:SELECT|INSERT|UPDATE|DELETE)\b|\bquery\s*\(|\bexecute\s*\(/i.test(content)) {
    securitySignals.push('database_query');
    performanceSignals.push('database_query');
  }
  if (/\b(?:auth|login|token|jwt|session|password|secret|cookie|rbac|admin|permission)\b/i.test(content)) {
    securitySignals.push('auth_or_secrets');
  }
  if (/\b(?:exec|execSync|spawn|subprocess|eval|Function|innerHTML|dangerouslySetInnerHTML)\b/.test(content)) {
    securitySignals.push('dynamic_execution_or_dom_sink');
  }
  if (/\b(?:req\.body|req\.query|req\.params|request\.json|fetch\(|axios\.)\b/.test(content)) {
    securitySignals.push('external_input_or_network');
    performanceSignals.push('network_io');
  }
  if (/\bfor\s*\(|\bwhile\s*\(|\.forEach\(|\.map\(|\.reduce\(/.test(content)) {
    performanceSignals.push('iteration_or_loop');
  }
  if (/\b(?:addEventListener|setInterval|setTimeout|new\s+Map|new\s+Set|readFileSync|writeFileSync)\b/.test(content)) {
    performanceSignals.push('resource_or_sync_io');
  }
  if (/\bcatch\s*\([^)]*\)\s*\{\s*\}|except\s*:\s*pass|\bany\b|TODO|FIXME/.test(content)) {
    qualitySignals.push('error_handling_or_typing');
  }
  if (content.split('\n').length > 220) {
    qualitySignals.push('large_module');
  }

  return { securitySignals, performanceSignals, qualitySignals };
}

export function buildWorkspaceAnalysisContext(
  files: ImportedFileEntry[],
  selectedPaths?: string[],
): WorkspaceAnalysisContext {
  const pool = selectedPaths?.length
    ? files.filter((f) => selectedPaths.includes(f.path))
    : files;

  const knownPaths = new Set(pool.map((f) => normalizeRepoPath(f.path)));
  const fileMetadata = new Map<string, FileStructuralMetadata>();
  const dependencyGraph: DependencyEdge[] = [];
  const reverseDependencyMap = new Map<string, string[]>();
  const languageSet = new Set<string>();
  const moduleSet = new Set<string>();
  const testFiles: ImportedFileEntry[] = [];

  for (const file of pool) {
    const normPath = normalizeRepoPath(file.path);
    const lang = file.language || 'text';
    if (lang && lang !== 'text' && lang !== 'markdown') {
      languageSet.add(lang);
    }
    const topDir = normPath.includes('/') ? normPath.split('/')[0] : 'root';
    moduleSet.add(topDir);

    const isTestFile = TEST_FILE_PATTERN.test(normPath);
    if (isTestFile) testFiles.push(file);

    const imports = extractImports(file.content, lang);
    const resolvedDependencies: string[] = [];
    for (const imp of imports) {
      const target = resolveRelativeImport(normPath, imp, knownPaths);
      if (target && target !== normPath) {
        resolvedDependencies.push(target);
        dependencyGraph.push({ from: normPath, to: target });
        const rev = reverseDependencyMap.get(target) || [];
        rev.push(normPath);
        reverseDependencyMap.set(target, rev);
      }
    }

    const symbols = extractSymbols(file.content, lang);
    const { securitySignals, performanceSignals, qualitySignals } = detectSignals(file.content);

    fileMetadata.set(file.path, {
      path: file.path,
      language: lang,
      lines: file.lines || file.content.split('\n').length,
      isTestFile,
      isChanged: file.status === 'added' || file.status === 'modified',
      imports,
      resolvedDependencies,
      symbols,
      securitySignals,
      performanceSignals,
      qualitySignals,
    });
  }

  return {
    summary: {
      detectedLanguages: Array.from(languageSet).slice(0, 12),
      totalFiles: files.length,
      selectedFiles: pool.length,
      dependencyEdges: dependencyGraph.length,
      testFilesCount: testFiles.length,
      modules: Array.from(moduleSet).slice(0, 16),
    },
    fileMetadata,
    dependencyGraph,
    reverseDependencyMap,
    testFiles,
    allFiles: pool,
  };
}

function buildNumberedCodeBlock(files: ImportedFileEntry[], charBudget = 32_000): string {
  const chunks: string[] = [];
  let remaining = charBudget;

  for (const file of files) {
    if (remaining <= 500) break;
    const numberedLines = file.content
      .split('\n')
      .slice(0, 280)
      .map((line, idx) => `${idx + 1}: ${line}`)
      .join('\n');

    const header = `=== FILE: ${file.path} (${file.language}, ${file.lines} lines, status=${file.status || 'unchanged'}) ===`;
    const patchNote = file.patch ? `--- Diff Patch ---\n${file.patch.slice(0, 2400)}\n--- Source ---` : '';
    const block = [header, patchNote, numberedLines].filter(Boolean).join('\n');
    const clipped = block.slice(0, Math.min(block.length, remaining));
    chunks.push(clipped);
    remaining -= clipped.length + 4;
  }

  return chunks.join('\n\n');
}

const AGENT_TASK_METADATA: Record<
  ReviewAgentId,
  { assignedTask: string; categories: string[] }
> = {
  security: {
    assignedTask:
      'Audit authentication, authorization, input validation, injection sinks, secret exposure, and dependency security.',
    categories: [
      'Vulnerability Analysis',
      'Authentication & Authorization',
      'Input Validation & Injection',
      'Secret Exposure',
      'Dependency Security',
    ],
  },
  performance: {
    assignedTask:
      'Analyze algorithmic complexity, expensive loops, N+1 queries, memory/resource leaks, and unnecessary network calls.',
    categories: [
      'Algorithmic Complexity',
      'Database & Network I/O',
      'Memory & Resource Leaks',
      'Bottlenecks',
    ],
  },
  quality: {
    assignedTask:
      'Evaluate maintainability, readability, code duplication, type safety, error handling, and language best practices.',
    categories: [
      'Maintainability & Complexity',
      'Error Handling',
      'Type Safety',
      'Code Duplication',
      'Best Practices',
    ],
  },
};

export function buildBoundedAgentContext(params: {
  workspace: WorkspaceAnalysisContext;
  agent: ReviewAgentId;
  staticHits: StaticCandidateFinding[];
  maxFiles?: number;
}): BoundedAgentContext {
  const maxFiles = params.maxFiles ?? 16;
  const staticHitFiles = new Set(params.staticHits.map((h) => h.file));

  const scored = params.workspace.allFiles
    .filter((f) => {
      // Skip lockfiles and non-code assets for specialist agents unless package.json for security
      const lower = f.path.toLowerCase();
      if (lower.endsWith('package-lock.json') || lower.endsWith('bun.lock')) return false;
      if (params.agent !== 'security' && lower.endsWith('.json')) return false;
      return true;
    })
    .map((file) => {
      const meta = params.workspace.fileMetadata.get(file.path);
      let score = 0;
      if (meta?.isChanged) score += 25;
      if (staticHitFiles.has(file.path)) score += 30;
      if (meta?.isTestFile) score -= params.agent === 'quality' ? 2 : 12;

      if (params.agent === 'security') {
        score += (meta?.securitySignals.length || 0) * 18;
        if (/auth|login|security|middleware|route|server|api|db|sql|env|package\.json/i.test(file.path)) {
          score += 14;
        }
      } else if (params.agent === 'performance') {
        score += (meta?.performanceSignals.length || 0) * 18;
        if (/worker|query|store|db|engine|loop|cache|fetch|service|hook/i.test(file.path)) {
          score += 12;
        }
      } else {
        score += (meta?.qualitySignals.length || 0) * 15;
        score += Math.min(12, (meta?.symbols.length || 0) * 2);
      }

      return { file, meta, score };
    })
    .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));

  const selected = scored.slice(0, maxFiles).map((item) => item.file);
  const selectedSet = new Set(selected.map((f) => f.path));

  const astDigest: string[] = [];
  const dependencyDigest: string[] = [];
  for (const file of selected) {
    const meta = params.workspace.fileMetadata.get(file.path);
    if (!meta) continue;
    if (meta.symbols.length > 0) {
      astDigest.push(`${file.path} (${meta.language}): symbols=[${meta.symbols.slice(0, 8).join(', ')}]`);
    }
    for (const dep of meta.resolvedDependencies) {
      if (selectedSet.has(dep) || dependencyDigest.length < 20) {
        dependencyDigest.push(`${file.path} -> ${dep}`);
      }
    }
  }

  const taskMeta = AGENT_TASK_METADATA[params.agent];
  return {
    agent: params.agent,
    assignedTask: taskMeta.assignedTask,
    analysisCategories: taskMeta.categories,
    files: selected,
    testFiles: params.workspace.testFiles.map((t) => t.path).slice(0, 10),
    dependencyDigest: dependencyDigest.slice(0, 20),
    astDigest: astDigest.slice(0, 20),
    numberedCodeContext: buildNumberedCodeBlock(selected),
  };
}
