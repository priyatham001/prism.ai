import type {
  AgentCollaborationEvent,
  AgentExecutionStatus,
  AgentLifecycleState,
  CodeAnalyzeStreamAgent,
  CodeFinding,
  CodeProjectFile,
  CodeReviewReport,
  GitHubImportMetadata,
  ProjectContextGraphSummary,
} from '../../types/contracts';
import type { UploadedFileEntry } from './ImportModals';

export type UploadVisualKind =
  | 'folder'
  | 'zip'
  | 'github'
  | 'single_file'
  | 'multiple_files';

export interface ProjectDependencyEdge {
  fromPath: string;
  toPath: string;
  label: string;
}

export interface ProjectStructureNode {
  path: string;
  name: string;
  folder: string;
  language: string;
  size: number;
  snippets: string[];
}

export interface LiveAgentSessionState {
  lifecycleState: AgentLifecycleState;
  status?: AgentExecutionStatus;
  assignedTask?: string;
  filesInspected?: string[];
  analysisCategories?: string[];
  evidenceCount?: number;
  completionSummary?: string;
  collaborations?: AgentCollaborationEvent[];
  message?: string;
  durationMs?: number;
  findingsCount?: number;
  error?: string;
}

export interface AnalysisTimelineEvent {
  id: string;
  timestamp: string;
  label: string;
  detail?: string;
  agent?: CodeAnalyzeStreamAgent;
  tone: 'info' | 'running' | 'completed' | 'error' | 'cancelled';
}

export interface EndgameVisualSession {
  operationId: string;
  active: boolean;
  uploadKind: UploadVisualKind;
  objectTitle: string;
  objectSubtitle: string;
  branchName?: string;
  previewFileNames: string[];
  files: CodeProjectFile[];
  stagePhase: 'preparing' | 'analyzing' | 'completed' | 'error' | 'cancelled';
  contextSummary?: ProjectContextGraphSummary;
  activeAgents: CodeAnalyzeStreamAgent[];
  completedAgents: Partial<
    Record<
      CodeAnalyzeStreamAgent,
      {
        status: AgentExecutionStatus;
        durationMs?: number;
        findingsCount?: number;
        error?: string;
      }
    >
  >;
  agentDetails?: Partial<Record<CodeAnalyzeStreamAgent, LiveAgentSessionState>>;
  liveFindings: CodeFinding[];
  events?: AnalysisTimelineEvent[];
  finalReport: CodeReviewReport | null;
  errorMessage: string | null;
}

export function classifyRawUploadEntries(entries: UploadedFileEntry[]): {
  uploadKind: UploadVisualKind;
  objectTitle: string;
  objectSubtitle: string;
  previewFileNames: string[];
} {
  const zipEntries = entries.filter((e) => e.file.name.toLowerCase().endsWith('.zip'));
  const sourceEntries = entries.filter((e) => !e.file.name.toLowerCase().endsWith('.zip'));

  if (zipEntries.length > 0 && sourceEntries.length === 0) {
    const firstZip = zipEntries[0].file.name;
    return {
      uploadKind: 'zip',
      objectTitle: zipEntries.length === 1 ? firstZip : `${zipEntries.length} ZIP Archives`,
      objectSubtitle: `${zipEntries.length === 1 ? formatBytes(zipEntries[0].file.size) : `${zipEntries.length} archives`} · Local extraction`,
      previewFileNames: zipEntries.slice(0, 5).map((z) => z.file.name),
    };
  }

  const relativePaths = entries.map((e) => {
    const webkitRel = (e.file as File & { webkitRelativePath?: string }).webkitRelativePath;
    return (e.relativePath || webkitRel || e.file.name).replace(/\\/g, '/');
  });

  const folders = relativePaths
    .filter((p) => p.includes('/'))
    .map((p) => p.split('/')[0])
    .filter(Boolean);

  if (folders.length > 0) {
    const uniqueRoots = Array.from(new Set(folders));
    const rootName = uniqueRoots.length === 1 ? uniqueRoots[0] : `${uniqueRoots[0]} (+${uniqueRoots.length - 1})`;
    return {
      uploadKind: 'folder',
      objectTitle: rootName,
      objectSubtitle: `${entries.length} source ${entries.length === 1 ? 'file' : 'files'}`,
      previewFileNames: relativePaths.slice(0, 6),
    };
  }

  if (entries.length === 1) {
    const file = entries[0].file;
    return {
      uploadKind: 'single_file',
      objectTitle: file.name,
      objectSubtitle: `${formatBytes(file.size)} · Source file`,
      previewFileNames: [file.name],
    };
  }

  return {
    uploadKind: 'multiple_files',
    objectTitle: `${entries.length} Source Files`,
    objectSubtitle: relativePaths
      .slice(0, 2)
      .map((p) => p.split('/').pop() || p)
      .join(', '),
    previewFileNames: relativePaths.slice(0, 6),
  };
}

