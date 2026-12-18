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
  FolderUp,
  GitBranch,
  GitCompare,
  Layers,
  RefreshCw,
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
  AuthUser,
  CodeFinding,
  CodeFindingAgent,
  CodeFindingDecision,
  CodeFindingSeverity,
  CodeFixItemState,
  CodeFixSuggestion,
  AgentExecutionSummary,
  RepairBatchProgress,
  CodeProjectFile,
  CodeReviewReport,
  FindingVerificationStatus,
  GitHubImportMetadata,
  GitHubPrPublishCommentInput,
  GitHubPrPublishResult,
} from '../../types/contracts';
import { CodeEditorCanvas, FileComparisonModal, FixDiffPreviewCard } from './codeSyntax';
import { InitialWorkspaceHero } from './InitialWorkspaceHero';
import { FileConstellationPanel, ProjectAnalysisPipeline } from './ProjectUploadVisuals';
import { EndgameDisintegrationOverlay } from './EndgameDisintegrationOverlay';
import type { EndgameVisualSession } from './uploadMetadata';
import type {
  UploadNoticeState,
  UploadProgressState,
  UploadedFileEntry,
} from './ImportModals';

export type ImportMenuAction =
  | 'github'
  | 'zip'
  | 'folder'
  | 'files'
  | 'paste'
  | 'diff'
  | 'project';

