import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Download,
  FileCode2,
  FolderGit2,
  FolderKanban,
  GitBranch,
  GitPullRequest,
  Info,
  Loader2,
  MessageSquareCode,
  Play,
  Printer,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Upload,
  Wrench,
  X,
  Plus,
} from 'lucide-react';
import type {
  CodeFinding,
  CodeFindingAgent,
  CodeFindingDecision,
  CodeFindingSeverity,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewReport,
  GitHubImportMetadata,
} from '../../types/contracts';
import { CodeEditorCanvas, FixDiffPreviewCard } from './codeSyntax';
import { InitialWorkspaceHero } from './InitialWorkspaceHero';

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
  demoLoading?: boolean;
  analysisError: string | null;
  fixPreview: CodeFixSuggestion | null;
  generatingFixId: string | null;
  fixError: string | null;
  preferredAgentFilter?: 'all' | CodeFindingAgent;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onUpdateFileContent: (path: string, nextContent: string) => void;
  onTriggerImport: (action: ImportMenuAction) => void;
  onUploadFiles?: (files: FileList | File[]) => void;
  onRunCodeReview: () => void;
  onRunDemoReview?: (focus?: 'all' | 'security') => void;
  onResetWorkspace?: () => void;
  onSelectFinding: (finding: CodeFinding) => void;
  onRequestFix: (finding: CodeFinding) => void;
  onConfirmApplyFix: (fix: CodeFixSuggestion) => void;
  onDiscardFix: () => void;
  onAskAiAboutFinding: (finding: CodeFinding) => void;
  onOpenVoiceMode?: () => void;
  onOpenVoiceSettings?: () => void;
  onSubmitInitialPrompt?: (text: string, mode: 'ask' | 'review_code') => void;
}

