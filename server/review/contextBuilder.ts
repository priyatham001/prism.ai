import path from 'node:path';
import type {
  CodeFinding,
  ProjectContextGraphSummary,
  ReviewAgentRole,
} from '../../src/types/contracts.ts';
import type { ReviewFileInput } from './agentSchemas.ts';

export type FileDomainRole =
  | 'auth'
  | 'api'
  | 'db'
  | 'config'
  | 'ui'
  | 'test'
  | 'core';

export interface ProjectDependencyEdge {
  from: string;
  to: string;
  specifier: string;
}

export interface FileIntelligenceProfile {
  path: string;
  language: string;
  roles: FileDomainRole[];
  imports: string[];
  resolvedImports: string[];
  importedBy: string[];
  linkedTests: string[];
  symbols: string[];
}

export interface ProjectIntelligenceIndex {
  profilesByPath: Map<string, FileIntelligenceProfile>;
  dependencyEdges: ProjectDependencyEdge[];
  summary: ProjectContextGraphSummary;
}

const IMPORT_RE =
  /(?:import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|from\s+([.\w]+)\s+import\s+)/g;

const SYMBOL_PATTERNS = [
  /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  /^\s*(?:export\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/,
  /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  /^\s*(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/,
];

function isTestFilePath(filePath: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:\.test\.|\.spec\.|_test\.)/i.test(filePath);
}

export function detectFileDomainRoles(filePath: string, content: string): FileDomainRole[] {
  const roles = new Set<FileDomainRole>();
  const lowerPath = filePath.toLowerCase();
  const sample = content.slice(0, 4000).toLowerCase();

  if (isTestFilePath(filePath)) roles.add('test');
  if (/auth|session|login|oauth|token|jwt|password|rbac|permission|admin|cookie/.test(lowerPath) || /req\.user|jwt\.verify|sessiontoken|bcrypt|argon2/.test(sample)) {
    roles.add('auth');
  }
  if (/route|controller|endpoint|handler|api|server|webhook|graphql/.test(lowerPath) || /\bapp\.(get|post|put|patch|delete)\(/.test(sample)) {
    roles.add('api');
  }
  if (/db|sql|repo|store|model|schema|migration|query|prisma|drizzle/.test(lowerPath) || /\b(select|insert|update|delete)\b.*\bfrom\b|\.query\(|execute\(/i.test(sample)) {
    roles.add('db');
  }
  if (/package\.json|tsconfig|config|\.env|dockerfile|requirements\.txt|cargo\.toml|go\.mod|pom\.xml/.test(lowerPath)) {
    roles.add('config');
  }
  if (lowerPath.endsWith('.tsx') || lowerPath.endsWith('.jsx') || lowerPath.endsWith('.vue') || lowerPath.endsWith('.svelte') || /component|view|page|modal|pane/.test(lowerPath)) {
    roles.add('ui');
  }
  if (roles.size === 0) roles.add('core');
  return Array.from(roles);
}

export function extractCodeSymbols(content: string, maxSymbols = 12): string[] {
  const lines = content.split(/\r?\n/).slice(0, 260);
  const symbols: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    for (const pat of SYMBOL_PATTERNS) {
      const m = line.match(pat);
      if (!m) continue;
      const sym = m[2] ? `${m[1].toUpperCase()} ${m[2]}@L${i + 1}` : `${m[1]}@L${i + 1}`;
      if (!seen.has(sym)) {
        seen.add(sym);
        symbols.push(sym);
      }
      break;
    }
    if (symbols.length >= maxSymbols) break;
  }
  return symbols;
}

function resolveRelativeImport(fromPath: string, specifier: string, allPaths: Set<string>): string | null {
  if (!specifier.startsWith('.')) return null;
  const baseDir = path.posix.dirname(fromPath);
  const joined = path.posix.normalize(path.posix.join(baseDir, specifier));
  const candidates = [
    joined,
    `${joined}.ts`,
    `${joined}.tsx`,
    `${joined}.js`,
    `${joined}.jsx`,
    `${joined}.py`,
    `${joined}/index.ts`,
    `${joined}/index.tsx`,
    `${joined}/index.js`,
  ];
  for (const c of candidates) {
    if (allPaths.has(c)) return c;
  }
  return null;
}

export function buildProjectIntelligenceIndex(files: ReviewFileInput[]): ProjectIntelligenceIndex {
  const allPaths = new Set(files.map((f) => f.path));
  const profilesByPath = new Map<string, FileIntelligenceProfile>();
  const dependencyEdges: ProjectDependencyEdge[] = [];
  const languages: Record<string, number> = {};
  let symbolsIndexedCount = 0;

  for (const f of files) {
    languages[f.language] = (languages[f.language] || 0) + 1;
    const symbols = extractCodeSymbols(f.content);
    symbolsIndexedCount += symbols.length;

    const rawImports: string[] = [];
    const resolvedImports: string[] = [];
    const headerSample = f.content.slice(0, 5000);
    let m: RegExpExecArray | null;
    IMPORT_RE.lastIndex = 0;
    while ((m = IMPORT_RE.exec(headerSample)) !== null) {
      const spec = (m[1] || m[2] || m[3] || '').trim();
      if (!spec || rawImports.includes(spec)) continue;
      rawImports.push(spec);
      const resolved = resolveRelativeImport(f.path, spec, allPaths);
      if (resolved && resolved !== f.path && !resolvedImports.includes(resolved)) {
        resolvedImports.push(resolved);
        dependencyEdges.push({ from: f.path, to: resolved, specifier: spec });
      }
      if (rawImports.length >= 24) break;
    }

    profilesByPath.set(f.path, {
      path: f.path,
      language: f.language,
      roles: detectFileDomainRoles(f.path, f.content),
      imports: rawImports,
      resolvedImports,
      importedBy: [],
      linkedTests: [],
      symbols,
    });
  }

  for (const edge of dependencyEdges) {
    const target = profilesByPath.get(edge.to);
    if (target && !target.importedBy.includes(edge.from)) {
      target.importedBy.push(edge.from);
    }
  }

  // Link test files to implementation modules via basename or direct import edges
  let linkedTestsCount = 0;
  const testFiles = files.filter((f) => isTestFilePath(f.path));
  for (const tf of testFiles) {
    const testProfile = profilesByPath.get(tf.path);
    const base = path.posix
      .basename(tf.path)
      .replace(/\.(test|spec)\.[^.]+$/i, '')
      .replace(/_test\.[^.]+$/i, '')
      .toLowerCase();

    for (const [p, prof] of profilesByPath.entries()) {
      if (p === tf.path || isTestFilePath(p)) continue;
      const targetBase = path.posix.basename(p).replace(/\.[^.]+$/, '').toLowerCase();
      const importsTarget = testProfile?.resolvedImports.includes(p);
      if (importsTarget || (base.length >= 3 && base === targetBase)) {
        if (!prof.linkedTests.includes(tf.path)) {
          prof.linkedTests.push(tf.path);
          linkedTestsCount += 1;
        }
      }
    }
  }

  return {
    profilesByPath,
    dependencyEdges,
    summary: {
      languages,
      dependencyEdgesCount: dependencyEdges.length,
      symbolsIndexedCount,
      linkedTestsCount,
    },
  };
}

export function scoreFileForAgentDomain(
  agent: ReviewAgentRole,
  file: ReviewFileInput,
  profile: FileIntelligenceProfile | undefined,
  domainFindingsCount: number,
): number {
  let score = 0;
  if (file.changed) score += 45;
  score += Math.min(35, domainFindingsCount * 15);
  const roles = profile?.roles || [];

  if (agent === 'security') {
    if (roles.includes('auth')) score += 30;
    if (roles.includes('api')) score += 24;
    if (roles.includes('db')) score += 22;
    if (roles.includes('config')) score += 14;
    if (roles.includes('test')) score -= 18;
  } else if (agent === 'performance') {
    if (roles.includes('db')) score += 28;
    if (roles.includes('api')) score += 22;
    if (roles.includes('core')) score += 16;
    if (roles.includes('ui')) score += 12;
    if (roles.includes('test')) score -= 22;
  } else {
    if (roles.includes('core') || roles.includes('ui') || roles.includes('api')) score += 20;
    if ((profile?.symbols.length || 0) >= 3) score += 10;
    if (roles.includes('test')) score += 6;
  }

  // Centrality boost for modules imported by multiple neighbors
  score += Math.min(12, (profile?.importedBy.length || 0) * 4);
  return score;
}

export function formatDomainIntelligenceHeader(params: {
  agent: ReviewAgentRole;
  includedFiles: ReviewFileInput[];
  index: ProjectIntelligenceIndex;
}): string {
  const langSummary = Object.entries(params.index.summary.languages)
    .map(([lang, count]) => `${lang}:${count}`)
    .join(', ');

  const fileRelations = params.includedFiles
    .slice(0, 12)
    .map((f) => {
      const prof = params.index.profilesByPath.get(f.path);
      if (!prof) return `- ${f.path}`;
      const parts = [
        `roles=[${prof.roles.join(',')}]`,
        prof.symbols.length > 0 ? `symbols=[${prof.symbols.slice(0, 5).join(', ')}]` : '',
        prof.resolvedImports.length > 0 ? `imports=[${prof.resolvedImports.slice(0, 4).join(', ')}]` : '',
        prof.importedBy.length > 0 ? `callers=[${prof.importedBy.slice(0, 4).join(', ')}]` : '',
        prof.linkedTests.length > 0 ? `tests=[${prof.linkedTests.slice(0, 2).join(', ')}]` : '',
      ].filter(Boolean);
      return `- ${f.path}: ${parts.join(' | ')}`;
    })
    .join('\n');

  return [
    `Domain Scope (${params.agent.toUpperCase()}):`,
    `Detected Languages: ${langSummary || 'unknown'} | Project Import Edges: ${params.index.summary.dependencyEdgesCount} | Indexed Symbols: ${params.index.summary.symbolsIndexedCount} | Linked Tests: ${params.index.summary.linkedTestsCount}`,
    'Bounded File Context & Dependency Relationships:',
    fileRelations,
  ].join('\n');
}
