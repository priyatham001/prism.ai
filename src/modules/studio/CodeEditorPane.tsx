import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Eye,
  FileCode2,
  FilePlus2,
  FolderGit2,
  FolderKanban,
  GitBranch,
  GitPullRequest,
  Loader2,
  MessageSquareCode,
  Play,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CodeFinding,
  CodeFindingAgent,
  CodeFindingSeverity,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewReport,
  GitHubImportMetadata,
} from '../../types/contracts';
import { CodeEditorCanvas, FixDiffPreviewCard } from './codeSyntax';
import { LivePreviewPane } from '../preview/LivePreviewPane';

export type ImportMenuAction =
  | 'github'
  | 'zip'
  | 'files'
  | 'paste'
  | 'diff'
  | 'project';

interface CodeEditorPaneProps {
  sourceLabel: string;
  githubMeta: GitHubImportMetadata | null;
  files: CodeProjectFile[];
  openTabs: string[];
  activeFilePath: string | null;
  highlightLine: number | null;
  selectedFinding: CodeFinding | null;
  report: CodeReviewReport | null;
  analyzing: boolean;
  analysisError: string | null;
  fixPreview: CodeFixSuggestion | null;
  generatingFixId: string | null;
  fixError: string | null;
  unsavedPaths?: Set<string>;
  autoSaveEnabled?: boolean;
  savingWorkspace?: boolean;
  saveError?: string | null;
  lastSavedAt?: string | null;
  onSaveWorkspace?: () => void;
  onToggleAutoSave?: () => void;
  onOpenGitSync?: () => void;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onUpdateFileContent: (path: string, nextContent: string) => void;
  onTriggerImport: (action: ImportMenuAction) => void;
  onRunCodeReview: () => void;
  onSelectFinding: (finding: CodeFinding) => void;
  onRequestFix: (finding: CodeFinding) => void;
  onConfirmApplyFix: (fix: CodeFixSuggestion) => void;
  onDiscardFix: () => void;
  onAskAiAboutFinding: (finding: CodeFinding) => void;
}

const SEVERITY_PILL: Record<CodeFindingSeverity, string> = {
  critical: 'text-rose-600 dark:text-rose-400 bg-rose-500/12 border-rose-500/25',
  high: 'text-orange-600 dark:text-orange-400 bg-orange-500/12 border-orange-500/25',
  medium: 'text-amber-700 dark:text-amber-300 bg-amber-500/12 border-amber-500/25',
  low: 'text-sky-600 dark:text-sky-300 bg-sky-500/12 border-sky-500/25',
};

const AGENT_TABS: Array<{ id: 'all' | CodeFindingAgent; label: string }> = [
  { id: 'all', label: 'Consolidated' },
  { id: 'security', label: 'Security' },
  { id: 'performance', label: 'Performance' },
  { id: 'quality', label: 'Code Quality' },
  { id: 'dependencies', label: 'Dependencies (OSV)' },
];

