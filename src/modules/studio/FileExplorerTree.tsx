import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus,
  Folder,
  FolderOpen,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { CodeProjectFile, CodeReviewReport } from '../../types/contracts';

interface TreeFolderNode {
  kind: 'folder';
  name: string;
  path: string;
  children: TreeNode[];
  issueCount: number;
  dirtyCount: number;
}

interface TreeFileNode {
  kind: 'file';
  name: string;
  path: string;
  file: CodeProjectFile;
  issueCount: number;
}

type TreeNode = TreeFolderNode | TreeFileNode;

interface FileExplorerTreeProps {
  files: CodeProjectFile[];
  activeFilePath: string | null;
  report: CodeReviewReport | null;
  query: string;
  dirtyPaths?: Set<string>;
  onSelectFile: (path: string) => void;
  onCreateFile?: (path: string) => void;
  onDeleteFile?: (path: string) => void;
  onResetFile?: (path: string) => void;
}

function buildDirectoryTree(
  files: CodeProjectFile[],
  report: CodeReviewReport | null,
  dirtyPaths?: Set<string>,
): TreeFolderNode {
  const root: TreeFolderNode = {
    kind: 'folder',
    name: '',
    path: '',
    children: [],
    issueCount: 0,
    dirtyCount: 0,
  };

  const issuesByPath = new Map<string, number>();
  for (const finding of report?.findings || []) {
    issuesByPath.set(finding.filePath, (issuesByPath.get(finding.filePath) || 0) + 1);
  }

  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    let current = root;
    const issueCount = issuesByPath.get(file.path) || 0;
    const isDirty = Boolean(file.changed || dirtyPaths?.has(file.path));

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const subPath = parts.slice(0, i + 1).join('/');
      if (i === parts.length - 1) {
        current.children.push({
          kind: 'file',
          name: part,
          path: file.path,
          file,
          issueCount,
        });
      } else {
        let nextFolder = current.children.find(
          (c): c is TreeFolderNode => c.kind === 'folder' && c.name === part,
        );
        if (!nextFolder) {
          nextFolder = {
            kind: 'folder',
            name: part,
            path: subPath,
            children: [],
            issueCount: 0,
            dirtyCount: 0,
          };
          current.children.push(nextFolder);
        }
        nextFolder.issueCount += issueCount;
        if (isDirty) nextFolder.dirtyCount += 1;
        current = nextFolder;
      }
    }
  }

  const sortTree = (folder: TreeFolderNode) => {
    folder.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const child of folder.children) {
      if (child.kind === 'folder') sortTree(child);
    }
  };
  sortTree(root);
  return root;
}

export const FileExplorerTree: React.FC<FileExplorerTreeProps> = ({
  files,
  activeFilePath,
  report,
  query,
  dirtyPaths,
  onSelectFile,
  onCreateFile,
  onDeleteFile,
  onResetFile,
}) => {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, query]);

  const tree = useMemo(
    () => buildDirectoryTree(filteredFiles, report, dirtyPaths),
    [filteredFiles, report, dirtyPaths],
  );

  const toggleFolder = (folderPath: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim().replace(/^\/+/, '');
    if (!cleaned || !onCreateFile) return;
    onCreateFile(cleaned);
    setNewFilePath('');
    setCreatingFile(false);
  };

  const forceExpand = query.trim().length > 0;

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    if (node.kind === 'folder') {
      const isExpanded = forceExpand || !collapsed.has(node.path);
      return (
        <div key={`dir:${node.path}`} role="treeitem" aria-expanded={isExpanded}>
          <button
            type="button"
            onClick={() => toggleFolder(node.path)}
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            className="w-full flex items-center justify-between gap-1.5 pr-2 py-1 rounded-lg text-[11.5px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/50 dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1 min-w-0">
              {isExpanded ? (
                <ChevronDown className="w-3 h-3 shrink-0 opacity-60" />
              ) : (
                <ChevronRight className="w-3 h-3 shrink-0 opacity-60" />
              )}
              {isExpanded ? (
                <FolderOpen className="w-3.5 h-3.5 shrink-0 text-amber-500/80" />
              ) : (
                <Folder className="w-3.5 h-3.5 shrink-0 text-amber-500/80" />
              )}
              <span className="truncate font-mono-dev">{node.name}</span>
            </span>
            <span className="flex items-center gap-1 shrink-0">
              {node.dirtyCount > 0 && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Contains edited files" />
              )}
              {node.issueCount > 0 && (
                <span className="text-[9.5px] font-mono-dev px-1 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 tabular-nums">
                  {node.issueCount}
                </span>
              )}
            </span>
          </button>
          {isExpanded && <div>{node.children.map((c) => renderNode(c, depth + 1))}</div>}
        </div>
      );
    }

    const selected = node.path === activeFilePath;
    const isDirty = Boolean(node.file.changed || dirtyPaths?.has(node.path));

    return (
      <div
        key={`file:${node.path}`}
        role="treeitem"
        aria-selected={selected}
        style={{ paddingLeft: `${18 + depth * 12}px` }}
        className={`group flex items-center justify-between gap-1 pr-1.5 py-1 rounded-lg text-[11.5px] transition-colors ${
          selected
            ? 'bg-zinc-200/85 dark:bg-white/[0.11] text-zinc-950 dark:text-white font-medium'
            : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/50 dark:hover:bg-white/[0.05]'
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectFile(node.path)}
          title={node.path}
          className="flex-1 flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
        >
          <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-65" />
          <span className="truncate font-mono-dev">{node.name}</span>
        </button>

        <span className="flex items-center gap-1 shrink-0">
          {isDirty && (
            <span
              className="text-[9.5px] font-mono-dev font-semibold text-amber-600 dark:text-amber-300"
              title="Modified in workspace"
            >
              M
            </span>
          )}
          {node.issueCount > 0 && (
            <span className="text-[9.5px] font-mono-dev px-1 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 tabular-nums">
              {node.issueCount}
            </span>
          )}
          {isDirty && onResetFile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onResetFile(node.path);
              }}
              title="Revert file changes"
              aria-label={`Revert ${node.name}`}
              className="hidden group-hover:inline-flex p-0.5 rounded text-zinc-400 hover:text-amber-500 cursor-pointer"
            >
              <RotateCcw className="w-2.5 h-2.5" />
            </button>
          )}
          {onDeleteFile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDeleteFile(node.path);
              }}
              title="Delete file from workspace"
              aria-label={`Delete ${node.name}`}
              className="hidden group-hover:inline-flex p-0.5 rounded text-zinc-400 hover:text-rose-500 cursor-pointer"
            >
              <Trash2 className="w-2.5 h-2.5" />
            </button>
          )}
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-1">
      {onCreateFile && (
        <div className="px-1 flex items-center justify-end">
          <button
            type="button"
            onClick={() => setCreatingFile((p) => !p)}
            className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <FilePlus className="w-3 h-3" />
            <span>New file</span>
          </button>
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

      <div role="tree" aria-label="Workspace directory tree" className="space-y-0.5">
        {tree.children.length === 0 ? (
          <p className="px-2.5 py-1.5 text-[11.5px] text-zinc-400 dark:text-zinc-500">
            No matching files
          </p>
        ) : (
          tree.children.map((node) => renderNode(node, 0))
        )}
      </div>
    </div>
  );
};
