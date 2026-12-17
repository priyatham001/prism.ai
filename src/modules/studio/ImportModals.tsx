import React, { useState } from 'react';
import { unzipSync } from 'fflate';
import {
  FileCode2,
  FolderKanban,
  GitBranch,
  GitPullRequest,
  Loader2,
  X,
} from 'lucide-react';
import type { CodeProjectFile, PrismProject } from '../../types/contracts';

const ALLOWED_TEXT_CODE_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|h|cpp|cc|cxx|hpp|hh|rb|php|sql|json|yaml|yml|html|htm|css|scss|sh|env\.example|toml|txt|md)$/i;
const IGNORED_PATH_RE =
  /(^|\/)(node_modules|dist|build|\.git|\.next|__pycache__|vendor|\.venv)(\/|$)/i;

const MAX_IMPORT_FILES = 60;
const MAX_SINGLE_FILE_BYTES = 90_000;
const MAX_TOTAL_IMPORT_BYTES = 1_500_000;

export function inferClientLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.cxx') || lower.endsWith('.hpp') || lower.endsWith('.hh')) return 'cpp';
  if (lower.endsWith('.c') || lower.endsWith('.h')) return 'c';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'bash';
  if (lower.endsWith('.md')) return 'markdown';
  return 'text';
}

function isAcceptedSourcePath(cleanPath: string): boolean {
  if (!cleanPath || cleanPath.includes('..') || IGNORED_PATH_RE.test(cleanPath)) return false;
  const base = cleanPath.split('/').pop()?.toLowerCase() || '';
  if (
    base === 'package-lock.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    base.endsWith('.min.js') ||
    base.endsWith('.min.css') ||
    base.endsWith('.map')
  ) {
    return false;
  }
  return ALLOWED_TEXT_CODE_RE.test(base) || base === 'dockerfile' || base === 'requirements.txt';
}

export async function extractFilesFromZip(file: File): Promise<CodeProjectFile[]> {
  if (file.size > 15_000_000) {
    throw new Error('ZIP archive exceeds 15MB limit. Exclude node_modules/ or build folders first.');
  }
  const buffer = new Uint8Array(await file.arrayBuffer());
  const unzipped = unzipSync(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const extracted: CodeProjectFile[] = [];
  let totalBytes = 0;

  for (const [rawPath, bytes] of Object.entries(unzipped)) {
    if (rawPath.endsWith('/')) continue;
    const cleanPath = rawPath.replace(/^\/+/, '').replace(/\\/g, '/');
    if (!isAcceptedSourcePath(cleanPath)) continue;
    if (bytes.byteLength > MAX_SINGLE_FILE_BYTES) continue;

    // Skip binary payloads with null bytes
    let hasNull = false;
    const checkLen = Math.min(bytes.byteLength, 512);
    for (let i = 0; i < checkLen; i += 1) {
      if (bytes[i] === 0) {
        hasNull = true;
        break;
      }
    }
    if (hasNull) continue;

    const text = decoder.decode(bytes);
    if (totalBytes + text.length > MAX_TOTAL_IMPORT_BYTES) break;
    totalBytes += text.length;

    extracted.push({
      path: cleanPath,
      name: cleanPath.split('/').pop() || cleanPath,
      content: text,
      language: inferClientLanguage(cleanPath),
      size: text.length,
      changed: true,
    });
    if (extracted.length >= MAX_IMPORT_FILES) break;
  }

  if (extracted.length === 0) {
    throw new Error('No supported source code files were found inside this ZIP archive.');
  }
  return extracted;
}

export async function readUploadedSourceFiles(files: File[]): Promise<CodeProjectFile[]> {
  const result: CodeProjectFile[] = [];
  let totalBytes = 0;

  for (const file of files) {
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const cleanPath = rawRel.replace(/^\/+/, '').replace(/\\/g, '/');
    if (!isAcceptedSourcePath(cleanPath)) continue;
    if (file.size > MAX_SINGLE_FILE_BYTES) continue;
    const text = await file.text();
    if (text.includes('\u0000')) continue;
    if (totalBytes + text.length > MAX_TOTAL_IMPORT_BYTES) break;
    totalBytes += text.length;

    result.push({
      path: cleanPath,
      name: cleanPath.split('/').pop() || cleanPath,
      content: text,
      language: inferClientLanguage(cleanPath),
      size: text.length,
      changed: true,
    });
    if (result.length >= MAX_IMPORT_FILES) break;
  }

  if (result.length === 0) {
    throw new Error('Selected files were either binary, too large, or unsupported.');
  }
  return result;
}

interface ImportGitHubModalProps {
  open: boolean;
  defaultPullMode?: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    repository: string;
    branch?: string;
    pullNumber?: number;
    token?: string;
  }) => void;
}