export const CodeEditorPane: React.FC<CodeEditorPaneProps> = ({
  sourceLabel,
  githubMeta,
  files,
  openTabs,
  activeFilePath,
  highlightLine,
  selectedFinding,
  report,
  analyzing,
  analysisError,
  fixPreview,
  generatingFixId,
  fixError,
  unsavedPaths,
  autoSaveEnabled = true,
  savingWorkspace = false,
  saveError = null,
  lastSavedAt = null,
  onSaveWorkspace,
  onToggleAutoSave,
  onOpenGitSync,
  onSelectTab,
  onCloseTab,
  onUpdateFileContent,
  onTriggerImport,
  onRunCodeReview,
  onSelectFinding,
  onRequestFix,
  onConfirmApplyFix,
  onDiscardFix,
  onAskAiAboutFinding,
}) => {
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(true);
  const [agentFilter, setAgentFilter] = useState<'all' | CodeFindingAgent>('all');
  const plusMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [plusMenuOpen]);

  useEffect(() => {
    if (report) setAnalysisOpen(true);
  }, [report?.scanId]);

  const activeFile = files.find((f) => f.path === activeFilePath) || null;
  const visibleFindings = (report?.findings || []).filter((f) =>
    agentFilter === 'all' ? true : f.agent === agentFilter,
  );

  const importActions: Array<{
    id: ImportMenuAction;
    label: string;
    subtitle: string;
    Icon: React.FC<{ className?: string }>;
  }> = [
    {
      id: 'github',
      label: 'Import from GitHub',
      subtitle: 'Public or token-authorized repo URL',
      Icon: FolderGit2,
    },
    {
      id: 'zip',
      label: 'Upload project ZIP',
      subtitle: 'Extract source tree locally in browser',
      Icon: Archive,
    },
    {
      id: 'files',
      label: 'Upload individual files',
      subtitle: 'Select one or multiple code files',
      Icon: Upload,
    },
    {
      id: 'paste',
      label: 'Paste code',
      subtitle: 'Create an inspectable snippet file',
      Icon: ClipboardPaste,
    },
    {
      id: 'diff',
      label: 'Import pull request or code diff',
      subtitle: 'Review GitHub PRs or unified patches',
      Icon: GitPullRequest,
    },
    {
      id: 'project',
      label: 'Open existing project',
      subtitle: 'Load from your PRISM Projects list',
      Icon: FolderKanban,
    },
  ];

  return (
    <section
      aria-label="Code Workspace"
      className="flex flex-col h-full min-h-0 bg-white dark:bg-[#161618]"
    >
      {/* Top Studio Action Bar */}
      <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/90 dark:bg-[#1b1b1e] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* Required (+) Import Action Menu */}
          <div className="relative" ref={plusMenuRef}>
            <button
              type="button"
              onClick={() => setPlusMenuOpen((prev) => !prev)}
              aria-expanded={plusMenuOpen}
              aria-label="Import code menu"
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#242428] hover:bg-zinc-100 dark:hover:bg-white/[0.1] text-xs font-medium text-zinc-900 dark:text-white transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Code</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-60" />
            </button>

            {plusMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-10 z-50 w-72 rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#222226] shadow-2xl p-1.5 space-y-0.5"
              >
                {importActions.map(({ id, label, subtitle, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      onTriggerImport(id);
                    }}
                    className="w-full flex items-start gap-2.5 px-3 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-left transition-colors cursor-pointer"
                  >
                    <Icon className="w-4 h-4 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-zinc-900 dark:text-white">{label}</p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                        {subtitle}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="min-w-0 px-1">
            <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-100 truncate">
              {sourceLabel || 'No project loaded'}
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
              {files.length > 0
                ? `${files.length} files${githubMeta ? ` · ${githubMeta.branch}${githubMeta.commitSha ? ` @ ${githubMeta.commitSha.slice(0, 7)}` : ''}` : ''}${lastSavedAt ? ' · Saved' : ''}`
                : 'Import a repository, ZIP, diff, or paste code'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {report && (
            <div className="hidden xl:flex items-center gap-1.5 text-[11px] tabular-nums">
              {report.summaryCounts.critical > 0 && (
                <span className="px-2 py-0.5 rounded border border-rose-500/30 bg-rose-500/12 text-rose-600 dark:text-rose-400 font-medium">
                  {report.summaryCounts.critical} Critical
                </span>
              )}
              {report.summaryCounts.high > 0 && (
                <span className="px-2 py-0.5 rounded border border-orange-500/30 bg-orange-500/12 text-orange-600 dark:text-orange-400 font-medium">
                  {report.summaryCounts.high} High
                </span>
              )}
              <span className="px-2 py-0.5 rounded border border-zinc-200 dark:border-white/[0.1] text-zinc-600 dark:text-zinc-300">
                {report.findings.length} Total
              </span>
            </div>
          )}

          {files.length > 0 && onToggleAutoSave && (
            <button
              type="button"
              onClick={onToggleAutoSave}
              title="Toggle automatic saving of workspace edits"
              className={`hidden md:inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-xl border text-[11px] font-medium transition-colors cursor-pointer ${
                autoSaveEnabled
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-200 dark:border-white/[0.12] text-zinc-600 dark:text-zinc-300'
              }`}
            >
              <span>Auto-save {autoSaveEnabled ? 'On' : 'Off'}</span>
            </button>
          )}

          {files.length > 0 && onSaveWorkspace && (
            <button
              type="button"
              onClick={onSaveWorkspace}
              disabled={savingWorkspace || !(unsavedPaths && unsavedPaths.size > 0)}
              aria-label="Save workspace changes"
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-[11px] font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer"
            >
              {savingWorkspace ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>
                {savingWorkspace
                  ? 'Saving...'
                  : unsavedPaths && unsavedPaths.size > 0
                    ? `Save (${unsavedPaths.size})`
                    : 'Saved'}
              </span>
            </button>
          )}

          {files.length > 0 && (
            <button
              type="button"
              onClick={() => setShowPreview((p) => !p)}
              aria-pressed={showPreview}
              aria-label="Toggle isolated live preview"
              className={`inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-xl border text-[11px] font-medium transition-colors cursor-pointer ${
                showPreview
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'border-zinc-200 dark:border-white/[0.12] text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>
          )}

          {files.length > 0 && onOpenGitSync && (
            <button
              type="button"
              onClick={onOpenGitSync}
              aria-label="Open Git Diff and Pull Request Sync"
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-[11px] font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Git</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRunCodeReview}
            disabled={analyzing || files.length === 0}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer"
          >
            {analyzing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>{analyzing ? 'Scanning...' : 'Run Code Review'}</span>
          </button>
        </div>
      </div>

      {/* File Tabs */}
      {openTabs.length > 0 && (
        <div
          role="tablist"
          aria-label="Open files"
          className="flex items-center gap-0.5 overflow-x-auto border-b border-zinc-200/80 dark:border-white/[0.06] bg-zinc-100/70 dark:bg-[#19191c] px-2 pt-1.5 shrink-0"
        >
          {openTabs.map((tabPath) => {
            const tabFile = files.find((f) => f.path === tabPath);
            if (!tabFile) return null;
            const active = tabPath === activeFilePath;
            const isUnsaved = Boolean(unsavedPaths?.has(tabPath));
            const issueCount =
              report?.findings.filter((f) => f.filePath === tabPath).length || 0;

            return (
              <div
                key={tabPath}
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(tabPath)}
                className={`group flex items-center gap-1.5 px-3 py-1.5 rounded-t-lg text-xs cursor-pointer border-x border-t transition-colors shrink-0 max-w-[200px] ${
                  active
                    ? 'bg-white dark:bg-[#141416] border-zinc-200/80 dark:border-white/[0.08] text-zinc-950 dark:text-white font-medium'
                    : 'bg-transparent border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                <span className="truncate">{tabFile.name}</span>
                {isUnsaved && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-sky-500 shrink-0"
                    title="Unsaved changes"
                  />
                )}
                {issueCount > 0 && (
                  <span className="text-[10px] font-mono-dev px-1 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 tabular-nums">
                    {issueCount}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tabPath);
                  }}
                  aria-label={`Close ${tabFile.name}`}
                  className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.12] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {saveError && (
        <div className="px-3.5 py-2 border-b border-rose-500/25 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-200 flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {/* Main Code Editor Canvas / Live Preview Split or Empty State */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {showPreview && files.length > 0 ? (
          <LivePreviewPane files={files} sourceLabel={sourceLabel} />
        ) : activeFile ? (
          <CodeEditorCanvas
            file={activeFile}
            findings={report?.findings || []}
            selectedFindingId={selectedFinding?.id ?? null}
            highlightLine={highlightLine}
            editMode={editMode}
            isUnsaved={Boolean(unsavedPaths?.has(activeFile.path))}
            onToggleEditMode={() => setEditMode((prev) => !prev)}
            onChangeContent={(nextContent) => onUpdateFileContent(activeFile.path, nextContent)}
            onSaveFile={onSaveWorkspace}
            onSelectFinding={onSelectFinding}
          />
        ) : (
          <div className="flex-1 overflow-y-auto p-6 flex flex-col items-center justify-center text-center">
            <div className="max-w-lg w-full space-y-5">
              <div className="w-11 h-11 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-white/[0.04] flex items-center justify-center mx-auto">
                <FilePlus2 className="w-5 h-5 text-zinc-700 dark:text-zinc-200" />
              </div>
              <div className="space-y-1.5">
                <h2 className="font-display text-lg font-semibold text-zinc-950 dark:text-white">
                  PRISM Code Analysis Workspace
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-md mx-auto">
                  Import a GitHub repository, upload a project ZIP or files, paste code, or inspect a
                  Pull Request diff. PRISM scans security, secrets, dependencies, performance, and
                  code quality concurrently.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
                {importActions.slice(0, 4).map(({ id, label, subtitle, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onTriggerImport(id)}
                    className="flex items-start gap-2.5 p-3 rounded-xl border border-zinc-200/80 dark:border-white/[0.09] bg-zinc-50/70 dark:bg-[#1c1c20] hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <Icon className="w-4 h-4 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-zinc-900 dark:text-white">{label}</p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                        {subtitle}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Before/After Human-Confirmed Fix Preview */}
        {fixError && (
          <div className="px-3.5 py-2 border-t border-rose-500/25 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-200 flex items-center justify-between gap-2 shrink-0">
            <span>{fixError}</span>
            <button
              type="button"
              onClick={onDiscardFix}
              className="text-rose-600 dark:text-rose-300 hover:underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {fixPreview && (
          <FixDiffPreviewCard
            fix={fixPreview}
            onConfirmApply={onConfirmApplyFix}
            onDiscard={onDiscardFix}
          />
        )}
      </div>

      {/* Embedded Multi-Agent Analysis Drawer */}
      <div className="border-t border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50/90 dark:bg-[#19191d] shrink-0">
        <div
          role="button"
          tabIndex={0}
          onClick={() => setAnalysisOpen((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setAnalysisOpen((prev) => !prev);
            }
          }}
          className="px-3.5 py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-zinc-100/80 dark:hover:bg-white/[0.04]"
        >
          <div className="flex items-center gap-2 min-w-0">
            {report && report.findings.length === 0 ? (
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
            )}
            <span className="text-xs font-semibold text-zinc-900 dark:text-white">
              Multi-Agent Code Review & Security Findings
            </span>
            {report && (
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums hidden sm:inline">
                {report.filesScanned} files scanned in {(report.durationMs / 1000).toFixed(2)}s
                {report.cacheHits > 0 ? ` · ${report.cacheHits} cached` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-zinc-500">
            {analysisOpen ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronUp className="w-4 h-4" />
            )}
          </div>
        </div>

        {analysisOpen && (
          <div className="border-t border-zinc-200/75 dark:border-white/[0.06] max-h-[280px] flex flex-col">
            {analysisError && (
              <div className="px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 bg-rose-500/10 border-b border-rose-500/20 flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{analysisError}</span>
              </div>
            )}

            {!report ? (
              <div className="px-4 py-5 text-xs text-zinc-500 dark:text-zinc-400 text-center">
                {files.length > 0
                  ? 'Click "Run Code Review" above to execute Security, Secret, Performance, Quality, and OSV.dev dependency scanners.'
                  : 'Load code into the workspace to run parallel multi-agent inspection.'}
              </div>
            ) : (
              <>
                {/* Agent Filter Tabs */}
                <div className="px-3 py-1.5 border-b border-zinc-200/70 dark:border-white/[0.05] flex items-center gap-1 overflow-x-auto shrink-0">
                  {AGENT_TABS.map(({ id, label }) => {
                    const count =
                      id === 'all' ? report.findings.length : report.byAgent[id] || 0;
                    const active = agentFilter === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setAgentFilter(id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
                          active
                            ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                            : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07]'
                        }`}
                      >
                        <span>{label}</span>
                        <span className="tabular-nums opacity-75">({count})</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-white/[0.05]">
                  {report.aiSummary && agentFilter === 'all' && (
                    <div className="px-3.5 py-2.5 bg-sky-500/[0.05] text-xs text-zinc-700 dark:text-zinc-200 space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI Consolidated Triage</span>
                      </div>
                      <p className="leading-relaxed">{report.aiSummary}</p>
                    </div>
                  )}

                  {visibleFindings.length === 0 ? (
                    <div className="px-4 py-5 text-xs text-emerald-700 dark:text-emerald-300 text-center">
                      No findings reported in this category.
                    </div>
                  ) : (
                    visibleFindings.map((finding) => {
                      const isSel = selectedFinding?.id === finding.id;
                      const isFixing = generatingFixId === finding.id;
                      return (
                        <div
                          key={finding.id}
                          onClick={() => onSelectFinding(finding)}
                          className={`px-3.5 py-2.5 transition-colors cursor-pointer ${
                            isSel
                              ? 'bg-amber-500/[0.08]'
                              : 'hover:bg-zinc-100/80 dark:hover:bg-white/[0.03]'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${SEVERITY_PILL[finding.severity]}`}
                                >
                                  {finding.severity}
                                </span>
                                <span className="text-xs font-semibold text-zinc-900 dark:text-white">
                                  {finding.title}
                                </span>
                                <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-zinc-400">
                                  {finding.filePath}:{finding.startLine}
                                </span>
                              </div>
                              <p className="text-[11.5px] text-zinc-600 dark:text-zinc-300 leading-relaxed">
                                {finding.description}
                              </p>
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                {finding.tool} · {finding.ruleId} · {finding.confidence} confidence
                              </p>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAskAiAboutFinding(finding);
                                }}
                                title="Explain in PRISM AI panel"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08] cursor-pointer"
                              >
                                <MessageSquareCode className="w-3 h-3" />
                                <span>Explain</span>
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(generatingFixId)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRequestFix(finding);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-[11px] font-medium hover:opacity-90 disabled:opacity-45 cursor-pointer"
                              >
                                {isFixing ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Wrench className="w-3 h-3" />
                                )}
                                <span>{isFixing ? 'Fixing...' : 'Suggest Fix'}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