export function classifyCodeSetUpload(params: {
  files: CodeProjectFile[];
  sourceLabel: string;
  githubMeta: GitHubImportMetadata | null;
  explicitKind?: UploadVisualKind;
  explicitTitle?: string;
  explicitSubtitle?: string;
}): {
  uploadKind: UploadVisualKind;
  objectTitle: string;
  objectSubtitle: string;
  branchName?: string;
  previewFileNames: string[];
} {
  const { files, sourceLabel, githubMeta, explicitKind, explicitTitle, explicitSubtitle } = params;

  if (githubMeta) {
    return {
      uploadKind: 'github',
      objectTitle: `${githubMeta.owner}/${githubMeta.repo}`,
      objectSubtitle: githubMeta.pullNumber
        ? `Branch ${githubMeta.branch} · PR #${githubMeta.pullNumber}`
        : `Branch ${githubMeta.branch} · ${files.length} files`,
      branchName: githubMeta.branch,
      previewFileNames: files.slice(0, 6).map((f) => f.path),
    };
  }

  if (explicitKind) {
    return {
      uploadKind: explicitKind,
      objectTitle: explicitTitle || sourceLabel,
      objectSubtitle: explicitSubtitle || `${files.length} ${files.length === 1 ? 'file' : 'files'}`,
      previewFileNames: files.slice(0, 6).map((f) => f.path),
    };
  }

  const hasFolders = files.some((f) => f.path.includes('/'));
  if (files.length === 1) {
    return {
      uploadKind: 'single_file',
      objectTitle: files[0].name,
      objectSubtitle: `${files[0].language} · ${formatBytes(files[0].size)}`,
      previewFileNames: [files[0].path],
    };
  }

  if (hasFolders) {
    const roots = Array.from(
      new Set(
        files
          .map((f) => f.path.split('/')[0])
          .filter(Boolean),
      ),
    );
    return {
      uploadKind: 'folder',
      objectTitle: sourceLabel || roots[0] || 'Project Folder',
      objectSubtitle: `${files.length} files across ${roots.length} ${roots.length === 1 ? 'root' : 'folders'}`,
      previewFileNames: files.slice(0, 6).map((f) => f.path),
    };
  }

  return {
    uploadKind: 'multiple_files',
    objectTitle: sourceLabel || `${files.length} Source Files`,
    objectSubtitle: `${files.length} files`,
    previewFileNames: files.slice(0, 6).map((f) => f.path),
  };
}

/**
 * Extracts real code snippets and real import/dependency edges from uploaded files.
 * Never invents code, filenames, or dependencies.
 */
export function extractRealProjectStructure(files: CodeProjectFile[]): {
  nodes: ProjectStructureNode[];
  edges: ProjectDependencyEdge[];
  folders: string[];
} {
  const nodes: ProjectStructureNode[] = files.slice(0, 36).map((f) => {
    const parts = f.path.split('/');
    const folder = parts.length > 1 ? parts.slice(0, -1).join('/') : 'root';
    const realLines = f.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 6 && l.length <= 72)
      .slice(0, 4);

    return {
      path: f.path,
      name: f.name,
      folder,
      language: f.language,
      size: f.size,
      snippets: realLines,
    };
  });

  const pathSet = new Set(nodes.map((n) => n.path));
  const normalizeNoExt = (p: string) => p.replace(/\.(ts|tsx|js|jsx|mjs|cjs|py)$/i, '');
  const noExtMap = new Map<string, string>();
  for (const n of nodes) {
    noExtMap.set(normalizeNoExt(n.path), n.path);
  }

  const edges: ProjectDependencyEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const file of files.slice(0, 36)) {
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    const importMatches = file.content.matchAll(
      /(?:import\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\)|from\s+([a-zA-Z0-9_.]+)\s+import)/g,
    );

    for (const m of importMatches) {
      const relSpec = m[1] || m[2];
      const pySpec = m[3];
      let resolvedTarget: string | null = null;
      let label = relSpec || pySpec || '';

      if (relSpec) {
        const joined = resolveRelativePosix(dir, relSpec);
        if (pathSet.has(joined)) {
          resolvedTarget = joined;
        } else if (noExtMap.has(normalizeNoExt(joined))) {
          resolvedTarget = noExtMap.get(normalizeNoExt(joined)) || null;
        } else if (noExtMap.has(`${joined}/index`)) {
          resolvedTarget = noExtMap.get(`${joined}/index`) || null;
        }
      } else if (pySpec) {
        const pyPath = `${pySpec.replace(/\./g, '/')}.py`;
        if (pathSet.has(pyPath)) {
          resolvedTarget = pyPath;
        } else {
          for (const candidate of pathSet) {
            if (candidate.endsWith(`/${pyPath}`) || candidate === pyPath) {
              resolvedTarget = candidate;
              break;
            }
          }
        }
      }

      if (resolvedTarget && resolvedTarget !== file.path) {
        const key = `${file.path}->${resolvedTarget}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({
            fromPath: file.path,
            toPath: resolvedTarget,
            label,
          });
        }
      }
      if (edges.length >= 28) break;
    }
    if (edges.length >= 28) break;
  }

  // Also link files within the same folder if few explicit imports were found
  if (edges.length < 4 && nodes.length > 1) {
    const byFolder = new Map<string, ProjectStructureNode[]>();
    for (const n of nodes) {
      const arr = byFolder.get(n.folder) || [];
      arr.push(n);
      byFolder.set(n.folder, arr);
    }
    for (const [folderName, group] of byFolder.entries()) {
      for (let i = 0; i < group.length - 1; i += 1) {
        const a = group[i];
        const b = group[i + 1];
        const key = `${a.path}->${b.path}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({ fromPath: a.path, toPath: b.path, label: folderName });
        }
      }
    }
  }

  const folders = Array.from(new Set(nodes.map((n) => n.folder))).slice(0, 12);
  return { nodes, edges, folders };
}

function resolveRelativePosix(baseDir: string, rel: string): string {
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