export const ImportGitHubModal: React.FC<ImportGitHubModalProps> = ({
  open,
  defaultPullMode = false,
  loading,
  error,
  onClose,
  onSubmit,
}) => {
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('');
  const [pullNumber, setPullNumber] = useState('');
  const [token, setToken] = useState('');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {defaultPullMode ? (
              <GitPullRequest className="w-4 h-4 text-sky-500" />
            ) : (
              <GitBranch className="w-4 h-4 text-sky-500" />
            )}
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
              {defaultPullMode ? 'Import GitHub Pull Request' : 'Import from GitHub'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const prNum = pullNumber.trim() ? Number(pullNumber.trim()) : undefined;
            onSubmit({
              repository: repository.trim(),
              branch: branch.trim() || undefined,
              pullNumber: prNum && Number.isInteger(prNum) ? prNum : undefined,
              token: token.trim() || undefined,
            });
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Repository URL or owner/repo
            </label>
            <input
              type="text"
              required
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              placeholder="https://github.com/owner/repo or owner/repo"
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                Branch (optional)
              </label>
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                PR # (optional)
              </label>
              <input
                type="number"
                min={1}
                value={pullNumber}
                onChange={(e) => setPullNumber(e.target.value)}
                placeholder="e.g. 42"
                className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Read-only token (optional, for private repos)
            </label>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="ghp_... (never stored)"
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
            />
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !repository.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{loading ? 'Importing...' : 'Import & Inspect'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface PasteCodeModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (file: CodeProjectFile) => void;
}

export const PasteCodeModal: React.FC<PasteCodeModalProps> = ({ open, onClose, onSubmit }) => {
  const [filePath, setFilePath] = useState('src/snippet.ts');
  const [content, setContent] = useState('');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">Paste Code</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!content.trim()) return;
            const clean = filePath.trim().replace(/^\/+/, '') || 'snippet.ts';
            onSubmit({
              path: clean,
              name: clean.split('/').pop() || clean,
              content,
              language: inferClientLanguage(clean),
              size: content.length,
              changed: true,
            });
            setContent('');
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              File path / name
            </label>
            <input
              type="text"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="src/authHandler.ts"
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 font-mono-dev text-xs text-zinc-900 dark:text-white focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Source code
            </label>
            <textarea
              rows={10}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Paste TypeScript, JavaScript, Python, SQL, or configuration code..."
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 font-mono-dev text-xs text-zinc-900 dark:text-white focus:outline-none resize-y"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!content.trim()}
              className="px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              Add to Workspace
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface ImportDiffModalProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onParseDiff: (diffText: string) => void;
  onSwitchToGitHubPr: () => void;
}

export const ImportDiffModal: React.FC<ImportDiffModalProps> = ({
  open,
  loading,
  error,
  onClose,
  onParseDiff,
  onSwitchToGitHubPr,
}) => {
  const [diffText, setDiffText] = useState('');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitPullRequest className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
              Import Pull Request or Code Diff
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#141416] px-3 py-2.5 text-xs">
          <span className="text-zinc-600 dark:text-zinc-300">
            Have a GitHub Pull Request URL or number?
          </span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onSwitchToGitHubPr();
            }}
            className="font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
          >
            Import GitHub PR
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onParseDiff(diffText);
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Paste unified git diff / patch
            </label>
            <textarea
              rows={9}
              required
              value={diffText}
              onChange={(e) => setDiffText(e.target.value)}
              placeholder={'diff --git a/src/api.ts b/src/api.ts\n--- a/src/api.ts\n+++ b/src/api.ts\n@@ -10,2 +10,3 @@\n+ const query = `SELECT * FROM users WHERE id = ${req.query.id}`;'}
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 font-mono-dev text-xs text-zinc-900 dark:text-white focus:outline-none resize-y"
            />
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !diffText.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Load Changed Files</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface OpenProjectModalProps {
  open: boolean;
  projects: PrismProject[];
  onClose: () => void;
  onSelectProject: (project: PrismProject) => void;
}

export const OpenProjectModal: React.FC<OpenProjectModalProps> = ({
  open,
  projects,
  onClose,
  onSelectProject,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderKanban className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
              Open Existing Project
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {projects.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4 text-center">
            No saved projects yet. Create one in Projects or import a repository first.
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto space-y-1.5">
            {projects.map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => {
                  onSelectProject(proj);
                  onClose();
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <p className="text-xs font-semibold text-zinc-900 dark:text-white truncate">
                  {proj.name}
                </p>
                {proj.description && (
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                    {proj.description}
                  </p>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