function normalizeConfidencePct(score?: number): number {
  if (typeof score !== 'number' || Number.isNaN(score)) return 75;
  return score > 1 ? Math.min(100, Math.round(score)) : Math.min(100, Math.round(score * 100));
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

export function buildMarkdownReport(
  report: CodeReviewReport,
  decisions: Record<string, CodeFindingDecision>,
): string {
  const acceptedCount = report.findings.filter((f) => decisions[f.id] === 'accepted').length;
  const rejectedCount = report.findings.filter((f) => decisions[f.id] === 'rejected').length;
  const pendingCount = report.findings.length - acceptedCount - rejectedCount;

  const lines: string[] = [
    `# PRISM AI Multi-Agent Code Review Report`,
    '',
    `- **Project / Source**: ${report.sourceLabel}`,
    `- **Analyzed At**: ${new Date(report.analyzedAt).toLocaleString()}`,
    `- **Files Scanned**: ${report.filesScanned} (${(report.durationMs / 1000).toFixed(2)}s)`,
    `- **Coordinator Status**: ${report.coordinatorNote || `${report.duplicatesRemoved || 0} duplicates removed`}`,
    `- **Engine**: ${report.providerBadge || 'PRISM AI Multi-Agent Pipeline'}`,
    `- **Human Review Status**: ${acceptedCount} Accepted · ${rejectedCount} Rejected · ${pendingCount} Pending`,
    '',
    `## Summary Counts`,
    `- **Total**: ${report.findings.length}`,
    `- **Critical**: ${report.summaryCounts.critical}`,
    `- **High**: ${report.summaryCounts.high}`,
    `- **Medium**: ${report.summaryCounts.medium}`,
    `- **Low**: ${report.summaryCounts.low}`,
    '',
  ];

  if (report.aiSummary) {
    lines.push('## Coordinator Executive Triage', '', report.aiSummary, '');
  }

  lines.push('## Findings', '');
  report.findings.forEach((f, idx) => {
    const decision = decisions[f.id] || 'pending';
    const pct = normalizeConfidencePct(f.confidenceScore);
    lines.push(
      `### ${idx + 1}. [${f.severity.toUpperCase()}] ${f.title}`,
      `- **Agent**: ${f.agent} (${f.tool} / ${f.ruleId})`,
      `- **Location**: \`${f.filePath}:${f.startLine}\``,
      `- **Confidence**: ${pct}% (${f.confidence})`,
      `- **Human Decision**: ${decision.toUpperCase()}`,
      '',
      `**Explanation**: ${f.description}`,
      '',
      `**Suggested Fix**: ${f.recommendation}`,
      '',
      '```',
      f.snippet || '',
      '```',
      '',
    );
  });

  lines.push(
    '---',
    '*Generated by PRISM AI (PS-004 Multi-Agent Code Review Pipeline — Team CodeCatalysts, SRKR Coding Club). Human approval required before merge.*',
  );
  return lines.join('\n');
}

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
  demoLoading = false,
  analysisError,
  fixPreview,
  generatingFixId,
  fixError,
  preferredAgentFilter,
  onSelectTab,
  onCloseTab,
  onUpdateFileContent,
  onTriggerImport,
  onUploadFiles,
  onRunCodeReview,
  onRunDemoReview,
  onResetWorkspace,
  onSelectFinding,
  onRequestFix,
  onConfirmApplyFix,
  onDiscardFix,
  onAskAiAboutFinding,
  onOpenVoiceMode,
  onOpenVoiceSettings,
  onSubmitInitialPrompt,
}) => {
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(true);
  const [drawerHeight, setDrawerHeight] = useState(290);
  const [agentFilter, setAgentFilter] = useState<'all' | CodeFindingAgent>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | CodeFindingSeverity>('all');
  const [decisionFilter, setDecisionFilter] = useState<'all' | CodeFindingDecision>('all');
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [findingQuery, setFindingQuery] = useState('');
  const [decisions, setDecisions] = useState<Record<string, CodeFindingDecision>>({});
  const [prModalOpen, setPrModalOpen] = useState(false);
  const [prSubmittedNotice, setPrSubmittedNotice] = useState<string | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (preferredAgentFilter) {
      setAgentFilter(preferredAgentFilter);
      setAnalysisOpen(true);
    }
  }, [preferredAgentFilter]);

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
    if (report) {
      setAnalysisOpen(true);
      setSeverityFilter('all');
      setDecisionFilter('all');
      setFileFilter('all');
      setFindingQuery('');
      setDecisions({});
      setPrSubmittedNotice(null);
    }
  }, [report?.scanId]);

  const activeFile = files.find((f) => f.path === activeFilePath) || null;

  const uniqueFindingFiles = useMemo(() => {
    const set = new Set<string>();
    for (const f of report?.findings || []) {
      set.add(f.filePath);
    }
    return Array.from(set).sort();
  }, [report?.findings]);

  const visibleFindings = useMemo(() => {
    const q = findingQuery.trim().toLowerCase();
    return (report?.findings || []).filter((f) => {
      if (agentFilter !== 'all' && f.agent !== agentFilter) return false;
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      if (fileFilter !== 'all' && f.filePath !== fileFilter) return false;
      const d = decisions[f.id] || 'pending';
      if (decisionFilter !== 'all' && d !== decisionFilter) return false;
      if (
        q &&
        !f.title.toLowerCase().includes(q) &&
        !f.description.toLowerCase().includes(q) &&
        !f.filePath.toLowerCase().includes(q) &&
        !f.ruleId.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [agentFilter, decisions, decisionFilter, fileFilter, findingQuery, report?.findings, severityFilter]);

  const decisionCounts = useMemo(() => {
    const all = report?.findings || [];
    let accepted = 0;
    let rejected = 0;
    for (const f of all) {
      const d = decisions[f.id] || 'pending';
      if (d === 'accepted') accepted += 1;
      else if (d === 'rejected') rejected += 1;
    }
    return { accepted, rejected, pending: all.length - accepted - rejected };
  }, [decisions, report?.findings]);

  const handleSetDecision = (findingId: string, decision: CodeFindingDecision) => {
    setDecisions((prev) => ({
      ...prev,
      [findingId]: prev[findingId] === decision ? 'pending' : decision,
    }));
  };

  const handleDownloadMarkdownReport = () => {
    if (!report) return;
    const md = buildMarkdownReport(report, decisions);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeSlug = report.sourceLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    a.download = `${safeSlug || 'prism-code-review'}-report.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrintPdfReport = () => {
    window.print();
  };

  const startDrawerResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = drawerHeight;
    const onMove = (moveEv: PointerEvent) => {
      const delta = startY - moveEv.clientY;
      setDrawerHeight(Math.min(540, Math.max(180, startH + delta)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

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

  // Clean ChatGPT-style initial workspace view when no files are loaded yet
  if (files.length === 0) {
    return (
      <section aria-label="PRISM AI Workspace" className="flex flex-col h-full min-h-0 bg-[#fafafa] dark:bg-[#0B0D10]">
        <InitialWorkspaceHero
          onImportGitHub={() => onTriggerImport('github')}
          onUploadFiles={(fileList) => {
            if (onUploadFiles) onUploadFiles(fileList);
            else onTriggerImport('files');
          }}
          onStartDemoReview={(focus) => onRunDemoReview?.(focus)}
          onOpenPasteCode={() => onTriggerImport('paste')}
          onOpenVoiceMode={() => onOpenVoiceMode?.()}
          onOpenVoiceSettings={() => onOpenVoiceSettings?.()}
          onSubmitPromptOrCode={(text, mode) => onSubmitInitialPrompt?.(text, mode)}
        />
      </section>
    );
  }

  const pipelineStatus = analyzing
    ? { label: 'Analyzing', tone: 'text-sky-600 dark:text-sky-300 border-sky-500/30 bg-sky-500/10' }
    : demoLoading
      ? { label: 'Loading', tone: 'text-sky-600 dark:text-sky-300 border-sky-500/30 bg-sky-500/10' }
      : analysisError
        ? { label: 'Failed', tone: 'text-rose-600 dark:text-rose-300 border-rose-500/30 bg-rose-500/10' }
        : report
          ? { label: 'Completed', tone: 'text-emerald-600 dark:text-emerald-300 border-emerald-500/30 bg-emerald-500/10' }
          : { label: 'Ready', tone: 'text-zinc-600 dark:text-[#9BA4B0] border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22]' };

  return (
    <section
      aria-label="Code Workspace"
      className="flex flex-col h-full min-h-0 bg-white dark:bg-[#0B0D10]"
    >
      {/* Top Studio Action Bar */}
      <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/90 dark:bg-[#111419] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative" ref={plusMenuRef}>
            <button
              type="button"
              onClick={() => setPlusMenuOpen((prev) => !prev)}
              aria-expanded={plusMenuOpen}
              aria-label="Add or import code"
              title="Import repository, ZIP, files, or paste code"
              className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-900 dark:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Code</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-60" />
            </button>

            {plusMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-10 z-50 w-72 rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-1.5 space-y-0.5"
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
                    className="w-full flex items-start gap-2.5 px-3 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-[#111419] text-left transition-colors cursor-pointer"
                  >
                    <Icon className="w-4 h-4 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8]">{label}</p>
                      <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] truncate">
                        {subtitle}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="min-w-0 px-1">
            <div className="flex items-center gap-2 min-w-0">
              <p className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8] truncate">
                {sourceLabel || 'Workspace'}
              </p>
              <span
                className={`px-2 py-0.5 rounded-md border text-[10px] font-medium shrink-0 ${pipelineStatus.tone}`}
              >
                {pipelineStatus.label}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-[#9BA4B0] truncate">
              <span>{files.length} files</span>
              {githubMeta && (
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="w-3 h-3" />
                  {githubMeta.branch}
                  {githubMeta.pullNumber ? ` · PR #${githubMeta.pullNumber}` : ''}
                </span>
              )}
              {files.some((f) => f.changed) && (
                <span className="text-amber-600 dark:text-amber-400">Unsaved/Modified</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onResetWorkspace && (
            <button
              type="button"
              onClick={onResetWorkspace}
              title="Reset workspace and return to start canvas"
              aria-label="Reset workspace"
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Reset</span>
            </button>
          )}

          {onRunDemoReview && (
            <button
              type="button"
              onClick={() => onRunDemoReview('all')}
              disabled={demoLoading || analyzing}
              title="Load vulnerable sample Python app and run all review agents"
              className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-xl border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 text-xs font-medium transition-colors cursor-pointer disabled:opacity-45"
            >
              {demoLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">{demoLoading ? 'Loading Demo...' : 'Demo Review'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRunCodeReview}
            disabled={analyzing || files.length === 0}
            className="inline-flex items-center gap-1.5 min-h-[34px] px-3.5 py-1.5 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer"
          >
            {analyzing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>{analyzing ? 'Analyzing...' : 'Run Code Review'}</span>
          </button>
        </div>
      </div>

      {/* File Tabs */}
      {openTabs.length > 0 && (
        <div
          role="tablist"
          aria-label="Open files"
          className="flex items-center gap-0.5 overflow-x-auto border-b border-zinc-200/80 dark:border-[#272D36] bg-zinc-100/70 dark:bg-[#111419] px-2 pt-1.5 shrink-0"
        >
          {openTabs.map((tabPath) => {
            const tabFile = files.find((f) => f.path === tabPath);
            if (!tabFile) return null;
            const active = tabPath === activeFilePath;
            const issueCount =
              report?.findings.filter((f) => f.filePath === tabPath).length || 0;

            return (
              <div
                key={tabPath}
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(tabPath)}
                className={`group flex items-center gap-1.5 px-3 py-1.5 rounded-t-lg text-xs cursor-pointer border-x border-t transition-colors shrink-0 max-w-[210px] ${
                  active
                    ? 'bg-white dark:bg-[#0B0D10] border-zinc-200/80 dark:border-[#272D36] text-zinc-950 dark:text-[#F4F6F8] font-medium'
                    : 'bg-transparent border-transparent text-zinc-500 dark:text-[#9BA4B0] hover:text-zinc-800 dark:hover:text-[#F4F6F8]'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
                <span className="truncate">{tabFile.name}</span>
                {tabFile.changed && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Modified" />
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
                  className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-zinc-200/70 dark:hover:bg-[#171B22] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Main Code Editor Canvas */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeFile ? (
          <CodeEditorCanvas
            file={activeFile}
            findings={report?.findings || []}
            selectedFindingId={selectedFinding?.id ?? null}
            highlightLine={highlightLine}
            editMode={editMode}
            onToggleEditMode={() => setEditMode((prev) => !prev)}
            onChangeContent={(nextContent) => onUpdateFileContent(activeFile.path, nextContent)}
            onSelectFinding={onSelectFinding}
            onDropFiles={onUploadFiles}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center p-6 text-xs text-zinc-500 dark:text-[#9BA4B0]">
            Select any file from the File Explorer to inspect or edit it.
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

      {/* Embedded Resizable Multi-Agent Analysis Drawer */}
      <div className="border-t border-zinc-200/85 dark:border-[#272D36] bg-zinc-50/90 dark:bg-[#111419] shrink-0">
        {analysisOpen && (
          <div
            onPointerDown={startDrawerResize}
            title="Drag to resize Findings panel"
            className="h-1.5 w-full cursor-row-resize hover:bg-sky-500/40 transition-colors"
          />
        )}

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
          className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 cursor-pointer hover:bg-zinc-100/80 dark:hover:bg-[#171B22]"
        >
          <div className="flex items-center gap-2 min-w-0">
            {report && report.findings.length === 0 ? (
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
            )}
            <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
              Multi-Agent Code Review &amp; Security Findings
            </span>
            {report && (
              <span className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] tabular-nums hidden sm:inline">
                {report.filesScanned} files · {(report.durationMs / 1000).toFixed(2)}s
                {report.providerBadge ? ` · ${report.providerBadge}` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 text-zinc-500 dark:text-[#9BA4B0]">
            {report && (
              <div
                className="flex items-center gap-1 mr-1"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={handleDownloadMarkdownReport}
                  title="Download Markdown Report"
                  aria-label="Download Markdown Report"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span className="hidden md:inline">Report (.md)</span>
                </button>
                <button
                  type="button"
                  onClick={handlePrintPdfReport}
                  title="Print or Save as PDF"
                  aria-label="Print or Save as PDF"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] cursor-pointer"
                >
                  <Printer className="w-3 h-3" />
                  <span className="hidden xl:inline">PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrModalOpen(true)}
                  title="Preview Pull Request Review Comment"
                  aria-label="Preview Pull Request Review Comment"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-medium hover:opacity-90 cursor-pointer"
                >
                  <Send className="w-3 h-3" />
                  <span>Publish to PR</span>
                </button>
              </div>
            )}
            {analysisOpen ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronUp className="w-4 h-4" />
            )}
          </div>
        </div>

        {analysisOpen && (
          <div
            style={{ maxHeight: `${drawerHeight}px` }}
            className="border-t border-zinc-200/75 dark:border-[#272D36] flex flex-col"
          >
            {analysisError && (
              <div className="px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 bg-rose-500/10 border-b border-rose-500/20 flex items-center gap-2 shrink-0">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{analysisError}</span>
              </div>
            )}

            {!report ? (
              <div className="px-4 py-5 text-xs text-zinc-500 dark:text-[#9BA4B0] text-center space-y-2">
                <p>
                  Click <strong>Run Code Review</strong> above to execute Coordinator, Security, Secret, Performance, Quality, and OSV.dev dependency analysis.
                </p>
                <p className="text-[11px] opacity-80">
                  Uses PRISM built-in SAST &amp; Secret rule engines, live OSV.dev advisory API, and multi-agent LLM verification (local Semgrep/Gitleaks CLIs are not installed in this container).
                </p>
              </div>
            ) : (
              <>
                {/* 5 Severity Summary Cards + Honest Scanner Status */}
                <div className="px-3 py-2 border-b border-zinc-200/70 dark:border-[#272D36] bg-zinc-100/50 dark:bg-[#0B0D10]/70 space-y-2 shrink-0">
                  <div className="grid grid-cols-5 gap-1.5">
                    {(
                      [
                        { id: 'all', label: 'Total', count: report.findings.length, tone: 'text-zinc-900 dark:text-[#F4F6F8] border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22]' },
                        { id: 'critical', label: 'Critical', count: report.summaryCounts.critical, tone: 'text-rose-600 dark:text-rose-400 border-rose-500/25 bg-rose-500/[0.08]' },
                        { id: 'high', label: 'High', count: report.summaryCounts.high, tone: 'text-orange-600 dark:text-orange-400 border-orange-500/25 bg-orange-500/[0.08]' },
                        { id: 'medium', label: 'Medium', count: report.summaryCounts.medium, tone: 'text-amber-700 dark:text-amber-300 border-amber-500/25 bg-amber-500/[0.08]' },
                        { id: 'low', label: 'Low', count: report.summaryCounts.low, tone: 'text-sky-600 dark:text-sky-300 border-sky-500/25 bg-sky-500/[0.08]' },
                      ] as const
                    ).map((card) => {
                      const active = severityFilter === card.id;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() =>
                            setSeverityFilter(
                              card.id === 'all' || severityFilter === card.id ? 'all' : card.id,
                            )
                          }
                          className={`rounded-lg border px-2 py-1 text-left transition-all cursor-pointer ${card.tone} ${
                            active ? 'ring-1 ring-inset ring-sky-400/60' : 'opacity-90 hover:opacity-100'
                          }`}
                        >
                          <p className="text-[10px] uppercase tracking-wider opacity-75">
                            {card.label}
                          </p>
                          <p className="text-sm font-semibold tabular-nums">{card.count}</p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Filter Row: Search, File, Decision */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
                    <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[200px]">
                      <div className="relative flex-1 min-w-[140px] max-w-xs">
                        <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 opacity-60 pointer-events-none" />
                        <input
                          type="text"
                          value={findingQuery}
                          onChange={(e) => setFindingQuery(e.target.value)}
                          placeholder="Search findings..."
                          aria-label="Search findings"
                          className="w-full pl-6 pr-2 py-1 rounded-md border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] text-[11px] text-zinc-900 dark:text-[#F4F6F8] focus:outline-none"
                        />
                      </div>

                      {uniqueFindingFiles.length > 1 && (
                        <select
                          value={fileFilter}
                          onChange={(e) => setFileFilter(e.target.value)}
                          aria-label="Filter findings by file"
                          className="px-2 py-1 rounded-md border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] text-[11px] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none max-w-[180px]"
                        >
                          <option value="all">All files ({uniqueFindingFiles.length})</option>
                          {uniqueFindingFiles.map((fp) => (
                            <option key={fp} value={fp}>
                              {fp}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      {(['all', 'pending', 'accepted', 'rejected'] as const).map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setDecisionFilter(d)}
                          className={`px-2 py-0.5 rounded text-[10.5px] font-medium capitalize transition-colors cursor-pointer ${
                            decisionFilter === d
                              ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                              : 'hover:bg-zinc-200/70 dark:hover:bg-[#171B22]'
                          }`}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Agent Filter Tabs + Transparent Tooling Strip */}
                <div className="px-3 py-1.5 border-b border-zinc-200/70 dark:border-[#272D36] flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1 overflow-x-auto">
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
                              ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                              : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/70 dark:hover:bg-[#171B22]'
                          }`}
                        >
                          <span>{label}</span>
                          <span className="tabular-nums opacity-75">({count})</span>
                        </button>
                      );
                    })}
                  </div>

                  <span
                    title="Static scanning uses PRISM built-in SAST/Secret rule engines + OSV.dev advisory API (external Semgrep/Gitleaks CLIs not installed on host)."
                    className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]"
                  >
                    <Info className="w-3 h-3 shrink-0" />
                    <span>PRISM SAST + Secrets + OSV.dev</span>
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-[#272D36]">
                  {report.aiSummary && agentFilter === 'all' && severityFilter === 'all' && (
                    <div className="px-3.5 py-2.5 bg-sky-500/[0.06] text-xs text-zinc-700 dark:text-[#F4F6F8] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300">
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Coordinator Agent Triage</span>
                        </div>
                        {report.providerBadge && (
                          <span className="text-[10.5px] px-2 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 font-medium">
                            {report.providerBadge}
                          </span>
                        )}
                      </div>
                      <p className="leading-relaxed">{report.aiSummary}</p>
                    </div>
                  )}

                  {visibleFindings.length === 0 ? (
                    <div className="px-4 py-5 text-xs text-emerald-700 dark:text-emerald-300 text-center">
                      No findings match the current filter.
                    </div>
                  ) : (
                    visibleFindings.map((finding) => {
                      const isSel = selectedFinding?.id === finding.id;
                      const isFixing = generatingFixId === finding.id;
                      const decision = decisions[finding.id] || 'pending';
                      const confidencePct = normalizeConfidencePct(finding.confidenceScore);
                      return (
                        <div
                          key={finding.id}
                          onClick={() => onSelectFinding(finding)}
                          className={`px-3.5 py-3 transition-colors cursor-pointer ${
                            isSel
                              ? 'bg-amber-500/[0.08]'
                              : 'hover:bg-zinc-100/80 dark:hover:bg-[#171B22]'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${SEVERITY_PILL[finding.severity]}`}
                                >
                                  {finding.severity}
                                </span>
                                <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                                  {finding.title}
                                </span>
                                <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#9BA4B0]">
                                  {finding.filePath}:{finding.startLine}
                                </span>
                                <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-[#171B22] border border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-[#F4F6F8] tabular-nums">
                                  {confidencePct}% confidence
                                </span>
                                {decision !== 'pending' && (
                                  <span
                                    className={`text-[10.5px] px-1.5 py-0.5 rounded font-medium capitalize ${
                                      decision === 'accepted'
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                    }`}
                                  >
                                    {decision}
                                  </span>
                                )}
                              </div>

                              <p className="text-[11.5px] text-zinc-600 dark:text-[#F4F6F8]/85 leading-relaxed">
                                {finding.description}
                              </p>

                              {finding.snippet && (
                                <pre className="rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-100/80 dark:bg-[#0B0D10] px-2.5 py-1.5 text-[11px] font-mono-dev text-zinc-800 dark:text-[#F4F6F8] overflow-x-auto">
                                  <code>{finding.snippet}</code>
                                </pre>
                              )}

                              <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                                <strong className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
                                  Suggested Fix:
                                </strong>{' '}
                                {finding.recommendation}
                              </p>
                              <p className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]/80">
                                Agent: {finding.agent} · {finding.tool} · {finding.ruleId}
                              </p>
                            </div>

                            <div
                              className="flex flex-col items-end gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleSetDecision(finding.id, 'accepted')}
                                  title="Accept finding"
                                  aria-label="Accept finding"
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                                    decision === 'accepted'
                                      ? 'border-emerald-500 bg-emerald-600 text-white'
                                      : 'border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-[#9BA4B0] hover:border-emerald-500/40 hover:text-emerald-600 dark:hover:text-emerald-400'
                                  }`}
                                >
                                  <ThumbsUp className="w-3 h-3" />
                                  <span>Accept</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSetDecision(finding.id, 'rejected')}
                                  title="Reject finding"
                                  aria-label="Reject finding"
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                                    decision === 'rejected'
                                      ? 'border-rose-500 bg-rose-600 text-white'
                                      : 'border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-[#9BA4B0] hover:border-rose-500/40 hover:text-rose-600 dark:hover:text-rose-400'
                                  }`}
                                >
                                  <ThumbsDown className="w-3 h-3" />
                                  <span>Reject</span>
                                </button>
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => onAskAiAboutFinding(finding)}
                                  title="Explain in PRISM AI panel"
                                  aria-label="Explain finding in PRISM AI panel"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#171B22] cursor-pointer"
                                >
                                  <MessageSquareCode className="w-3 h-3" />
                                  <span>Explain</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(generatingFixId)}
                                  onClick={() => onRequestFix(finding)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-medium hover:opacity-90 disabled:opacity-45 cursor-pointer"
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

      {/* Human-Confirmed Publish to PR Modal */}
      {prModalOpen && report && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4">
          <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                  Review Pull Request Summary (Human Approval Required)
                </h3>
                <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
                  PRISM AI never auto-approves or auto-merges code. Confirm the summary below before posting or copying to GitHub.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPrModalOpen(false)}
                aria-label="Close PR preview"
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-2.5">
                <p className="text-[10.5px] text-emerald-700 dark:text-emerald-300">Accepted</p>
                <p className="text-base font-semibold text-emerald-800 dark:text-emerald-200 tabular-nums">
                  {decisionCounts.accepted}
                </p>
              </div>
              <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-2.5">
                <p className="text-[10.5px] text-rose-700 dark:text-rose-300">Rejected</p>
                <p className="text-base font-semibold text-rose-800 dark:text-rose-200 tabular-nums">
                  {decisionCounts.rejected}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-2.5">
                <p className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]">Pending Review</p>
                <p className="text-base font-semibold text-zinc-900 dark:text-[#F4F6F8] tabular-nums">
                  {decisionCounts.pending}
                </p>
              </div>
            </div>

            <textarea
              readOnly
              rows={8}
              value={buildMarkdownReport(report, decisions)}
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] p-3 font-mono-dev text-[11px] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none"
            />

            {prSubmittedNotice && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
                <Check className="w-4 h-4 shrink-0" />
                <span>{prSubmittedNotice}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleDownloadMarkdownReport}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#111419] cursor-pointer"
              >
                Download .md
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(buildMarkdownReport(report, decisions));
                    setPrSubmittedNotice(
                      githubMeta?.pullNumber
                        ? `Copied review comment for PR #${githubMeta.pullNumber}. Human merge decision stays in your control.`
                        : 'PR review markdown copied to clipboard. Human merge decision stays in your control.',
                    );
                  } catch {
                    setPrSubmittedNotice('Report ready to download above.');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Copy PR Review Comment</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
