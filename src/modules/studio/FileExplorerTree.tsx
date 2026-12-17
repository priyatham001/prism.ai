import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Database,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  RotateCcw,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CodeFinding,
  CodeFindingSeverity,
  CodeProjectFile,
  CodeReviewReport,
} from '../../types/contracts';

interface TreeFolderNode {
  kind: 'folder';
  name: string;
  path: string;
  children: TreeNode[];
  findingCount: number;
  maxSeverity: CodeFindingSeverity | null;
  dirtyCount: number;
}

interface TreeFileNode {
  kind: 'file';
  name: string;
  path: string;
  file: CodeProjectFile;
  findingCount: number;
  maxSeverity: CodeFindingSeverity | null;
}

type TreeNode = TreeFolderNode | TreeFileNode;

const SEVERITY_RANK: Record<CodeFindingSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function higherSeverity(
  a: CodeFindingSeverity | null,
  b: CodeFindingSeverity | null,
): CodeFindingSeverity | null {
  if (!a) return b;
  if (!b) return a;
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function getSeverityDotClass(severity: CodeFindingSeverity | null): string {
  if (severity === 'critical') return 'bg-rose-500';
  if (severity === 'high') return 'bg-orange-500';
  if (severity === 'medium') return 'bg-amber-400';
  if (severity === 'low') return 'bg-sky-400';
  return 'bg-transparent';
}

function renderLanguageIcon(language: string) {
  switch (language) {
    case 'json':
    case 'yaml':
      return <FileJson className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    case 'sql':
      return <Database className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    case 'bash':
    case 'dockerfile':
      return <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
    case 'markdown':
    case 'text':
      return <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
    case 'python':
      return <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
    case 'c':
    case 'cpp':
      return <FileCode2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
    case 'java':
      return <FileCode2 className="w-3.5 h-3.5 text-orange-400 shrink-0" />;
    case 'rust':
      return <FileCode2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />;
    case 'go':
      return <FileCode2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />;
    default:
      return <FileCode2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />;
  }
}

function buildTree(
  files: CodeProjectFile[],
  findings: CodeFinding[],
  dirtyPaths?: Set<string>,
): TreeNode[] {
  const fileStats = new Map<
    string,
    { count: number; maxSeverity: CodeFindingSeverity | null }
  >();
  for (const f of findings) {
    const prev = fileStats.get(f.filePath) || { count: 0, maxSeverity: null };
    fileStats.set(f.filePath, {
      count: prev.count + 1,
      maxSeverity: higherSeverity(prev.maxSeverity, f.severity),
    });
  }

  const rootChildren: TreeNode[] = [];
  const folderMap = new Map<string, TreeFolderNode>();

  const ensureFolder = (folderPath: string, name: string, parentChildren: TreeNode[]) => {
    const existing = folderMap.get(folderPath);
    if (existing) return existing;
    const node: TreeFolderNode = {
      kind: 'folder',
      name,
      path: folderPath,
      children: [],
      findingCount: 0,
      maxSeverity: null,
      dirtyCount: 0,
    };
    folderMap.set(folderPath, node);
    parentChildren.push(node);
    return node;
  };

  for (const file of files) {
    const clean = file.path.replace(/^\/+/, '');
    const parts = clean.split('/').filter(Boolean);
    const stat = fileStats.get(file.path) || { count: 0, maxSeverity: null };
    const isDirty = Boolean(file.changed || dirtyPaths?.has(file.path));

    if (parts.length <= 1) {
      rootChildren.push({
        kind: 'file',
        name: parts[0] || file.name,
        path: file.path,
        file,
        findingCount: stat.count,
        maxSeverity: stat.maxSeverity,
      });
      continue;
    }

    let currentChildren = rootChildren;
    let accumPath = '';
    const ancestorFolders: TreeFolderNode[] = [];

    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      accumPath = accumPath ? `${accumPath}/${seg}` : seg;
      const folder = ensureFolder(accumPath, seg, currentChildren);
      ancestorFolders.push(folder);
      currentChildren = folder.children;
    }

    currentChildren.push({
      kind: 'file',
      name: parts[parts.length - 1],
      path: file.path,
      file,
      findingCount: stat.count,
      maxSeverity: stat.maxSeverity,
    });

    for (const anc of ancestorFolders) {
      anc.findingCount += stat.count;
      anc.maxSeverity = higherSeverity(anc.maxSeverity, stat.maxSeverity);
      if (isDirty) anc.dirtyCount += 1;
    }
  }

  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.kind === 'folder') {
        sortNodes(node.children);
      }
    }
    return nodes;
  };

  return sortNodes(rootChildren);
}

