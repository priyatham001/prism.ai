import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ClipboardPaste,
  Code2,
  Download,
  FileCode2,
  Files,
  FolderGit2,
  FolderKanban,
  FolderUp,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Layers,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  CodeFinding,
  CodeFindingAgent,
  CodeFindingDecision,
  CodeFindingSeverity,
  CodeFixItemState,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewReport,
  GitHubImportMetadata,
  IndependentVerificationReportUi,
  GitHubPrPublishCommentInput,
  GitHubPrPublishResult,
  RepairBatchProgress,
} from '../../types/contracts';
import { CodeEditorCanvas, FileComparisonModal, FixDiffPreviewCard } from './codeSyntax';
import { FindingsRepairPanel } from './FindingsRepairPanel';
import { FixAllPreviewModal } from './FixAllPreviewModal';
import { IndependentVerificationPanel } from './IndependentVerificationPanel';
import { InitialWorkspaceHero } from './InitialWorkspaceHero';
import { FileExplorerTree } from './FileExplorerTree';
import { formatByteCount } from './uploadConfig';
import { FileConstellationPanel, ProjectAnalysisPipeline } from './ProjectUploadVisuals';
import { EndgameDisintegrationOverlay } from './EndgameDisintegrationOverlay';
import {
  computeRepairDashboardMetrics,
  formatRepairOutcomeLabel,
  getEffectiveRepairStatus,
  type BatchRepairSummaryCounts,
} from './repairUtils';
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
  verifyingFindingId?: string | null;
  fixError: string | null;
  fixLedger?: Record<string, CodeFixItemState>;
  repairBatchProgress?: RepairBatchProgress | null;
  batchPreviewModalOpen?: boolean;
  onSetBatchPreviewModalOpen?: (open: boolean) => void;
  verificationReport?: IndependentVerificationReportUi | null;
  repairCounts?: BatchRepairSummaryCounts | null;
  onDismissVerificationReport?: () => void;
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
  onCancelUpload?: () => void;
  onRemoveFile?: (path: string) => void;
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
  onVerifyFix?: (finding: CodeFinding) => void;
  onRejectFix?: (target: CodeFinding | CodeFixSuggestion) => void;
  onToggleApproveFix?: (findingId: string, approved: boolean) => void;
  onDiscardFix: () => void;
  onPreviewStoredFix?: (fix: CodeFixSuggestion) => void;
  onRepairAllFindings?: () => void;
  onCancelRepairBatch?: () => void;
  onApplyBatchFixes?: (fixes: CodeFixSuggestion[]) => Promise<void> | void;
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

