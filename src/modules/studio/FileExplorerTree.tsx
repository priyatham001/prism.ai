import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Database,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Search,
  Terminal,
  ChevronsUpDown,
  X,
} from 'lucide-react';
import type { CodeFinding, CodeFindingSeverity, CodeProjectFile } from '../../types/contracts';

interface TreeFolderNode {
  kind: 'folder';
  name: string;
  path: string;
  children: TreeNode[];
  findingCount: number;
  maxSeverity: CodeFindingSeverity | null;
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
    };
    folderMap.set(folderPath, node);
    parentChildren.push(node);
    return node;
  };

  for (const file of files) {
    const clean = file.path.replace(/^\/+/, '');
    const parts = clean.split('/').filter(Boolean);
    const stat = fileStats.get(file.path) || { count: 0, maxSeverity: null };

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
  findings: CodeFinding[];
  onSelectFile: (path: string) => void;
  onRemoveFile?: (path: string) => void;
  compact?: boolean;
  maxHeightClass?: string;
}

interface FlatTreeRow {
  key: string;
  depth: number;
  node: TreeNode;
}

const VIRTUAL_ROW_HEIGHT = 28;
const VIRTUAL_THRESHOLD = 80;
const VIRTUAL_OVERSCAN = 8;

export const FileExplorerTree: React.FC<FileExplorerTreeProps> = ({
  files,
  activeFilePath,
  findings,
  onSelectFile,
  onRemoveFile,
  compact = false,
  maxHeightClass = 'max-h-64',
}) => {
  const [filter, setFilter] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(320);

  const filteredFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, filter]);

  const tree = useMemo(() => buildTree(filteredFiles, findings), [filteredFiles, findings]);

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

  const flatRows = useMemo(() => {
    const rows: FlatTreeRow[] = [];
    const flatten = (nodes: TreeNode[], depth: number) => {
      for (const node of nodes) {
        if (node.kind === 'folder') {
          rows.push({ key: `folder:${node.path}`, depth, node });
          const isCollapsed = filter.trim() ? false : Boolean(collapsedFolders[node.path]);
          if (!isCollapsed) {
            flatten(node.children, depth + 1);
          }
        } else {
          rows.push({ key: `file:${node.path}`, depth, node });
        }
      }
    };
    flatten(tree, 0);
    return rows;
  }, [collapsedFolders, filter, tree]);

  const useVirtualization = flatRows.length > VIRTUAL_THRESHOLD;
  const startRow = useVirtualization
    ? Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN)
    : 0;
  const visibleRowCount = useVirtualization
    ? Math.ceil(Math.max(180, viewportHeight) / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2
    : flatRows.length;
  const endRow = useVirtualization
    ? Math.min(flatRows.length, startRow + visibleRowCount)
    : flatRows.length;
  const displayedRows = flatRows.slice(startRow, endRow);
  const topPad = startRow * VIRTUAL_ROW_HEIGHT;
  const bottomPad = useVirtualization
    ? Math.max(0, (flatRows.length - endRow) * VIRTUAL_ROW_HEIGHT)
    : 0;

  const renderSingleRow = (row: FlatTreeRow) => {
    const { node, depth } = row;
    if (node.kind === 'folder') {
      const isCollapsed = filter.trim() ? false : Boolean(collapsedFolders[node.path]);
      return (
        <button
          key={row.key}
          type="button"
          onClick={() => toggleFolder(node.path)}
          style={{ paddingLeft: `${8 + depth * 12}px`, height: `${VIRTUAL_ROW_HEIGHT}px` }}
          className="w-full pr-2 rounded-md flex items-center gap-1.5 text-left text-[12px] text-zinc-700 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/50 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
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
          <span className="truncate flex-1 font-medium">{node.name}</span>
          {node.findingCount > 0 && (
            <span className="text-[10px] tabular-nums px-1.5 py-0.2 rounded bg-zinc-200/80 dark:bg-[#171B22] text-zinc-700 dark:text-[#9BA4B0] shrink-0">
              {node.findingCount}
            </span>
          )}
        </button>
      );
    }

    const active = node.path === activeFilePath;
    return (
      <div
        key={row.key}
        style={{ height: `${VIRTUAL_ROW_HEIGHT}px` }}
        className={`group flex items-center gap-0.5 rounded-md transition-all duration-150 ${
          active
            ? 'bg-cyan-500/12 dark:bg-cyan-500/16 text-zinc-950 dark:text-[#F4F6F8] font-medium ring-1 ring-inset ring-cyan-500/30'
            : 'text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/45 dark:hover:bg-[#171B22]/75'
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectFile(node.path)}
          style={{ paddingLeft: `${22 + depth * 12}px` }}
          title={node.path}
          className="flex-1 min-w-0 pr-1 h-full flex items-center gap-2 text-left text-[12px] cursor-pointer"
        >
          {renderLanguageIcon(node.file.language)}
          <span className="truncate flex-1 font-mono-dev text-[11.5px]">{node.name}</span>
          {node.file.changed && (
            <span
              title="Modified in workspace"
              className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
            />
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
        {onRemoveFile && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemoveFile(node.path);
            }}
            title={`Remove ${node.name} from workspace`}
            aria-label={`Remove ${node.name}`}
            className="p-1 mr-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-zinc-200/80 dark:hover:bg-white/[0.08] transition-opacity cursor-pointer shrink-0"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>
    );
  };

  if (files.length === 0) {
    return (
      <p className="px-2 py-2 text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
        No project files loaded yet.
      </p>
    );
  }

  return (
    <div className="space-y-1.5 flex flex-col min-h-0">
      {!compact && (
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="relative flex-1">
            <Search className="w-3 h-3 text-zinc-400 dark:text-[#9BA4B0] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setScrollTop(0);
              }}
              placeholder="Filter files..."
              aria-label="Filter project files"
              className="w-full pl-6 pr-2 py-1 rounded-md border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#0B0D10] text-[11px] text-zinc-800 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#9BA4B0]/70 focus:outline-none focus:border-sky-500/60"
            />
          </div>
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
        </div>
      )}

      <div
        onScroll={(e) => {
          const el = e.currentTarget;
          if (useVirtualization) {
            setScrollTop(el.scrollTop);
            if (el.clientHeight && el.clientHeight !== viewportHeight) {
              setViewportHeight(el.clientHeight);
            }
          }
        }}
        className={`${maxHeightClass} overflow-y-auto pr-0.5`}
      >
        {flatRows.length > 0 ? (
          <div>
            {topPad > 0 && <div style={{ height: `${topPad}px` }} />}
            {displayedRows.map(renderSingleRow)}
            {bottomPad > 0 && <div style={{ height: `${bottomPad}px` }} />}
          </div>
        ) : (
          <p className="px-2 py-1.5 text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
            No files match &quot;{filter}&quot;
          </p>
        )}
      </div>
    </div>
  );
};