interface FileExplorerTreeProps {
  files: CodeProjectFile[];
  activeFilePath: string | null;
  findings?: CodeFinding[];
  report?: CodeReviewReport | null;
  query?: string;
  dirtyPaths?: Set<string>;
  onSelectFile: (path: string) => void;
  onCreateFile?: (path: string) => void;
  onDeleteFile?: (path: string) => void;
  onRemoveFile?: (path: string) => void;
  onResetFile?: (path: string) => void;
  compact?: boolean;
}

export const FileExplorerTree: React.FC<FileExplorerTreeProps> = ({
  files,
  activeFilePath,
  findings,
  report,
  query,
  dirtyPaths,
  onSelectFile,
  onCreateFile,
  onDeleteFile,
  onRemoveFile,
  onResetFile,
  compact = false,
}) => {
  const [internalFilter, setInternalFilter] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');

  const effectiveQuery = query !== undefined ? query : internalFilter;
  const effectiveFindings = useMemo(
    () => findings ?? report?.findings ?? [],
    [findings, report],
  );
  const removeHandler = onDeleteFile || onRemoveFile;

  const filteredFiles = useMemo(() => {
    const q = effectiveQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, effectiveQuery]);

  const tree = useMemo(
    () => buildTree(filteredFiles, effectiveFindings, dirtyPaths),
    [filteredFiles, effectiveFindings, dirtyPaths],
  );

  const allFolderPaths = useMemo(() => {
    const paths: string[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'folder') {
          paths.push(node.path);
          walk(node.children);
        }
      }
    };
    walk(tree);
    return paths;
  }, [tree]);

  const anyExpanded = allFolderPaths.some((p) => !collapsedFolders[p]);

  const toggleAll = () => {
    if (anyExpanded) {
      const next: Record<string, boolean> = {};
      for (const p of allFolderPaths) next[p] = true;
      setCollapsedFolders(next);
    } else {
      setCollapsedFolders({});
    }
  };

  const toggleFolder = (folderPath: string) => {
    setCollapsedFolders((prev) => ({
      ...prev,
      [folderPath]: !prev[folderPath],
    }));
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim().replace(/^\/+/, '');
    if (!cleaned || !onCreateFile) return;
    onCreateFile(cleaned);
    setNewFilePath('');
    setCreatingFile(false);
  };

  const forceExpand = effectiveQuery.trim().length > 0;

  const renderNodes = (nodes: TreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      if (node.kind === 'folder') {
        const isCollapsed = forceExpand ? false : Boolean(collapsedFolders[node.path]);
        return (
          <div key={`folder:${node.path}`} role="treeitem" aria-expanded={!isCollapsed}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="w-full pr-2 py-1 rounded-md flex items-center gap-1.5 text-left text-[12px] text-zinc-700 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/50 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              title={node.path}
            >
              {isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-70" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
              )}
              {isCollapsed ? (
                <Folder className="w-3.5 h-3.5 text-amber-500/80 shrink-0" />
              ) : (
                <FolderOpen className="w-3.5 h-3.5 text-amber-500/90 shrink-0" />
              )}
              <span className="truncate flex-1 font-medium font-mono-dev text-[11.5px]">
                {node.name}
              </span>
              {node.dirtyCount > 0 && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Contains edited files" />
              )}
              {node.findingCount > 0 && (
                <span className="text-[10px] tabular-nums px-1.5 py-0.2 rounded bg-zinc-200/80 dark:bg-[#171B22] text-zinc-700 dark:text-[#9BA4B0] shrink-0">
                  {node.findingCount}
                </span>
              )}
            </button>
            {!isCollapsed && <div>{renderNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const active = node.path === activeFilePath;
      const isDirty = Boolean(node.file.changed || dirtyPaths?.has(node.path));

      return (
        <div
          key={`file:${node.path}`}
          role="treeitem"
          aria-selected={active}
          className={`group flex items-center gap-0.5 rounded-md transition-colors ${
            active
              ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8] font-medium'
              : 'text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/40 dark:hover:bg-[#171B22]/60'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelectFile(node.path)}
            style={{ paddingLeft: `${22 + depth * 12}px` }}
            title={node.path}
            className="flex-1 min-w-0 pr-1 py-1.5 flex items-center gap-2 text-left text-[12px] cursor-pointer"
          >
            {renderLanguageIcon(node.file.language)}
            <span className="truncate flex-1 font-mono-dev text-[11.5px]">{node.name}</span>
            {isDirty && (
              <span
                title="Modified in workspace"
                className="text-[9.5px] font-mono-dev font-semibold text-amber-600 dark:text-amber-300 shrink-0"
              >
                M
              </span>
            )}
            {node.findingCount > 0 && (
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className={`w-1.5 h-1.5 rounded-full ${getSeverityDotClass(node.maxSeverity)}`} />
                <span className="text-[10px] tabular-nums text-zinc-500 dark:text-[#9BA4B0]">
                  {node.findingCount}
                </span>
              </span>
            )}
          </button>
          {isDirty && onResetFile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onResetFile(node.path);
              }}
              title={`Revert ${node.name}`}
              aria-label={`Revert ${node.name}`}
              className="p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 text-zinc-400 hover:text-amber-500 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-2.5 h-2.5" />
            </button>
          )}
          {removeHandler && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeHandler(node.path);
              }}
              title={`Remove ${node.name} from workspace`}
              aria-label={`Delete ${node.name}`}
              className="p-1 mr-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-zinc-200/80 dark:hover:bg-white/[0.08] transition-opacity cursor-pointer shrink-0"
            >
              {onDeleteFile ? <Trash2 className="w-2.5 h-2.5" /> : <X className="w-3 h-3" />}
            </button>
          )}
        </div>
      );
    });
  };

  return (
    <div className="space-y-1.5">
      {(!compact && (query === undefined || onCreateFile)) && (
        <div className="flex items-center gap-1.5 px-0.5">
          {query === undefined && (
            <div className="relative flex-1">
              <Search className="w-3 h-3 text-zinc-400 dark:text-[#9BA4B0] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={internalFilter}
                onChange={(e) => setInternalFilter(e.target.value)}
                placeholder="Filter files..."
                aria-label="Filter project files"
                className="w-full pl-6 pr-2 py-1 rounded-md border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#0B0D10] text-[11px] text-zinc-800 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#9BA4B0]/70 focus:outline-none focus:border-sky-500/60"
              />
            </div>
          )}
          {allFolderPaths.length > 0 && (
            <button
              type="button"
              onClick={toggleAll}
              title={anyExpanded ? 'Collapse all folders' : 'Expand all folders'}
              aria-label={anyExpanded ? 'Collapse all folders' : 'Expand all folders'}
              className="p-1.5 rounded-md border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#0B0D10] text-zinc-500 dark:text-[#9BA4B0] hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
            >
              <ChevronsUpDown className="w-3 h-3" />
            </button>
          )}
          {onCreateFile && (
            <button
              type="button"
              onClick={() => setCreatingFile((p) => !p)}
              className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
            >
              <FilePlus className="w-3 h-3" />
              <span>New file</span>
            </button>
          )}
        </div>
      )}

      {creatingFile && (
        <form onSubmit={handleCreateSubmit} className="px-1 pb-1 flex gap-1">
          <input
            type="text"
            value={newFilePath}
            onChange={(e) => setNewFilePath(e.target.value)}
            placeholder="src/helper.ts"
            autoFocus
            className="flex-1 min-w-0 rounded-md border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#222226] px-2 py-0.5 text-[11px] font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none"
          />
          <button
            type="submit"
            className="px-2 py-0.5 rounded-md bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-[10.5px] font-medium cursor-pointer"
          >
            Add
          </button>
        </form>
      )}

      {files.length === 0 ? (
        <p className="px-2 py-2 text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
          No project files loaded yet.
        </p>
      ) : (
        <div role="tree" aria-label="Workspace directory tree" className="space-y-0.5 max-h-64 overflow-y-auto pr-0.5">
          {tree.length > 0 ? (
            renderNodes(tree)
          ) : (
            <p className="px-2 py-1.5 text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
              No matching files
            </p>
          )}
        </div>
      )}
    </div>
  );
};