export function buildMarkdownReport(
  report: CodeReviewReport,
  decisions: Record<string, CodeFindingDecision>,
  fixLedger: Record<string, CodeFixItemState> = {},
  files: CodeProjectFile[] = [],
  originalFiles: CodeProjectFile[] = [],
): string {
  const acceptedCount = report.findings.filter((f) => decisions[f.id] === 'accepted').length;
  const rejectedCount = report.findings.filter((f) => decisions[f.id] === 'rejected').length;
  const pendingCount = report.findings.length - acceptedCount - rejectedCount;

  const modifiedPaths: string[] = [];
  if (originalFiles.length > 0 && files.length > 0) {
    const origByPath = new Map(originalFiles.map((f) => [f.path, f.content]));
    for (const f of files) {
      const orig = origByPath.get(f.path);
      if (orig !== undefined && orig !== f.content) modifiedPaths.push(f.path);
    }
  }

  let verifiedFixedCount = 0;
  const unresolvedCounts: Record<CodeFindingSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  for (const f of report.findings) {
    const status = getEffectiveRepairStatus(f, fixLedger[f.id]);
    if (status === 'verified_fixed') {
      verifiedFixedCount += 1;
    } else {
      unresolvedCounts[f.severity] += 1;
    }
  }
  const activeTotal =
    unresolvedCounts.critical +
    unresolvedCounts.high +
    unresolvedCounts.medium +
    unresolvedCounts.low;

  const lines: string[] = [
    `# PRISM AI Multi-Agent Code Review & Repair Report`,
    '',
    `- **Project / Source**: ${report.sourceLabel}`,
    `- **Analyzed At**: ${new Date(report.analyzedAt).toLocaleString()}`,
    `- **Files Scanned**: ${report.filesScanned} (${(report.durationMs / 1000).toFixed(2)}s)`,
    `- **Coordinator Status**: ${report.coordinatorNote || `${report.duplicatesRemoved || 0} duplicates removed`}`,
    `- **Engine**: ${report.providerBadge || 'PRISM AI Multi-Agent Pipeline'}`,
    `- **Human Review Status**: ${acceptedCount} Accepted · ${rejectedCount} Rejected · ${pendingCount} Pending`,
    `- **Repair Verification**: ${verifiedFixedCount} Verified Fixed · ${modifiedPaths.length} File(s) Modified`,
    '',
    `## Active Summary Counts (${verifiedFixedCount} Verified Fixed Excluded from Active Totals)`,
    `- **Active Total**: ${activeTotal} (${report.findings.length} Total Detected)`,
    `- **Critical**: ${unresolvedCounts.critical}`,
    `- **High**: ${unresolvedCounts.high}`,
    `- **Medium**: ${unresolvedCounts.medium}`,
    `- **Low**: ${unresolvedCounts.low}`,
    '',
  ];

  if (modifiedPaths.length > 0) {
    lines.push('## Modified Files in Repaired Workspace', '');
    modifiedPaths.forEach((p) => lines.push(`- \`${p}\``));
    lines.push('');
  }

  if (report.aiSummary) {
    lines.push('## Coordinator Executive Triage', '', report.aiSummary, '');
  }

  lines.push('## Findings & Repair Ledger', '');
  report.findings.forEach((f, idx) => {
    const decision = decisions[f.id] || 'pending';
    const pct = normalizeConfidencePct(f.confidenceScore);
    const ledger = fixLedger[f.id];
    const repairOutcome = getEffectiveRepairStatus(f, ledger);
    lines.push(
      `### ${idx + 1}. [${f.severity.toUpperCase()}] ${f.title}`,
      `- **Agent**: ${f.agent} (${f.tool} / ${f.ruleId})`,
      `- **Location**: \`${f.filePath}:${f.startLine}${f.endLine > f.startLine ? `-${f.endLine}` : ''}\``,
      `- **Confidence**: ${pct}% (${f.confidence})`,
      `- **Human Decision**: ${decision.toUpperCase()}`,
      `- **Repair Status**: ${formatRepairOutcomeLabel(repairOutcome)}`,
      '',
      `**Explanation**: ${f.explanation || f.description}`,
      '',
      `**Suggested Fix**: ${f.recommendation}`,
      '',
      '```',
      f.evidence || f.snippet || '',
      '```',
      '',
    );
    if (ledger?.verification) {
      lines.push(`**Verification Result**: ${ledger.verification.summary}`, '');
    }
  });

  lines.push(
    '---',
    '*Generated by PRISM AI Multi-Agent Code Review & Repair Engine. Human verification required before production deployment.*',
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
  verifyingFindingId = null,
  fixError,
  fixLedger = {},
  repairBatchProgress = null,
  batchPreviewModalOpen = false,
  onSetBatchPreviewModalOpen,
  verificationReport = null,
  repairCounts = null,
  onDismissVerificationReport,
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
  onCancelUpload,
  onRemoveFile,
  uploadProgress = null,
  uploadNotice = null,
  onDismissUploadNotice,
  onRunCodeReview,
  onRunDemoReview,
  onResetWorkspace,
  onSelectFinding,
  onRequestFix,
  onConfirmApplyFix,
  onVerifyFix,
  onRejectFix,
  onToggleApproveFix,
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
  const [reportMenuOpen, setReportMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [agentFilter, setAgentFilter] = useState<'all' | CodeFindingAgent>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | CodeFindingSeverity>('all');
  const [decisions, setDecisions] = useState<Record<string, CodeFindingDecision>>({});
  const [prModalOpen, setPrModalOpen] = useState(false);
  const [prSubmittedNotice, setPrSubmittedNotice] = useState<string | null>(null);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [constellationOpen, setConstellationOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'editor' | 'findings'>('editor');
  const [editorSplitPct, setEditorSplitPct] = useState(54);
  const [workspaceExplorerOpen, setWorkspaceExplorerOpen] = useState(true);
  const [localBatchModalOpen, setLocalBatchModalOpen] = useState(false);

  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const reportMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const dirtySet = useMemo(() => new Set(dirtyPaths), [dirtyPaths]);
  const isBatchModalOpen = onSetBatchPreviewModalOpen
    ? batchPreviewModalOpen
    : localBatchModalOpen;
  const setBatchModalOpen = (next: boolean) => {
    if (onSetBatchPreviewModalOpen) onSetBatchPreviewModalOpen(next);
    else setLocalBatchModalOpen(next);
  };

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
    if (preferredAgentFilter) {
      setAgentFilter(preferredAgentFilter);
    }
  }, [preferredAgentFilter]);

  useEffect(() => {
    if (!plusMenuOpen && !reportMenuOpen && !moreMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (plusMenuRef.current && !plusMenuRef.current.contains(target)) setPlusMenuOpen(false);
      if (reportMenuRef.current && !reportMenuRef.current.contains(target)) setReportMenuOpen(false);
      if (moreMenuRef.current && !moreMenuRef.current.contains(target)) setMoreMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [plusMenuOpen, reportMenuOpen, moreMenuOpen]);

  useEffect(() => {
    if (report) {
      setSeverityFilter('all');
      setDecisions({});
      setPrSubmittedNotice(null);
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

  const verifiedFixedIds = useMemo(() => {
    const set = new Set<string>();
    for (const f of report?.findings || []) {
      if (getEffectiveRepairStatus(f, fixLedger[f.id]) === 'verified_fixed') {
        set.add(f.id);
      }
    }
    return set;
  }, [fixLedger, report?.findings]);

  const metrics = useMemo(
    () => computeRepairDashboardMetrics(report, fixLedger, repairedFilePaths, files),
    [files, fixLedger, repairedFilePaths, report],
  );

  const activeRepairedFile = files.find((f) => f.path === activeFilePath) || null;
  const activeOriginalFile = originalFiles.find((f) => f.path === activeFilePath) || null;
  const activeFile =
    workspaceViewMode === 'original' && activeOriginalFile
      ? activeOriginalFile
      : activeRepairedFile;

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
    const md = buildMarkdownReport(report, decisions, fixLedger, files, originalFiles);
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

  const startSplitResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;

    const onMove = (moveEv: PointerEvent) => {
      const relX = moveEv.clientX - rect.left;
      const pct = (relX / rect.width) * 100;
      setEditorSplitPct(Math.min(72, Math.max(34, Math.round(pct * 10) / 10)));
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
    dividerBefore?: boolean;
  }> = [
    {
      id: 'files',
      label: 'Upload Files',
      subtitle: 'Select one or multiple source files',
      Icon: Upload,
    },
    {
      id: 'folder',
      label: 'Upload Folder',
      subtitle: 'Select an entire directory & nested structure',
      Icon: FolderUp,
    },
    {
      id: 'zip',
      label: 'Upload ZIP',
      subtitle: 'Stream-extract large ZIP archives incrementally',
      Icon: Archive,
    },
    {
      id: 'github',
      label: 'Import GitHub Repository',
      subtitle: 'Connect GitHub, browse repos & branches',
      Icon: FolderGit2,
    },
    {
      id: 'paste',
      label: 'Paste code snippet',
      subtitle: 'Create an inspectable source file',
      Icon: ClipboardPaste,
      dividerBefore: true,
    },
    {
      id: 'diff',
      label: 'Import pull request or diff',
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
      ? { label: 'Loading Demo', tone: 'text-sky-600 dark:text-sky-300 border-sky-500/30 bg-sky-500/10' }
      : analysisError
        ? { label: 'Failed', tone: 'text-rose-600 dark:text-rose-300 border-rose-500/30 bg-rose-500/10' }
        : report
          ? { label: 'Completed', tone: 'text-emerald-600 dark:text-emerald-300 border-emerald-500/30 bg-emerald-500/10' }
          : { label: 'Ready', tone: 'text-zinc-600 dark:text-[#9BA4B0] border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141821]' };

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
            onCancelUpload={onCancelUpload}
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
        aria-label="Code Review Workspace"
        className="flex flex-col h-full min-h-0 bg-white dark:bg-[#080B10]"
      >
        {/* A. COMPACT TOP PROJECT TOOLBAR */}
        <header className="px-3.5 py-2 border-b border-zinc-200/85 dark:border-[#242A34] bg-zinc-50/95 dark:bg-[#0F131A] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              data-testid="toggle-workspace-explorer-btn"
              onClick={() => setWorkspaceExplorerOpen((v) => !v)}
              aria-pressed={workspaceExplorerOpen}
              title={workspaceExplorerOpen ? 'Hide Project Explorer panel' : 'Show Project Explorer panel'}
              className={`hidden lg:inline-flex items-center gap-1 min-h-[32px] px-2 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                workspaceExplorerOpen
                  ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200'
                  : 'border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-zinc-700 dark:text-[#9BA4B0]'
              }`}
            >
              <Files className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Explorer</span>
            </button>

            <div className="relative" ref={plusMenuRef}>
              <button
                type="button"
                onClick={() => setPlusMenuOpen((prev) => !prev)}
                aria-expanded={plusMenuOpen}
                aria-label="Import or add code"
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Import</span>
                <ChevronDown className="w-3 h-3 opacity-60" />
              </button>

              {plusMenuOpen && (
                <div
                  role="menu"
                  className="absolute left-0 top-9 z-50 w-72 rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] shadow-2xl p-1.5 space-y-0.5"
                >
                  {importActions.map(({ id, label, subtitle, Icon, dividerBefore }) => (
                    <React.Fragment key={id}>
                      {dividerBefore && (
                        <div className="my-1 border-t border-zinc-200/80 dark:border-[#242A34]" />
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPlusMenuOpen(false);
                          onTriggerImport(id);
                        }}
                        className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left transition-colors cursor-pointer"
                      >
                        <Icon className="w-4 h-4 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8]">{label}</p>
                          <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8] truncate">
                            {subtitle}
                          </p>
                        </div>
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-xs sm:text-[13px] font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                  {sourceLabel || 'Workspace'}
                </h1>
                <span
                  className={`px-1.5 py-0.5 rounded border text-[10px] font-medium shrink-0 ${pipelineStatus.tone}`}
                >
                  {pipelineStatus.label}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                <span>{files.length} files</span>
                {report?.analyzedAt && (
                  <span>
                    Last review: {new Date(report.analyzedAt).toLocaleTimeString()}
                  </span>
                )}
                {githubMeta && (
                  <button
                    type="button"
                    onClick={onOpenGitHubSync}
                    className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    <GitBranch className="w-3 h-3" />
                    <span>{githubMeta.branch}</span>
                    {githubMeta.pullNumber ? ` · PR #${githubMeta.pullNumber}` : ''}
                  </button>
                )}
                {(dirtyPaths.length > 0 || repairedFilePaths.size > 0) && (
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    {repairedFilePaths.size > 0
                      ? `${repairedFilePaths.size} file(s) repaired`
                      : `${dirtyPaths.length} unsaved`}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onRunCodeReview}
              disabled={analyzing || files.length === 0}
              className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {analyzing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>{analyzing ? 'Analyzing...' : 'Run Code Review'}</span>
            </button>

            {report && (
              <div className="relative" ref={reportMenuRef}>
                <button
                  type="button"
                  onClick={() => setReportMenuOpen((v) => !v)}
                  aria-expanded={reportMenuOpen}
                  className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Download Report</span>
                  <ChevronDown className="w-3 h-3 opacity-60" />
                </button>

                {reportMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-9 z-50 w-52 rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] shadow-2xl p-1 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setReportMenuOpen(false);
                        handleDownloadMarkdownReport();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Markdown Report (.md)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReportMenuOpen(false);
                        handlePrintPdfReport();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print / Save as PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReportMenuOpen(false);
                        setPrModalOpen(true);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Review &amp; Copy PR Comment</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {onDownloadRepairedZip && (
              <button
                type="button"
                onClick={onDownloadRepairedZip}
                title="Download workspace files as ZIP"
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Download ZIP</span>
              </button>
            )}

            {(onResetRepairWorkspace && repairedFilePaths.size > 0) || onResetWorkspace ? (
              <button
                type="button"
                onClick={
                  onResetRepairWorkspace && repairedFilePaths.size > 0
                    ? onResetRepairWorkspace
                    : onResetWorkspace
                }
                title={
                  repairedFilePaths.size > 0
                    ? 'Restore repaired files back to original imported snapshot'
                    : 'Reset workspace'
                }
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-xs font-medium text-zinc-700 dark:text-[#C8D0DC] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">
                  {repairedFilePaths.size > 0 ? 'Reset Repairs' : 'Reset'}
                </span>
              </button>
            ) : null}

            {/* Compact More Actions Dropdown */}
            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setMoreMenuOpen((v) => !v)}
                aria-expanded={moreMenuOpen}
                aria-label="More workspace actions"
                className="inline-flex items-center justify-center min-h-[32px] px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-zinc-700 dark:text-[#F4F6F8] cursor-pointer"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-9 z-50 w-60 rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] shadow-2xl p-1 text-xs space-y-0.5"
                >
                  {onDownloadSingleFile && activeRepairedFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onDownloadSingleFile(activeRepairedFile.path);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span className="truncate">Download {activeRepairedFile.name}</span>
                    </button>
                  )}

                  {onSaveAllFiles && dirtyPaths.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onSaveAllFiles();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left text-emerald-600 dark:text-emerald-400 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Save All Unsaved ({dirtyPaths.length})</span>
                    </button>
                  )}

                  {onChangeWorkspaceViewMode && (repairedFilePaths.size > 0 || workspaceViewMode === 'original') && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onChangeWorkspaceViewMode(
                          workspaceViewMode === 'repaired' ? 'original' : 'repaired',
                        );
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left cursor-pointer"
                    >
                      <GitCompare className="w-3.5 h-3.5" />
                      <span>
                        Switch to {workspaceViewMode === 'repaired' ? 'Original Snapshot' : 'Repaired Workspace'}
                      </span>
                    </button>
                  )}

                  {activeOriginalFile && activeRepairedFile && activeOriginalFile.content !== activeRepairedFile.content && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setCompareModalOpen(true);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left cursor-pointer"
                    >
                      <GitCompare className="w-3.5 h-3.5 text-emerald-500" />
                      <span>Compare Original vs Repaired</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setConstellationOpen((prev) => !prev);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5 text-indigo-400" />
                    <span>{constellationOpen ? 'Hide Constellation' : 'Show Constellation Map'}</span>
                  </button>

                  {githubMeta && onOpenGitHubSync && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onOpenGitHubSync();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-sky-400" />
                      <span>GitHub Branch &amp; Sync</span>
                    </button>
                  )}

                  {onRunDemoReview && (
                    <button
                      type="button"
                      disabled={demoLoading || analyzing}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onRunDemoReview('all');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#1B212E] text-left text-sky-600 dark:text-sky-400 cursor-pointer disabled:opacity-45"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{demoLoading ? 'Loading Demo...' : 'Load Demo Vulnerable Project'}</span>
                    </button>
                  )}

                  {onResetWorkspace && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onResetWorkspace();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-rose-500/10 text-left text-rose-600 dark:text-rose-400 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Clear Workspace &amp; Start Over</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Upload / Import Progress & Notice Bars */}
        {uploadProgress?.active && (
          <div
            data-testid="workspace-upload-progress"
            role="status"
            aria-live="polite"
            className="px-3.5 py-2 border-b border-sky-500/25 bg-sky-500/[0.07] text-xs space-y-1.5 text-sky-800 dark:text-sky-200 shrink-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 min-w-0 truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span className="font-medium truncate">{uploadProgress.label}</span>
              </span>
              <div className="flex items-center gap-2.5 text-[11px] font-mono-dev tabular-nums shrink-0">
                <span>
                  {uploadProgress.processed}/{uploadProgress.total} files
                </span>
                {typeof uploadProgress.uploadedBytes === 'number' && uploadProgress.uploadedBytes > 0 && (
                  <span>
                    {formatByteCount(uploadProgress.uploadedBytes)}
                    {typeof uploadProgress.totalBytes === 'number' && uploadProgress.totalBytes > 0
                      ? ` / ${formatByteCount(uploadProgress.totalBytes)}`
                      : ''}
                  </span>
                )}
                {typeof uploadProgress.extractedBytes === 'number' && uploadProgress.extractedBytes > 0 && (
                  <span>Extracted {formatByteCount(uploadProgress.extractedBytes)}</span>
                )}
                <span className="font-semibold">{uploadProgress.percent}%</span>
                {onCancelUpload && (
                  <button
                    type="button"
                    onClick={onCancelUpload}
                    className="px-2 py-0.5 rounded border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 font-sans text-[10.5px] font-medium hover:bg-rose-500/20 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
            <div className="h-1 w-full rounded-full bg-sky-500/20 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-sky-500 transition-all duration-150"
                style={{ width: `${Math.max(4, Math.min(100, uploadProgress.percent))}%` }}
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

        {/* Optional File Constellation Drawer */}
        {(constellationOpen || uploadProgress?.active || demoLoading) && (
          <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] space-y-2 max-h-[380px] overflow-y-auto shrink-0">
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
            {(uploadProgress?.active || demoLoading) && (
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

        {/* B. COMPACT ANALYSIS OVERVIEW — 5 SEVERITY SUMMARY CARDS */}
        <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#0B0E14] shrink-0">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {(
              [
                {
                  id: 'all' as const,
                  label: 'Total Findings',
                  count: metrics.totalUnresolved,
                  subtext:
                    metrics.verifiedFixedCount > 0
                      ? `${metrics.verifiedFixedCount} verified fixed`
                      : report
                        ? `${report.filesScanned} files scanned`
                        : 'Run review',
                  tone: 'border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] text-zinc-950 dark:text-[#F4F6F8]',
                  activeRing: 'ring-1 ring-inset ring-sky-500/70 border-sky-500/50',
                },
                {
                  id: 'critical' as const,
                  label: 'Critical',
                  count: metrics.unresolvedCounts.critical,
                  subtext: 'Immediate risk',
                  tone: 'border-rose-500/25 bg-rose-500/[0.07] text-rose-600 dark:text-rose-400',
                  activeRing: 'ring-1 ring-inset ring-rose-500/80 border-rose-500/60',
                },
                {
                  id: 'high' as const,
                  label: 'High',
                  count: metrics.unresolvedCounts.high,
                  subtext: 'Priority fix',
                  tone: 'border-orange-500/25 bg-orange-500/[0.07] text-orange-600 dark:text-orange-400',
                  activeRing: 'ring-1 ring-inset ring-orange-500/80 border-orange-500/60',
                },
                {
                  id: 'medium' as const,
                  label: 'Medium',
                  count: metrics.unresolvedCounts.medium,
                  subtext: 'Moderate risk',
                  tone: 'border-amber-500/25 bg-amber-500/[0.07] text-amber-700 dark:text-amber-300',
                  activeRing: 'ring-1 ring-inset ring-amber-500/80 border-amber-500/60',
                },
                {
                  id: 'low' as const,
                  label: 'Low',
                  count: metrics.unresolvedCounts.low,
                  subtext: 'Hardening',
                  tone: 'border-sky-500/25 bg-sky-500/[0.07] text-sky-600 dark:text-sky-400',
                  activeRing: 'ring-1 ring-inset ring-sky-500/80 border-sky-500/60',
                },
              ]
            ).map((card) => {
              const isActive = severityFilter === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => {
                    const next = card.id === 'all' || severityFilter === card.id ? 'all' : card.id;
                    setSeverityFilter(next);
                    setMobilePane('findings');
                  }}
                  aria-pressed={isActive}
                  className={`rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${card.tone} ${
                    isActive ? card.activeRing : 'hover:brightness-105'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-medium uppercase tracking-wider opacity-80">
                      {card.label}
                    </span>
                    <span className="text-base font-semibold tabular-nums leading-none">
                      {report ? card.count : '—'}
                    </span>
                  </div>
                  <p className="text-[10px] text-zinc-500 dark:text-[#8E98A8] mt-1 truncate">
                    {card.subtext}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {(report?.deterministicSummary || verificationReport) && (
          <div className="px-3.5 py-2 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#0B0E14] shrink-0">
            {report?.deterministicSummary && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-semibold text-zinc-800 dark:text-[#E6EBF2]">
                    Health {report.deterministicSummary.overallHealthScore}/100
                  </span>
                  <span>Security {report.deterministicSummary.securityScore}</span>
                  <span>Performance {report.deterministicSummary.performanceScore}</span>
                  <span>Quality {report.deterministicSummary.qualityScore}</span>
                  <span>Dependency {report.deterministicSummary.dependencyScore}</span>
                </div>
                <span className="text-[10.5px]">
                  Deterministic Pipeline (externalLlmUsed: false)
                  {report.deterministicSummary.deduplicatedCount > 0
                    ? ` · ${report.deterministicSummary.deduplicatedCount} merged`
                    : ''}
                </span>
              </div>
            )}
            {verificationReport && (
              <IndependentVerificationPanel
                report={verificationReport}
                repairCounts={repairCounts}
                onDismiss={onDismissVerificationReport}
              />
            )}
          </div>
        )}

        {/* Mobile / Tablet Pane Switcher */}
        <div className="lg:hidden px-3.5 py-1.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0F131A] flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setMobilePane('editor')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              mobilePane === 'editor'
                ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                : 'text-zinc-600 dark:text-[#9BA4B0]'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Source Editor</span>
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('findings')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              mobilePane === 'findings'
                ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                : 'text-zinc-600 dark:text-[#9BA4B0]'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Findings ({metrics.totalUnresolved})</span>
          </button>
        </div>

        {/* C. MAIN WORKSPACE — THREE-PANEL SPLIT LAYOUT (PROJECT EXPLORER | EDITOR | FINDINGS) */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {workspaceExplorerOpen && (
            <aside
              data-testid="workspace-project-explorer"
              aria-label="Project File Explorer"
              className="hidden lg:flex w-60 shrink-0 flex-col min-h-0 border-r border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/85 dark:bg-[#0B0E14]"
            >
              <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-[#242A34] flex items-center justify-between gap-2 shrink-0">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                  Project Explorer
                </span>
                <span className="text-[10.5px] font-mono-dev text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                  {files.length}
                </span>
              </div>
              <div className="flex-1 min-h-0 p-2 flex flex-col overflow-hidden">
                <FileExplorerTree
                  files={files}
                  activeFilePath={activeFilePath}
                  findings={report?.findings || []}
                  onSelectFile={(fp) => onSelectTab(fp)}
                  onRemoveFile={onRemoveFile}
                  maxHeightClass="flex-1 min-h-0"
                />
              </div>
            </aside>
          )}

          <div
            ref={splitContainerRef}
            className="flex-1 min-w-0 min-h-0 flex flex-col lg:flex-row overflow-hidden"
          >
            {/* CENTER PANEL: SOURCE CODE EDITOR */}
          <div
            style={{ ['--split-w' as string]: `${editorSplitPct}%` }}
            className={`${
              mobilePane === 'editor' ? 'flex' : 'hidden lg:flex'
            } lg:w-[var(--split-w)] min-w-0 min-h-0 flex-1 lg:flex-none flex-col overflow-hidden bg-white dark:bg-[#080B10]`}
          >
            {/* Open File Tabs */}
            {openTabs.length > 0 && (
              <div
                role="tablist"
                aria-label="Open files"
                className="flex items-center gap-0.5 overflow-x-auto border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-100/75 dark:bg-[#0F131A] px-2 pt-1.5 shrink-0"
              >
                {openTabs.map((tabPath) => {
                  const tabFile = files.find((f) => f.path === tabPath);
                  if (!tabFile) return null;
                  const active = tabPath === activeFilePath;
                  const activeIssueCount =
                    report?.findings.filter(
                      (f) => f.filePath === tabPath && !verifiedFixedIds.has(f.id),
                    ).length || 0;

                  return (
                    <div
                      key={tabPath}
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSelectTab(tabPath)}
                      className={`group flex items-center gap-1.5 px-2.5 py-1.5 rounded-t-lg text-xs cursor-pointer border-x border-t transition-colors shrink-0 max-w-[200px] ${
                        active
                          ? 'bg-white dark:bg-[#0B0D10] border-zinc-200/80 dark:border-[#242A34] text-zinc-950 dark:text-[#F4F6F8] font-medium'
                          : 'bg-transparent border-transparent text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-800 dark:hover:text-[#F4F6F8]'
                      }`}
                    >
                      <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{tabFile.name}</span>
                      {(dirtySet.has(tabPath) || tabFile.changed) && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                          title="Unsaved or modified changes"
                        />
                      )}
                      {activeIssueCount > 0 && (
                        <span className="text-[10px] font-mono-dev px-1 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 tabular-nums">
                          {activeIssueCount}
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

            {/* Snapshot Indicator Banner when file was modified */}
            {activeFile && (repairedFilePaths.has(activeFile.path) || workspaceViewMode === 'original') && (
              <div className="px-3.5 py-1.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-emerald-500/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
                <span className="font-medium text-zinc-800 dark:text-[#E5E9F0]">
                  {workspaceViewMode === 'original'
                    ? 'Viewing Original Snapshot (Read-Only)'
                    : 'Repaired Workspace Copy — original preserved'}
                </span>
                <div className="flex items-center gap-1.5">
                  {activeOriginalFile && activeRepairedFile && activeOriginalFile.content !== activeRepairedFile.content && (
                    <button
                      type="button"
                      onClick={() => setCompareModalOpen(true)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1B212E] cursor-pointer"
                    >
                      <GitCompare className="w-3 h-3" />
                      <span>Compare Diff</span>
                    </button>
                  )}
                  {onRevertFileToOriginal && repairedFilePaths.has(activeFile.path) && (
                    <button
                      type="button"
                      onClick={() => onRevertFileToOriginal(activeFile.path)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Revert File</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Main Code Canvas (+ Optional Sandboxed HTML/SVG Preview) */}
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
                    <div
                      className={`flex-1 min-h-0 grid ${
                        showPreviewPane ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
                      } overflow-hidden`}
                    >
                      <CodeEditorCanvas
                        file={activeFile}
                        findings={report?.findings || []}
                        selectedFindingId={selectedFinding?.id ?? null}
                        highlightLine={highlightLine}
                        editMode={workspaceViewMode === 'original' ? false : editMode}
                        isDirty={dirtySet.has(activeFile.path)}
                        verifiedFixedIds={verifiedFixedIds}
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
                        onSelectFinding={(f) => {
                          onSelectFinding(f);
                          setMobilePane('findings');
                        }}
                        onDropFiles={onUploadFiles}
                      />

                      {showPreviewPane && (
                        <div className="flex flex-col min-h-0 border-t xl:border-t-0 xl:border-l border-zinc-200 dark:border-[#242A34] bg-white">
                          <div className="px-3 py-1.5 border-b border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] flex items-center justify-between text-[11px] text-zinc-500">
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
                <div className="flex-1 flex items-center justify-center p-6 text-xs text-zinc-500 dark:text-[#8E98A8]">
                  Select any file from the File Explorer to inspect or edit it.
                </div>
              )}

              {fixPreview && (
                <FixDiffPreviewCard
                  fix={fixPreview}
                  finding={report?.findings.find((f) => f.id === fixPreview.findingId) || null}
                  currentFiles={files}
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
          </div>

          {/* ADJUSTABLE HORIZONTAL SPLIT HANDLE */}
          <div
            onPointerDown={startSplitResize}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize editor and findings panels"
            title="Drag horizontally to resize panels"
            className="hidden lg:flex w-1.5 shrink-0 items-center justify-center bg-zinc-200/75 dark:bg-[#1E242E] hover:bg-sky-500/70 transition-colors cursor-col-resize select-none"
          >
            <span className="w-[2px] h-10 rounded-full bg-zinc-400/60 dark:bg-zinc-600/80" />
          </div>

          {/* RIGHT PANEL: DEDICATED FINDINGS, INSPECTION & REPAIR PANEL */}
          <div
            className={`${
              mobilePane === 'findings' ? 'flex' : 'hidden lg:flex'
            } flex-1 min-w-0 min-h-0 flex-col overflow-hidden`}
          >
            <FindingsRepairPanel
              files={files}
              repairedFilePaths={repairedFilePaths}
              report={report}
              analyzing={analyzing}
              demoLoading={demoLoading}
              analysisError={analysisError}
              uploadProgress={uploadProgress}
              liveStream={liveStream}
              severityFilter={severityFilter}
              onSeverityFilterChange={setSeverityFilter}
              agentFilter={agentFilter}
              onAgentFilterChange={setAgentFilter}
              selectedFinding={selectedFinding}
              onSelectFinding={onSelectFinding}
              decisions={decisions}
              onSetDecision={handleSetDecision}
              fixLedger={fixLedger}
              generatingFixId={generatingFixId}
              verifyingFindingId={verifyingFindingId}
              fixError={fixError}
              repairBatchProgress={repairBatchProgress}
              metrics={metrics}
              githubMeta={githubMeta}
              onRequestFix={onRequestFix}
              onConfirmApplyFix={onConfirmApplyFix}
              onVerifyFix={onVerifyFix}
              onRejectFix={onRejectFix}
              onDiscardFixError={onDiscardFix}
              onPreviewStoredFix={onPreviewStoredFix}
              onStartFixAllWorkflow={onRepairAllFindings}
              onOpenBatchPreviewModal={() => setBatchModalOpen(true)}
              onCancelRepairBatch={onCancelRepairBatch}
              onRevertFileToOriginal={onRevertFileToOriginal}
              onViewFullDiff={(targetPath) => {
                onSelectTab(targetPath);
                setCompareModalOpen(true);
              }}
              onAskAiAboutFinding={onAskAiAboutFinding}
              onPublishPrReview={onPublishPrReview}
            />
          </div>
          </div>
        </div>

        {/* Batch Fix All Step 3–5 Preview & Application Modal */}
        <FixAllPreviewModal
          open={isBatchModalOpen}
          files={files}
          dirtyPaths={dirtyPaths}
          findings={report?.findings || []}
          fixLedger={fixLedger}
          batchProgress={repairBatchProgress}
          onClose={() => setBatchModalOpen(false)}
          onToggleApprove={onToggleApproveFix}
          onApplyApprovedFixes={async (approvedFixes) => {
            if (onApplyBatchFixes) {
              await onApplyBatchFixes(approvedFixes);
            }
          }}
        />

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
            <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] shadow-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                    Pull Request Review Summary
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-[#8E98A8] mt-0.5">
                    Includes unresolved findings, accepted/rejected decisions, and verified repair results.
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
                  <p className="text-[10.5px] text-rose-700 dark:text-rose-300">Dismissed</p>
                  <p className="text-base font-semibold text-rose-800 dark:text-rose-200 tabular-nums">
                    {decisionCounts.rejected}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] p-2.5">
                  <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">Verified Fixed</p>
                  <p className="text-base font-semibold text-zinc-900 dark:text-[#F4F6F8] tabular-nums">
                    {metrics.verifiedFixedCount}
                  </p>
                </div>
              </div>

              <textarea
                readOnly
                rows={8}
                value={buildMarkdownReport(report, decisions, fixLedger, files, originalFiles)}
                className="w-full rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#080B10] p-3 font-mono-dev text-[11px] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none"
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
                  className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#242A34] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1B212E] cursor-pointer"
                >
                  Download .md
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        buildMarkdownReport(report, decisions, fixLedger, files, originalFiles),
                      );
                      setPrSubmittedNotice('Review markdown copied to clipboard.');
                    } catch {
                      setPrSubmittedNotice('Report ready to download above.');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-semibold hover:opacity-90 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Copy PR Comment</span>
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