interface CodeEditorPaneProps {
  user?: AuthUser | null;
  isProcessingUpload?: boolean;
  processingStatusLabel?: string | null;
  visualSession?: EndgameVisualSession | null;
  onCancelVisualSession?: () => void;
  onEnterWorkspaceFromVisual?: () => void;
  sourceLabel: string;
  githubMeta: GitHubImportMetadata | null;
  files: CodeProjectFile[];
  originalFiles?: CodeProjectFile[];
  workspaceViewMode?: 'repaired' | 'original';
  onChangeWorkspaceViewMode?: (mode: 'repaired' | 'original') => void;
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
  fixLedger?: Record<string, CodeFixItemState>;
  repairBatchProgress?: RepairBatchProgress | null;
  preferredAgentFilter?: 'all' | CodeFindingAgent;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onUpdateFileContent: (path: string, nextContent: string) => void;
  dirtyPaths?: string[];
  onSaveFile?: (path: string) => void;
  onSaveAllFiles?: () => void;
  onOpenGitHubSync?: () => void;
  onTriggerImport: (action: ImportMenuAction) => void;
  onUploadFiles?: (files: FileList | File[] | UploadedFileEntry[]) => void;
  uploadProgress?: UploadProgressState | null;
  uploadNotice?: UploadNoticeState | null;
  onDismissUploadNotice?: () => void;
  onRunCodeReview: () => void;
  onRunDemoReview?: (focus?: 'all' | 'security') => void;
  onResetWorkspace?: () => void;
  onSelectFinding: (finding: CodeFinding) => void;
  onRequestFix: (
    finding: CodeFinding,
    options?: { regenerate?: boolean; instruction?: string },
  ) => void;
  onConfirmApplyFix: (fix: CodeFixSuggestion) => void;
  onRejectFix?: (target: CodeFinding | CodeFixSuggestion) => void;
  onDiscardFix: () => void;
  onPreviewStoredFix?: (fix: CodeFixSuggestion) => void;
  onRepairAllFindings?: () => void;
  onCancelRepairBatch?: () => void;
  onApplyBatchFixes?: (fixes: CodeFixSuggestion[]) => void;
  onRevertFileToOriginal?: (path: string) => void;
  onResetRepairWorkspace?: () => void;
  onDownloadSingleFile?: (path?: string) => void;
  onDownloadRepairedZip?: () => void;
  onAskAiAboutFinding: (finding: CodeFinding) => void;
  onOpenVoiceMode?: () => void;
  onOpenVoiceSettings?: () => void;
  onSubmitInitialPrompt?: (text: string, mode: 'ask' | 'review_code') => void;
  onPublishPrReview?: (payload: {
    repository: string;
    pullNumber: number;
    summaryBody: string;
    comments: GitHubPrPublishCommentInput[];
    humanApproved: boolean;
    token?: string;
  }) => Promise<GitHubPrPublishResult>;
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
  user = null,
  isProcessingUpload = false,
  processingStatusLabel = null,
  visualSession = null,
  onCancelVisualSession,
  onEnterWorkspaceFromVisual,
  sourceLabel,
  githubMeta,
  files,
  originalFiles = [],
  workspaceViewMode = 'repaired',
  onChangeWorkspaceViewMode,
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
  fixLedger = {},
  repairBatchProgress = null,
  preferredAgentFilter,
  onSelectTab,
  onCloseTab,
  onUpdateFileContent,
  dirtyPaths = [],
  onSaveFile,
  onSaveAllFiles,
  onOpenGitHubSync,
  onTriggerImport,
  onUploadFiles,
  uploadProgress = null,
  uploadNotice = null,
  onDismissUploadNotice,
  onRunCodeReview,
  onRunDemoReview,
  onResetWorkspace,
  onSelectFinding,
  onRequestFix,
  onConfirmApplyFix,
  onRejectFix,
  onDiscardFix,
  onPreviewStoredFix,
  onRepairAllFindings,
  onCancelRepairBatch,
  onApplyBatchFixes,
  onRevertFileToOriginal,
  onResetRepairWorkspace,
  onDownloadSingleFile,
  onDownloadRepairedZip,
  onAskAiAboutFinding,
  onOpenVoiceMode,
  onOpenVoiceSettings,
  onSubmitInitialPrompt,
  onPublishPrReview,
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
  const [prPublishOpen, setPrPublishOpen] = useState(false);
  const [prSelectedIds, setPrSelectedIds] = useState<Record<string, boolean>>({});
  const [prToken, setPrToken] = useState('');
  const [prPublishing, setPrPublishing] = useState(false);
  const [prPublishResult, setPrPublishResult] = useState<GitHubPrPublishResult | null>(null);
  const [prPublishError, setPrPublishError] = useState<string | null>(null);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [constellationOpen, setConstellationOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const dirtySet = useMemo(() => new Set(dirtyPaths), [dirtyPaths]);
  const liveStream = useMemo(
    () =>
      visualSession
        ? {
            activeAgents: visualSession.activeAgents,
            completedAgents: visualSession.completedAgents,
            liveFindings: visualSession.liveFindings,
          }
        : null,
    [visualSession],
  );

  useEffect(() => {
    if (analyzing) {
      setAnalysisOpen(true);
    }
  }, [analyzing]);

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
      setPrPublishResult(null);
      setPrPublishError(null);
      const initialSel: Record<string, boolean> = {};
      for (const f of report.findings.slice(0, 15)) {
        if (f.verificationStatus !== 'false_positive') {
          initialSel[f.id] = true;
        }
      }
      setPrSelectedIds(initialSel);
    }
  }, [report?.scanId]);

  const repairedFilePaths = useMemo(() => {
    const originalByPath = new Map(originalFiles.map((f) => [f.path, f.content]));
    const modified = new Set<string>();
    for (const f of files) {
      const orig = originalByPath.get(f.path);
      if (orig !== undefined && orig !== f.content) {
        modified.add(f.path);
      }
    }
    return modified;
  }, [files, originalFiles]);

  const activeRepairedFile = files.find((f) => f.path === activeFilePath) || null;
  const activeOriginalFile = originalFiles.find((f) => f.path === activeFilePath) || null;
  const activeFile =
    workspaceViewMode === 'original' && activeOriginalFile
      ? activeOriginalFile
      : activeRepairedFile;

  const ledgerStats = useMemo(() => {
    const entries = Object.values(fixLedger);
    const readyValidFixes: CodeFixSuggestion[] = [];
    let applied = 0;
    let rejected = 0;
    let errors = 0;
    for (const entry of entries) {
      if (entry.status === 'ready' && entry.fix && entry.fix.validation?.valid !== false) {
        readyValidFixes.push(entry.fix);
      } else if (entry.status === 'applied') {
        applied += 1;
      } else if (entry.status === 'rejected') {
        rejected += 1;
      } else if (entry.status === 'error') {
        errors += 1;
      }
    }
    return { readyValidFixes, applied, rejected, errors };
  }, [fixLedger]);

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
      subtitle: 'Connect GitHub, browse repos & select branch',
      Icon: FolderGit2,
    },
    {
      id: 'zip',
      label: 'Upload project ZIP',
      subtitle: 'Extract source tree locally in browser',
      Icon: Archive,
    },
    {
      id: 'folder',
      label: 'Upload project folder',
      subtitle: 'Select an entire directory tree',
      Icon: FolderUp,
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

  const pipelineStatus = analyzing
    ? { label: 'Analyzing', tone: 'text-sky-600 dark:text-sky-300 border-sky-500/30 bg-sky-500/10' }
    : demoLoading
      ? { label: 'Loading', tone: 'text-sky-600 dark:text-sky-300 border-sky-500/30 bg-sky-500/10' }
      : analysisError
        ? { label: 'Failed', tone: 'text-rose-600 dark:text-rose-300 border-rose-500/30 bg-rose-500/10' }
        : report
          ? { label: 'Completed', tone: 'text-emerald-600 dark:text-emerald-300 border-emerald-500/30 bg-emerald-500/10' }
          : { label: 'Ready', tone: 'text-zinc-600 dark:text-[#9BA4B0] border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22]' };

  const visualOverlay = visualSession?.active ? (
    <EndgameDisintegrationOverlay
      session={visualSession}
      onCancel={() => onCancelVisualSession?.()}
      onEnterWorkspace={() => onEnterWorkspaceFromVisual?.()}
    />
  ) : null;

  if (files.length === 0) {
    return (
      <div className="relative flex flex-col h-full min-h-0 bg-transparent overflow-hidden">
        <section aria-label="PRISM AI Workspace" className="flex flex-col h-full min-h-0 bg-transparent">
          <InitialWorkspaceHero
            user={user}
            isProcessingUpload={isProcessingUpload}
            processingStatusLabel={processingStatusLabel}
            onImportGitHub={() => onTriggerImport('github')}
            onUploadFiles={(fileList) => {
              if (onUploadFiles) onUploadFiles(fileList);
              else onTriggerImport('files');
            }}
            uploadProgress={uploadProgress}
            uploadNotice={uploadNotice}
            onDismissUploadNotice={onDismissUploadNotice}
            onStartDemoReview={(focus) => onRunDemoReview?.(focus)}
            onOpenPasteCode={() => onTriggerImport('paste')}
            onOpenVoiceMode={() => onOpenVoiceMode?.()}
            onOpenVoiceSettings={() => onOpenVoiceSettings?.()}
            onSubmitPromptOrCode={(text, mode) => onSubmitInitialPrompt?.(text, mode)}
          />
        </section>
        {visualOverlay}
      </div>
    );
  }

  return (
    <div className="relative flex flex-col h-full min-h-0 bg-transparent overflow-hidden">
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
                <button
                  type="button"
                  onClick={onOpenGitHubSync}
                  title="Manage GitHub branch, compare changes, and sync commits"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 transition-colors cursor-pointer"
                >
                  <GitBranch className="w-3 h-3" />
                  <span>{githubMeta.branch}</span>
                  {(githubMeta.lastSyncedCommitSha || githubMeta.importedCommitSha) && (
                    <span className="font-mono-dev opacity-85">
                      · {(githubMeta.lastSyncedCommitSha || githubMeta.importedCommitSha || '').slice(0, 7)}
                    </span>
                  )}
                  {githubMeta.pullNumber ? ` · PR #${githubMeta.pullNumber}` : ''}
                </button>
              )}
              {(dirtyPaths.length > 0 || files.some((f) => f.changed)) && (
                <span className="text-amber-600 dark:text-amber-400">
                  {dirtyPaths.length > 0 ? `${dirtyPaths.length} unsaved` : 'Unsaved/Modified'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onChangeWorkspaceViewMode && (repairedFilePaths.size > 0 || workspaceViewMode === 'original') && (
            <div
              role="group"
              aria-label="Workspace snapshot mode"
              className="inline-flex items-center rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] p-0.5 text-[11px]"
            >
              <button
                type="button"
                onClick={() => onChangeWorkspaceViewMode('repaired')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  workspaceViewMode === 'repaired'
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8]'
                }`}
              >
                Repaired{repairedFilePaths.size > 0 ? ` (${repairedFilePaths.size})` : ''}
              </button>
              <button
                type="button"
                onClick={() => onChangeWorkspaceViewMode('original')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  workspaceViewMode === 'original'
                    ? 'bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                    : 'text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8]'
                }`}
              >
                Original
              </button>
            </div>
          )}

          {onDownloadSingleFile && activeRepairedFile && (
            <button
              type="button"
              onClick={() => onDownloadSingleFile(activeRepairedFile.path)}
              title={`Download ${activeRepairedFile.name}`}
              aria-label="Download active file"
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Download File</span>
            </button>
          )}

          {onDownloadRepairedZip && files.length > 0 && (
            <button
              type="button"
              onClick={onDownloadRepairedZip}
              title="Download Repaired Workspace as ZIP archive"
              aria-label="Download project ZIP"
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Download ZIP</span>
            </button>
          )}

          {onResetWorkspace && (
            <button
              type="button"
              onClick={onResetWorkspace}
              title="Reset workspace and return to start canvas"
              aria-label="Reset workspace"
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Reset</span>
            </button>
          )}

          {files.length > 0 && (
            <button
              type="button"
              onClick={() => setConstellationOpen((prev) => !prev)}
              aria-pressed={constellationOpen || analyzing || Boolean(uploadProgress?.active) || demoLoading}
              title="Toggle File Constellation & Project Analysis Pipeline"
              className={`prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                constellationOpen
                  ? 'border-indigo-500/45 bg-indigo-500/12 text-indigo-700 dark:text-indigo-200'
                  : 'border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-zinc-700 dark:text-[#F4F6F8]'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-300" />
              <span className="hidden lg:inline">Constellation</span>
            </button>
          )}

          {githubMeta && onOpenGitHubSync && (
            <button
              type="button"
              onClick={onOpenGitHubSync}
              title="Sync with GitHub, switch branches, or compare local edits"
              className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-sky-500" />
              <span className="hidden md:inline">Git Sync</span>
            </button>
          )}

          {onSaveAllFiles && dirtyPaths.length > 0 && (
            <button
              type="button"
              onClick={onSaveAllFiles}
              title="Save all modified files in workspace"
              className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/12 hover:bg-emerald-500/20 text-xs font-medium text-emerald-700 dark:text-emerald-300 transition-colors cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Save All ({dirtyPaths.length})</span>
            </button>
          )}

          {onRunDemoReview && (
            <button
              type="button"
              onClick={() => onRunDemoReview('all')}
              disabled={demoLoading || analyzing}
              title="Load vulnerable sample Python app and run all review agents"
              className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-xl border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 text-xs font-medium transition-colors cursor-pointer disabled:opacity-45"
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
            className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-3.5 py-1.5 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer"
          >
            {analyzing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>
              {analyzing
                ? 'Analyzing...'
                : githubMeta && !report
                  ? 'Analyze Imported Project'
                  : 'Run Code Review'}
            </span>
          </button>
        </div>
      </div>

      {/* Upload / Import Progress & Feedback Banner */}
      {uploadProgress?.active && (
        <div
          role="status"
          aria-live="polite"
          className="px-3.5 py-2 border-b border-sky-500/25 bg-sky-500/[0.07] text-xs space-y-1 shrink-0"
        >
          <div className="flex items-center justify-between gap-2 text-sky-700 dark:text-sky-300 font-medium">
            <span className="inline-flex items-center gap-2 min-w-0 truncate">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{uploadProgress.label}</span>
            </span>
            <span className="tabular-nums shrink-0">{uploadProgress.percent}%</span>
          </div>
          <div className="h-1 w-full rounded-full bg-sky-500/20 overflow-hidden">
            <div
              className="h-full bg-sky-500 transition-all duration-150"
              style={{ width: `${Math.max(5, Math.min(100, uploadProgress.percent))}%` }}
            />
          </div>
        </div>
      )}

      {uploadNotice && (
        <div
          role={uploadNotice.tone === 'error' ? 'alert' : 'status'}
          className={`px-3.5 py-1.5 border-b text-xs flex items-center justify-between gap-2 shrink-0 ${
            uploadNotice.tone === 'error'
              ? 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-200'
              : uploadNotice.tone === 'warning'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
          }`}
        >
          <div className="min-w-0 truncate">
            <span className="font-semibold">{uploadNotice.title}</span>
            {uploadNotice.detail && <span className="opacity-85"> — {uploadNotice.detail}</span>}
          </div>
          {onDismissUploadNotice && (
            <button
              type="button"
              onClick={onDismissUploadNotice}
              aria-label="Dismiss notification"
              className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {(constellationOpen || uploadProgress?.active || demoLoading) && files.length > 0 && (
        <div className="px-3.5 py-3 border-b border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/80 dark:bg-[#0D1017] space-y-2.5 max-h-[480px] overflow-y-auto shrink-0">
          <FileConstellationPanel
            sourceLabel={sourceLabel}
            files={files}
            activeFilePath={activeFilePath}
            analyzing={analyzing}
            report={report}
            onSelectFile={(path) => {
              onSelectTab(path);
              setConstellationOpen(false);
            }}
          />
          {(uploadProgress?.active || analyzing || demoLoading || report || analysisError) && (
            <ProjectAnalysisPipeline
              uploadProgress={uploadProgress}
              fileCount={files.length}
              analyzing={analyzing}
              demoLoading={demoLoading}
              report={report}
              analysisError={analysisError}
              liveStream={liveStream}
            />
          )}
        </div>
      )}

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
                {(dirtySet.has(tabPath) || tabFile.changed) && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Unsaved changes" />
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

      {/* Active File Repair Workspace Context Banner */}
      {activeFile && (repairedFilePaths.has(activeFile.path) || workspaceViewMode === 'original') && (
        <div className="px-3.5 py-1.5 border-b border-zinc-200/80 dark:border-[#272D36] bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`px-2 py-0.5 rounded font-medium ${
                workspaceViewMode === 'original'
                  ? 'bg-zinc-800 text-white dark:bg-zinc-200 dark:text-zinc-900'
                  : 'bg-emerald-600 text-white'
              }`}
            >
              {workspaceViewMode === 'original' ? 'Original Snapshot (Read-Only)' : 'Repaired Workspace Copy'}
            </span>
            <span className="text-zinc-600 dark:text-[#9BA4B0] truncate">
              {workspaceViewMode === 'original'
                ? 'Preserved unmodified import. Switch to Repaired mode to edit or apply fixes.'
                : 'AI/user repairs applied here; your original imported file remains preserved.'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {activeOriginalFile && activeRepairedFile && activeOriginalFile.content !== activeRepairedFile.content && (
              <button
                type="button"
                onClick={() => setCompareModalOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] text-zinc-700 dark:text-[#F4F6F8] font-medium hover:bg-zinc-100 dark:hover:bg-[#1f252e] cursor-pointer"
              >
                <GitCompare className="w-3 h-3" />
                <span>Compare Original vs Repaired</span>
              </button>
            )}
            {onRevertFileToOriginal && repairedFilePaths.has(activeFile.path) && (
              <button
                type="button"
                onClick={() => onRevertFileToOriginal(activeFile.path)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200 font-medium hover:bg-amber-500/20 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Revert File</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Code Editor Canvas (+ Optional Sandboxed Live Preview for HTML/SVG) */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeFile ? (
          (() => {
            const lowerActive = activeFile.path.toLowerCase();
            const isPreviewable =
              lowerActive.endsWith('.html') ||
              lowerActive.endsWith('.htm') ||
              lowerActive.endsWith('.svg');
            const showPreviewPane = isPreviewable && previewOpen;
            return (
              <div className={`flex-1 min-h-0 grid ${showPreviewPane ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'} overflow-hidden`}>
                <CodeEditorCanvas
                  file={activeFile}
                  findings={report?.findings || []}
                  selectedFindingId={selectedFinding?.id ?? null}
                  highlightLine={highlightLine}
                  editMode={workspaceViewMode === 'original' ? false : editMode}
                  isDirty={dirtySet.has(activeFile.path)}
                  canPreview={isPreviewable}
                  previewOpen={previewOpen}
                  onTogglePreview={() => setPreviewOpen((p) => !p)}
                  onSaveFile={
                    onSaveFile && workspaceViewMode !== 'original'
                      ? () => onSaveFile(activeFile.path)
                      : undefined
                  }
                  onToggleEditMode={() => {
                    if (workspaceViewMode === 'original' && onChangeWorkspaceViewMode) {
                      onChangeWorkspaceViewMode('repaired');
                      setEditMode(true);
                    } else {
                      setEditMode((prev) => !prev);
                    }
                  }}
                  onChangeContent={(nextContent) => {
                    if (workspaceViewMode !== 'original') {
                      onUpdateFileContent(activeFile.path, nextContent);
                    }
                  }}
                  onSelectFinding={onSelectFinding}
                  onDropFiles={onUploadFiles}
                />
                {showPreviewPane && (
                  <div className="flex flex-col min-h-0 border-t lg:border-t-0 lg:border-l border-zinc-200 dark:border-[#272D36] bg-white">
                    <div className="px-3 py-1.5 border-b border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] flex items-center justify-between text-[11px] text-zinc-500">
                      <span>Sandboxed Preview · {activeFile.name}</span>
                      <button
                        type="button"
                        onClick={() => setPreviewOpen(false)}
                        className="hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <iframe
                      title={`Preview ${activeFile.name}`}
                      sandbox="allow-scripts"
                      srcDoc={
                        lowerActive.endsWith('.svg')
                          ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff">${activeFile.content}</body></html>`
                          : activeFile.content
                      }
                      className="flex-1 w-full bg-white border-0"
                    />
                  </div>
                )}
              </div>
            );
          })()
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
            regenerating={generatingFixId === fixPreview.findingId}
            onConfirmApply={onConfirmApplyFix}
            onRegenerate={(curFix) => {
              const matched = report?.findings.find((f) => f.id === curFix.findingId);
              if (matched) {
                onRequestFix(matched, {
                  regenerate: true,
                  instruction:
                    curFix.validation && !curFix.validation.valid && curFix.validation.errors.length > 0
                      ? `Fix validation errors: ${curFix.validation.errors.join('; ')}`
                      : undefined,
                });
              }
            }}
            onReject={(curFix) => {
              if (onRejectFix) onRejectFix(curFix);
              else onDiscardFix();
            }}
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
                {report.tokenUsage && report.tokenUsage.totalTokens > 0
                  ? ` · ${report.tokenUsage.totalTokens.toLocaleString()} tok`
                  : ''}
                {typeof report.overallConfidence === 'number'
                  ? ` · ${Math.round(report.overallConfidence * 100)}% conf`
                  : ''}
                {report.cacheHits > 0 ? ` · ${report.cacheHits} cached` : ''}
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

            {analyzing ? (
              <div className="p-3.5 overflow-y-auto space-y-3">
                <ProjectAnalysisPipeline
                  uploadProgress={uploadProgress}
                  fileCount={files.length}
                  analyzing
                  demoLoading={demoLoading}
                  report={report}
                  analysisError={analysisError}
                  liveStream={liveStream}
                />

                {liveStream && liveStream.liveFindings.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-medium text-zinc-600 dark:text-[#9BA4B0]">
                      <span>Live detected issues ({liveStream.liveFindings.length})</span>
                      <span>Click any finding to inspect in editor</span>
                    </div>
                    <div className="divide-y divide-zinc-200/70 dark:divide-[#272D36] rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-white/80 dark:bg-[#111419]/85 overflow-hidden">
                      {liveStream.liveFindings.map((finding) => {
                        const accentClass =
                          finding.agent === 'security'
                            ? 'border-l-2 border-l-rose-500/80'
                            : finding.agent === 'performance'
                              ? 'border-l-2 border-l-sky-500/80'
                              : 'border-l-2 border-l-emerald-500/80';
                        return (
                          <div
                            key={finding.id}
                            onClick={() => onSelectFinding(finding)}
                            className={`px-3 py-2.5 cursor-pointer hover:bg-zinc-100/80 dark:hover:bg-[#171B22] transition-colors prism-finding-card-reveal ${accentClass}`}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${SEVERITY_PILL[finding.severity]}`}
                              >
                                {finding.severity}
                              </span>
                              <span className="text-[10px] font-medium uppercase px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0]">
                                {finding.agent}
                              </span>
                              <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                                {finding.title}
                              </span>
                              <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#9BA4B0]">
                                {finding.filePath}:{finding.startLine}
                              </span>
                            </div>
                            <p className="text-[11.5px] text-zinc-600 dark:text-[#F4F6F8]/85 mt-1 leading-relaxed">
                              {finding.explanation || finding.description}
                            </p>
                            {finding.recommendation && (
                              <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0] mt-1">
                                <strong className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
                                  Recommended Fix:
                                </strong>{' '}
                                {finding.recommendation}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : !report ? (
              <div className="px-4 py-5 text-xs text-zinc-500 dark:text-[#9BA4B0] text-center space-y-2">
                <p>
                  Click <strong>Run Code Review</strong> above to execute Coordinator, Security, Secret, Performance, Quality, and OSV.dev dependency analysis.
                </p>
                <p className="text-[11px] opacity-80">
                  Uses PRISM built-in SAST &amp; Secret rule engines, live OSV.dev advisory API, and multi-agent LLM verification.
                </p>
              </div>
            ) : (
              <>
                {/* Multi-Agent & Coordinator Execution Telemetry Bar */}
                {(report.agentStatuses || report.coordinatorStatus) && (
                  <div className="px-3 py-2 border-b border-zinc-200/70 dark:border-[#272D36] bg-zinc-100/60 dark:bg-[#151518] flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[...(report.agentStatuses || []), ...(report.coordinatorStatus ? [report.coordinatorStatus] : [])].map(
                        (st: AgentExecutionSummary) => {
                          const pillStyle =
                            st.status === 'completed'
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : st.status === 'failed'
                                ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                : st.status === 'partial'
                                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                  : 'border-zinc-300 dark:border-[#272D36] bg-white/60 dark:bg-[#171B22] text-zinc-600 dark:text-[#9BA4B0]';
                          const labelMap: Record<string, string> = {
                            security: 'Security',
                            performance: 'Performance',
                            quality: 'Quality',
                            dependencies: 'OSV Deps',
                            coordinator: 'Coordinator',
                          };
                          return (
                            <span
                              key={st.agent}
                              title={st.error || st.note || `${st.provider} · ${st.model} · ${st.durationMs}ms · ${st.totalTokens} tok`}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-medium ${pillStyle}`}
                            >
                              <span>{labelMap[st.agent] || st.agent}:</span>
                              <span className="uppercase">{st.status}</span>
                              {st.model && st.model !== 'none' && (
                                <span className="font-mono-dev opacity-75 hidden md:inline">
                                  ({st.model.split('/').pop()})
                                </span>
                              )}
                            </span>
                          );
                        },
                      )}
                    </div>

                    {githubMeta?.pullNumber && onPublishPrReview && report.findings.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPrPublishOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[11px] font-medium hover:bg-sky-500/20 cursor-pointer shrink-0"
                      >
                        <GitPullRequest className="w-3 h-3" />
                        <span>Publish to PR #{githubMeta.pullNumber}</span>
                      </button>
                    )}
                  </div>
                )}

                {report.aiNotice && (
                  <div className="px-3.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200 bg-amber-500/10 border-b border-amber-500/20 flex items-center gap-1.5 shrink-0">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{report.aiNotice}</span>
                  </div>
                )}

                {/* Human-Confirmed GitHub PR Publish Drawer */}
                {prPublishOpen && githubMeta?.pullNumber && onPublishPrReview && (
                  <div className="px-3.5 py-2.5 border-b border-sky-500/25 bg-sky-500/[0.06] space-y-2 text-xs shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-zinc-900 dark:text-white">
                        Human Approval Required — Publish Review Comments to {githubMeta.owner}/{githubMeta.repo} #{githubMeta.pullNumber}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPrPublishOpen(false)}
                        className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <p className="text-[11px] text-zinc-600 dark:text-zinc-300">
                      Posts selected findings as non-blocking PR comments (`COMMENT` only; never auto-approves or merges). Duplicate comments are skipped automatically.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="password"
                        value={prToken}
                        onChange={(e) => setPrToken(e.target.value)}
                        placeholder="GitHub PAT with pull_requests:write (or leave blank if server token set)"
                        className="flex-1 min-w-[220px] px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#141416] text-[11px] font-mono-dev text-zinc-900 dark:text-white"
                      />
                      <button
                        type="button"
                        disabled={prPublishing}
                        onClick={async () => {
                          if (prPublishing) return;
                          setPrPublishing(true);
                          setPrPublishError(null);
                          setPrPublishResult(null);
                          try {
                            const chosen = report.findings
                              .filter((f) => prSelectedIds[f.id])
                              .slice(0, 25)
                              .map((f) => ({
                                findingId: f.id,
                                filePath: f.filePath,
                                line: f.startLine,
                                body: `**[${f.severity.toUpperCase()}] ${f.title}** (${f.source || f.tool})\n\n${f.explanation || f.description}\n\n**Recommendation:** ${f.recommendation}`,
                              }));
                            const summaryBody =
                              report.aiSummary ||
                              `PRISM AI Multi-Agent Review: ${report.summaryCounts.critical} critical, ${report.summaryCounts.high} high, ${report.summaryCounts.medium} medium, ${report.summaryCounts.low} low.`;
                            const res = await onPublishPrReview({
                              repository: `${githubMeta.owner}/${githubMeta.repo}`,
                              pullNumber: githubMeta.pullNumber!,
                              summaryBody,
                              comments: chosen,
                              humanApproved: true,
                              token: prToken.trim() || undefined,
                            });
                            setPrPublishResult(res);
                          } catch (err) {
                            setPrPublishError(
                              err instanceof Error ? err.message : 'Unable to publish PR review comments.',
                            );
                          } finally {
                            setPrPublishing(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-[11px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        {prPublishing && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>
                          Confirm &amp; Publish ({report.findings.filter((f) => prSelectedIds[f.id]).length})
                        </span>
                      </button>
                    </div>
                    {prPublishError && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400">{prPublishError}</p>
                    )}
                    {prPublishResult && (
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                        {prPublishResult.message}
                        {prPublishResult.htmlUrl && (
                          <> · <a href={prPublishResult.htmlUrl} target="_blank" rel="noreferrer" className="underline">View on GitHub</a></>
                        )}
                      </p>
                    )}
                  </div>
                )}

                {/* 5 Severity Summary Cards + Filters */}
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

                {/* Project-Wide AI Repair Workflow Strip */}
                {report.findings.length > 0 && (
                  <div className="px-3 py-2 border-b border-zinc-200/70 dark:border-[#272D36] bg-sky-500/[0.04] flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                        <Wrench className="w-3.5 h-3.5 text-sky-500" />
                        <span>AI Repair Workflow</span>
                      </span>
                      {repairBatchProgress?.active ? (
                        <span className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-300 font-medium">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>
                            Generating {repairBatchProgress.completed}/{repairBatchProgress.total}
                            {repairBatchProgress.currentFindingTitle
                              ? ` · ${repairBatchProgress.currentFindingTitle}`
                              : ''}
                          </span>
                        </span>
                      ) : (
                        <span className="text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                          {ledgerStats.readyValidFixes.length} ready · {ledgerStats.applied} applied · {ledgerStats.rejected} rejected
                          {repairedFilePaths.size > 0 ? ` · ${repairedFilePaths.size} file(s) repaired` : ''}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {repairBatchProgress?.active ? (
                        onCancelRepairBatch && (
                          <button
                            type="button"
                            onClick={onCancelRepairBatch}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-500/20 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                            <span>Stop Batch</span>
                          </button>
                        )
                      ) : (
                        onRepairAllFindings && (
                          <button
                            type="button"
                            disabled={Boolean(generatingFixId) || analyzing}
                            onClick={onRepairAllFindings}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[11px] font-medium hover:bg-sky-500/20 cursor-pointer disabled:opacity-45"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>Repair All Issues ({report.findings.length})</span>
                          </button>
                        )
                      )}

                      {onApplyBatchFixes && ledgerStats.readyValidFixes.length > 0 && !repairBatchProgress?.active && (
                        <button
                          type="button"
                          disabled={analyzing}
                          onClick={() => onApplyBatchFixes(ledgerStats.readyValidFixes)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-45"
                        >
                          <Check className="w-3 h-3" />
                          <span>Apply Ready Fixes ({ledgerStats.readyValidFixes.length})</span>
                        </button>
                      )}

                      {onResetRepairWorkspace && repairedFilePaths.size > 0 && (
                        <button
                          type="button"
                          onClick={onResetRepairWorkspace}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] text-zinc-600 dark:text-[#9BA4B0] text-[11px] font-medium hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Reset Repairs</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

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
                    title="Static scanning uses PRISM built-in SAST/Secret rule engines + OSV.dev advisory API alongside live Security, Performance, and Quality AI agents."
                    className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]"
                  >
                    <Info className="w-3 h-3 shrink-0" />
                    <span>PRISM SAST + Secrets + OSV.dev + AI</span>
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-[#272D36]">
                  {(report.aiSummary || (report.aiPriorities && report.aiPriorities.length > 0)) &&
                    agentFilter === 'all' &&
                    severityFilter === 'all' && (
                      <div className="px-3.5 py-2.5 bg-sky-500/[0.06] text-xs text-zinc-700 dark:text-[#F4F6F8] space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300">
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>AI Coordinator Triage</span>
                          </div>
                          <div className="flex items-center gap-2">
                            {typeof report.dismissedFindingsCount === 'number' && report.dismissedFindingsCount > 0 && (
                              <span className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]">
                                {report.dismissedFindingsCount} false positive(s) filtered
                              </span>
                            )}
                            {report.providerBadge && (
                              <span className="text-[10.5px] px-2 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 font-medium">
                                {report.providerBadge}
                              </span>
                            )}
                          </div>
                        </div>
                        {report.aiSummary && <p className="leading-relaxed">{report.aiSummary}</p>}
                        {report.aiPriorities && report.aiPriorities.length > 0 && (
                          <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                            {report.aiPriorities.map((p, idx) => (
                              <li key={idx}>{p}</li>
                            ))}
                          </ul>
                        )}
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
                      const fixEntry = fixLedger[finding.id];
                      const readyFix = fixEntry?.fix || null;
                      const confidencePct = normalizeConfidencePct(finding.confidenceScore);
                      const vStatus: FindingVerificationStatus =
                        finding.verificationStatus || 'needs_human_verification';
                      const vLabel =
                        vStatus === 'confirmed'
                          ? 'Confirmed'
                          : vStatus === 'likely'
                            ? 'Likely'
                            : vStatus === 'false_positive'
                              ? 'Dismissed'
                              : 'Needs Verification';
                      const vClass =
                        vStatus === 'confirmed'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : vStatus === 'likely'
                            ? 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                            : 'border-zinc-300 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0]';
                      const hasSecurityTone =
                        finding.agent === 'security' || finding.severity === 'critical';
                      const agentAccent =
                        finding.agent === 'security'
                          ? 'border-l-2 border-l-rose-500/75'
                          : finding.agent === 'performance'
                            ? 'border-l-2 border-l-sky-500/75'
                            : finding.agent === 'quality'
                              ? 'border-l-2 border-l-emerald-500/75'
                              : '';
                      return (
                        <div
                          key={finding.id}
                          onClick={() => onSelectFinding(finding)}
                          className={`px-3.5 py-3 transition-colors cursor-pointer prism-finding-card-reveal ${agentAccent} ${
                            isSel
                              ? hasSecurityTone
                                ? 'bg-rose-500/[0.08] ring-1 ring-inset ring-rose-500/25'
                                : 'bg-amber-500/[0.08]'
                              : hasSecurityTone
                                ? 'hover:bg-rose-500/[0.04]'
                                : 'hover:bg-zinc-100/80 dark:hover:bg-[#171B22]'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {prPublishOpen && (
                                  <input
                                    type="checkbox"
                                    checked={Boolean(prSelectedIds[finding.id])}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) =>
                                      setPrSelectedIds((prev) => ({
                                        ...prev,
                                        [finding.id]: e.target.checked,
                                      }))
                                    }
                                    aria-label={`Select ${finding.title} for PR comment`}
                                    className="rounded border-zinc-300 cursor-pointer"
                                  />
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${SEVERITY_PILL[finding.severity]}`}
                                >
                                  {finding.severity}
                                </span>
                                <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${vClass}`}>
                                  {vLabel}
                                </span>
                                {finding.isChangedLine && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium">
                                    Diff Line
                                  </span>
                                )}
                                <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                                  {finding.title}
                                </span>
                                <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#9BA4B0]">
                                  {finding.filePath}:{finding.startLine}
                                  {finding.endLine > finding.startLine ? `-${finding.endLine}` : ''}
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
                                {fixEntry && fixEntry.status !== 'idle' && (
                                  <span
                                    className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                                      fixEntry.status === 'applied'
                                        ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : fixEntry.status === 'ready'
                                          ? fixEntry.fix?.validation?.valid === false
                                            ? 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                            : 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                                          : fixEntry.status === 'rejected'
                                            ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                            : fixEntry.status === 'error'
                                              ? 'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300'
                                              : 'border-zinc-300 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0]'
                                    }`}
                                  >
                                    {fixEntry.status === 'applied'
                                      ? 'Fix Applied'
                                      : fixEntry.status === 'ready'
                                        ? fixEntry.fix?.validation?.valid === false
                                          ? 'Fix Syntax Error'
                                          : 'Fix Ready'
                                        : fixEntry.status === 'rejected'
                                          ? 'Fix Rejected'
                                          : fixEntry.status === 'error'
                                            ? 'Fix Error'
                                            : 'Generating Fix...'}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11.5px] text-zinc-600 dark:text-[#F4F6F8]/85 leading-relaxed">
                                {finding.explanation || finding.description}
                              </p>

                              {(finding.evidence || finding.snippet) && (
                                <pre className="rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-100/80 dark:bg-[#0B0D10] px-2.5 py-1.5 text-[11px] font-mono-dev text-zinc-800 dark:text-[#F4F6F8] overflow-x-auto">
                                  <code>{finding.evidence || finding.snippet}</code>
                                </pre>
                              )}

                              {finding.impact && finding.impact !== (finding.explanation || finding.description) && (
                                <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                                  <strong className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
                                    Impact:
                                  </strong>{' '}
                                  {finding.impact}
                                </p>
                              )}

                              <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                                <strong className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
                                  Suggested Fix:
                                </strong>{' '}
                                {finding.recommendation}
                              </p>
                              <p className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]/80">
                                Agent: {finding.agent} · {finding.source || finding.tool} · {finding.ruleId}
                                {finding.contributingAgents && finding.contributingAgents.length > 1
                                  ? ` · Corroborated: ${finding.contributingAgents.join(' + ')}`
                                  : ''}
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
                                {readyFix && fixEntry?.status === 'ready' && onPreviewStoredFix ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => onPreviewStoredFix(readyFix)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[11px] font-medium hover:bg-sky-500/20 cursor-pointer"
                                    >
                                      <span>View Diff</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={Boolean(generatingFixId)}
                                      onClick={() => onRequestFix(finding, { regenerate: true })}
                                      title="Regenerate alternative AI fix"
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#171B22] disabled:opacity-45 cursor-pointer"
                                    >
                                      {isFixing ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <RefreshCw className="w-3 h-3" />
                                      )}
                                      <span>Regenerate</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={readyFix.validation?.valid === false || Boolean(generatingFixId)}
                                      onClick={() => onConfirmApplyFix(readyFix)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium disabled:opacity-45 cursor-pointer"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>Apply</span>
                                    </button>
                                    {onRejectFix && (
                                      <button
                                        type="button"
                                        disabled={Boolean(generatingFixId)}
                                        onClick={() => onRejectFix(finding)}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-500/10 cursor-pointer"
                                      >
                                        <X className="w-3 h-3" />
                                        <span>Reject</span>
                                      </button>
                                    )}
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={Boolean(generatingFixId)}
                                    onClick={() =>
                                      onRequestFix(finding, {
                                        regenerate: fixEntry?.status === 'rejected',
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-medium hover:opacity-90 disabled:opacity-45 cursor-pointer"
                                  >
                                    {isFixing ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Wrench className="w-3 h-3" />
                                    )}
                                    <span>
                                      {isFixing
                                        ? 'Fixing...'
                                        : fixEntry?.status === 'rejected'
                                          ? 'Regenerate Fix'
                                          : 'Generate Fix'}
                                    </span>
                                  </button>
                                )}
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

      {activeOriginalFile && activeRepairedFile && (
        <FileComparisonModal
          open={compareModalOpen}
          filePath={activeRepairedFile.path}
          originalContent={activeOriginalFile.content}
          repairedContent={activeRepairedFile.content}
          onClose={() => setCompareModalOpen(false)}
          onRevertFile={
            onRevertFileToOriginal
              ? () => {
                  onRevertFileToOriginal(activeRepairedFile.path);
                  setCompareModalOpen(false);
                }
              : undefined
          }
          onDownloadRepaired={
            onDownloadSingleFile
              ? () => onDownloadSingleFile(activeRepairedFile.path)
              : undefined
          }
        />
      )}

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
      {visualOverlay}
    </div>
  );
};
