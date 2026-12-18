import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ClipboardPaste,
  Code2,
  Download,
  FileCode2,
  FolderGit2,
  FolderKanban,
  FolderTree,
  FolderUp,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Layers,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Upload,
  UploadCloud,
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
  GitHubPrPublishCommentInput,
  GitHubPrPublishResult,
  RepairBatchProgress,
} from '../../types/contracts';
import { AgentDetailModal } from './AgentDetailModal';
import type { PrimaryAgentId } from './AgentIntelligenceBoard';
import { AnalysisDashboardDrawer } from './AnalysisDashboardDrawer';
import { AnalysisProgressWidget } from './AnalysisProgressWidget';
import { CodeEditorCanvas, FileComparisonModal, FixDiffPreviewCard } from './codeSyntax';
import { EndgameDisintegrationOverlay } from './EndgameDisintegrationOverlay';
import { FileExplorerTree } from './FileExplorerTree';
import { FindingsRepairPanel } from './FindingsRepairPanel';
import { FixAllPreviewModal } from './FixAllPreviewModal';
import { InitialWorkspaceHero } from './InitialWorkspaceHero';
import { FileConstellationPanel } from './ProjectUploadVisuals';
import {
  computeRepairDashboardMetrics,
  formatRepairOutcomeLabel,
  getEffectiveRepairStatus,
} from './repairUtils';
import { extractRealProjectStructure, type EndgameVisualSession } from './uploadMetadata';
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
  onDismissVisualSession?: () => void;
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
  preferredAgentFilter?: 'all' | CodeFindingAgent;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onRemoveFile?: (path: string) => void;
  onUpdateFileContent: (path: string, nextContent: string) => void;
  dirtyPaths?: string[];
  onSaveFile?: (path: string) => void;
  onSaveAllFiles?: () => void;
  onOpenGitHubSync?: () => void;
  onOpenGitHubPush?: () => void;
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
  onVerifyFix?: (finding: CodeFinding) => void;
  onRejectFix?: (target: CodeFinding | CodeFixSuggestion) => void;
  onToggleApproveFix?: (findingId: string, approved: boolean) => void;
  onDiscardFix: () => void;
  onPreviewStoredFix?: (fix: CodeFixSuggestion) => void;
  onRepairAllFindings?: (selectedFindingIds?: string[]) => void;
  onCancelRepairBatch?: () => void;
  onApplyBatchFixes?: (fixes: CodeFixSuggestion[]) => Promise<void> | void;
  onRevertFileToOriginal?: (path: string) => void;
  onResetRepairWorkspace?: () => void;
  onDownloadSingleFile?: (path?: string) => void;
  onDownloadRepairedZip?: () => void;
  onAskAiAboutFinding: (finding: CodeFinding) => void;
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

  const sanitizeReportEngineLabel = (badge?: string) => {
    if (!badge || /gemini|groq|openrouter|nvidia|mistral|cloudflare|sambanova|osv/i.test(badge)) {
      return 'PRISM AI Multi-Agent Pipeline';
    }
    return badge;
  };
  const sanitizeFindingTool = (tool: string) => {
    if (/osv\.dev/i.test(tool)) return 'PRISM Dependency Audit';
    if (/gemini|groq|openrouter|nvidia|mistral|cloudflare|sambanova/i.test(tool)) {
      return 'PRISM Agent Engine';
    }
    return tool;
  };

  const lines: string[] = [
    `# PRISM AI Multi-Agent Code Review & Repair Report`,
    '',
    `- **Project / Source**: ${report.sourceLabel}`,
    `- **Analyzed At**: ${new Date(report.analyzedAt).toLocaleString()}`,
    `- **Files Scanned**: ${report.filesScanned} (${(report.durationMs / 1000).toFixed(2)}s)`,
    `- **Coordinator Status**: ${report.coordinatorNote || `${report.duplicatesRemoved || 0} duplicates removed`}`,
    `- **Engine**: ${sanitizeReportEngineLabel(report.providerBadge)}`,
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

  if (report.coordinatorAssessment?.summary || report.aiSummary) {
    lines.push(
      '## Coordinator Consolidated Assessment',
      '',
      report.coordinatorAssessment?.summary || report.aiSummary || '',
      '',
    );
  }

  lines.push('## Findings & Repair Ledger', '');
  report.findings.forEach((f, idx) => {
    const decision = decisions[f.id] || 'pending';
    const pct = normalizeConfidencePct(f.confidenceScore);
    const ledger = fixLedger[f.id];
    const repairOutcome = getEffectiveRepairStatus(f, ledger);
    lines.push(
      `### ${idx + 1}. [${f.severity.toUpperCase()}] ${f.title}`,
      `- **Agent**: ${f.agent} (${sanitizeFindingTool(f.tool)} / ${f.ruleId})`,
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
  onDismissVisualSession,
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
  preferredAgentFilter,
  onSelectTab,
  onCloseTab,
  onRemoveFile,
  onUpdateFileContent,
  dirtyPaths = [],
  onSaveFile,
  onSaveAllFiles,
  onOpenGitHubSync,
  onOpenGitHubPush,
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
  onSubmitInitialPrompt,
  onPublishPrReview,
}) => {
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [reportMenuOpen, setReportMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [tabSwitcherOpen, setTabSwitcherOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [agentFilter, setAgentFilter] = useState<'all' | CodeFindingAgent>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | CodeFindingSeverity>('all');
  const [decisions, setDecisions] = useState<Record<string, CodeFindingDecision>>({});
  const [prModalOpen, setPrModalOpen] = useState(false);
  const [prSubmittedNotice, setPrSubmittedNotice] = useState<string | null>(null);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [constellationOpen, setConstellationOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'files' | 'editor' | 'findings'>('editor');
  const [tabletLeftOpen, setTabletLeftOpen] = useState(false);
  const [tabletRightOpen, setTabletRightOpen] = useState(true);
  const [leftSplitPct, setLeftSplitPct] = useState(20);
  const [rightPanelWidthPx, setRightPanelWidthPx] = useState(420);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [localBatchModalOpen, setLocalBatchModalOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<PrimaryAgentId | null>(null);

  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const reportMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const tabSwitcherRef = useRef<HTMLDivElement | null>(null);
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
    if (!plusMenuOpen && !reportMenuOpen && !moreMenuOpen && !tabSwitcherOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (plusMenuRef.current && !plusMenuRef.current.contains(target)) setPlusMenuOpen(false);
      if (reportMenuRef.current && !reportMenuRef.current.contains(target)) setReportMenuOpen(false);
      if (moreMenuRef.current && !moreMenuRef.current.contains(target)) setMoreMenuOpen(false);
      if (tabSwitcherRef.current && !tabSwitcherRef.current.contains(target)) {
        setTabSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [plusMenuOpen, reportMenuOpen, moreMenuOpen, tabSwitcherOpen]);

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

  const pushableChangesCount = useMemo(() => {
    const originalByPath = new Map(originalFiles.map((f) => [f.path, f.content]));
    let count = 0;
    for (const f of files) {
      const orig = originalByPath.get(f.path);
      if (orig !== undefined ? orig !== f.content : Boolean(f.changed)) {
        count += 1;
      }
    }
    return count;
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

  const projectStructure = useMemo(() => extractRealProjectStructure(files), [files]);

  const languageSummary = useMemo(() => {
    const counts = new Map<string, { fileCount: number; findingCount: number }>();
    const findingsByPath = new Map<string, number>();
    for (const f of report?.findings || []) {
      if (!verifiedFixedIds.has(f.id)) {
        findingsByPath.set(f.filePath, (findingsByPath.get(f.filePath) || 0) + 1);
      }
    }
    for (const file of files) {
      const lang = (file.language || 'text').trim() || 'text';
      const prev = counts.get(lang) || { fileCount: 0, findingCount: 0 };
      prev.fileCount += 1;
      prev.findingCount += findingsByPath.get(file.path) || 0;
      counts.set(lang, prev);
    }
    return Array.from(counts.entries())
      .map(([language, stats]) => ({ language, ...stats }))
      .sort((a, b) => b.fileCount - a.fileCount || b.findingCount - a.findingCount);
  }, [files, report?.findings, verifiedFixedIds]);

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

  const startLeftResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;

    const onMove = (moveEv: PointerEvent) => {
      const relX = moveEv.clientX - rect.left;
      const pct = (relX / rect.width) * 100;
      const rightReservePct = rightCollapsed ? 4 : Math.min(48, (rightPanelWidthPx / rect.width) * 100);
      const maxLeft = Math.max(16, Math.min(28, 100 - rightReservePct - 32));
      setLeftSplitPct(Math.min(maxLeft, Math.max(14, Math.round(pct * 10) / 10)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startRightResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;

    const onMove = (moveEv: PointerEvent) => {
      const rawPx = rect.right - moveEv.clientX;
      const leftReservePx = leftCollapsed ? 36 : (leftSplitPct / 100) * rect.width;
      const maxAllowedByViewport = Math.max(340, rect.width - leftReservePx - 320);
      const maxPx = Math.min(560, maxAllowedByViewport);
      setRightPanelWidthPx(Math.min(maxPx, Math.max(340, Math.round(rawPx))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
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
      subtitle: 'Connect GitHub, browse repos & branches',
      Icon: FolderGit2,
    },
    {
      id: 'zip',
      label: 'Upload project ZIP',
      subtitle: 'Extract source archive locally in browser',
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
      subtitle: 'Select one or multiple source files',
      Icon: Upload,
    },
    {
      id: 'paste',
      label: 'Paste code snippet',
      subtitle: 'Create an inspectable source file',
      Icon: ClipboardPaste,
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

  const isVisualOverlayActive = Boolean(visualSession?.active);

  const progressWidget = (
    <AnalysisProgressWidget
      visualSession={visualSession}
      uploadProgress={uploadProgress}
      analyzing={analyzing}
      demoLoading={demoLoading}
      analysisError={analysisError}
      report={report}
      fileCount={files.length}
      sourceLabel={sourceLabel}
      onCancel={() => onCancelVisualSession?.()}
      onDismiss={() => {
        if (onDismissVisualSession) onDismissVisualSession();
        else onEnterWorkspaceFromVisual?.();
      }}
    />
  );

  return (
    <div className="relative flex flex-col h-full min-h-0 bg-transparent overflow-hidden">
      {files.length === 0 ? (
        <>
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
              onOpenPasteCode={() => onTriggerImport('paste')}
              onSubmitPromptOrCode={(text, mode) => onSubmitInitialPrompt?.(text, mode)}
            />
          </section>
          {!isVisualOverlayActive && progressWidget}
        </>
      ) : (
        <section
          aria-label="Code Review Workspace"
          className="flex flex-col h-full min-h-0 bg-white dark:bg-[#080B10]"
        >
        {/* A. COMPACT TOP PROJECT TOOLBAR */}
        <header className="px-3.5 py-2 border-b border-zinc-200/85 dark:border-[#242A34] bg-zinc-50/95 dark:bg-[#0F131A] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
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
                  {importActions.map(({ id, label, subtitle, Icon }) => (
                    <button
                      key={id}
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
              <span>{analyzing ? 'Analyzing...' : 'Run Review'}</span>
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

            {onOpenGitHubPush && (
              <button
                type="button"
                data-testid="github-push-toolbar-btn"
                disabled={true}
                aria-disabled="true"
                title="GitHub push is disabled in local audit mode (read-only GitHub import and branch sync remain active)"
                className="inline-flex items-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-100/70 dark:bg-[#141923]/70 text-xs font-medium text-zinc-400 dark:text-[#6B7688] opacity-65 cursor-not-allowed"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                <span className="hidden md:inline">GitHub Push (Disabled)</span>
              </button>
            )}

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

                  {onResetRepairWorkspace && repairedFilePaths.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onResetRepairWorkspace();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-amber-500/10 text-left text-amber-700 dark:text-amber-300 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset Repairs to Original</span>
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
            role="status"
            aria-live="polite"
            className="px-3.5 py-1.5 border-b border-sky-500/25 bg-sky-500/[0.07] text-xs flex items-center justify-between gap-2 text-sky-700 dark:text-sky-300 shrink-0"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{uploadProgress.label}</span>
            </span>
            <span className="tabular-nums text-[11px] font-mono-dev">{uploadProgress.percent}%</span>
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

        {/* Optional File Constellation Drawer (manual toggle only — never auto-expands) */}
        {constellationOpen && (
          <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] space-y-2 max-h-[340px] overflow-y-auto shrink-0">
            <FileConstellationPanel
              sourceLabel={sourceLabel}
              files={files}
              edges={projectStructure.edges}
              activeFilePath={activeFilePath}
              analyzing={analyzing}
              report={report}
              onSelectFile={(path) => {
                onSelectTab(path);
                setConstellationOpen(false);
              }}
            />
          </div>
        )}

        {/* STAGE 1 AI ANALYSIS DASHBOARD + STAGE 2 DRAGGABLE TOP BAR */}
        <AnalysisDashboardDrawer
          sourceLabel={sourceLabel}
          githubMeta={githubMeta}
          files={files}
          languageSummary={languageSummary}
          dependencyEdgesCount={projectStructure.edges.length}
          analyzing={analyzing}
          report={report}
          visualSession={visualSession}
          analysisError={analysisError}
          presentationKey={
            visualSession && !visualSession.active ? visualSession.operationId : null
          }
          selectedAgentId={selectedAgentId}
          onSelectAgent={(id) => setSelectedAgentId(id)}
          onCancelAnalysis={onCancelVisualSession}
          metricsTotalUnresolved={metrics.totalUnresolved}
          unresolvedCounts={metrics.unresolvedCounts}
          verifiedFixedCount={metrics.verifiedFixedCount}
          onSelectSeverityChip={(sev) => {
            setSeverityFilter(sev);
            setRightCollapsed(false);
            setMobilePane('findings');
          }}
        />

        {/* Mobile (< md) 3-Tab Switcher */}
        <div className="md:hidden px-3 py-1.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0F131A] flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="mobile-tab-files"
            onClick={() => setMobilePane('files')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              mobilePane === 'files'
                ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                : 'text-zinc-600 dark:text-[#9BA4B0]'
            }`}
          >
            <FolderTree className="w-3.5 h-3.5" />
            <span>Files ({files.length})</span>
          </button>
          <button
            type="button"
            data-testid="mobile-tab-code"
            onClick={() => setMobilePane('editor')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              mobilePane === 'editor'
                ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                : 'text-zinc-600 dark:text-[#9BA4B0]'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Code</span>
          </button>
          <button
            type="button"
            data-testid="mobile-tab-findings"
            onClick={() => setMobilePane('findings')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              mobilePane === 'findings'
                ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                : 'text-zinc-600 dark:text-[#9BA4B0]'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>
              Findings ({analyzing ? visualSession?.liveFindings.length || 0 : metrics.totalUnresolved})
            </span>
          </button>
        </div>

        {/* Tablet (md to lg) Collapsible Structure & Findings Bar */}
        <div className="hidden md:flex lg:hidden px-3 py-1.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0F131A] items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTabletLeftOpen((v) => !v)}
            aria-expanded={tabletLeftOpen}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer ${
              tabletLeftOpen
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                : 'border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-zinc-700 dark:text-[#D5DCE6]'
            }`}
          >
            <FolderTree className="w-3.5 h-3.5" />
            <span>{tabletLeftOpen ? 'Hide Files' : `Files (${files.length})`}</span>
          </button>

          <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#8E98A8] truncate">
            {activeFile?.path || 'Select a file'}
          </span>

          <button
            type="button"
            onClick={() => setTabletRightOpen((v) => !v)}
            aria-expanded={tabletRightOpen}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer ${
              tabletRightOpen
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                : 'border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-zinc-700 dark:text-[#D5DCE6]'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>
              Issues ({analyzing ? visualSession?.liveFindings.length || 0 : metrics.totalUnresolved})
            </span>
          </button>
        </div>

        {/* STAGE 2: THREE-PANEL IDE WORKSPACE */}
        <div
          ref={splitContainerRef}
          data-testid="stage2-ide-workspace"
          className="relative flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden bg-white dark:bg-[#080B10]"
        >
          {/* LEFT PANEL: PROJECT STRUCTURE (~20% Desktop, collapsible & resizable) */}
          {leftCollapsed ? (
            <div className="hidden lg:flex w-9 shrink-0 flex-col items-center py-2.5 gap-2 border-r border-zinc-200/80 dark:border-[#1E2532] bg-zinc-50 dark:bg-[#0A0E14]">
              <button
                type="button"
                onClick={() => setLeftCollapsed(false)}
                title="Expand Project Structure"
                aria-label="Expand Project Structure"
                className="p-1.5 rounded-md text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-[#171D28] cursor-pointer"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
              <span className="[writing-mode:vertical-rl] rotate-180 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#7E899B] select-none">
                Project Files ({files.length})
              </span>
            </div>
          ) : (
            <aside
              data-testid="ide-left-structure-panel"
              aria-label="Project Structure"
              style={{ ['--left-w' as string]: `${leftSplitPct}%` }}
              className={`${
                mobilePane === 'files' ? 'flex' : 'hidden'
              } ${
                tabletLeftOpen ? 'md:flex md:w-[230px]' : 'md:hidden'
              } lg:flex lg:w-[var(--left-w)] lg:min-w-[200px] min-h-0 flex-1 md:flex-none flex-col overflow-hidden border-r border-zinc-200/80 dark:border-[#1E2532] bg-zinc-50/95 dark:bg-[#0A0E14]`}
            >
              <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-[#1E2532] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <FolderTree className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-800 dark:text-[#E5E9F0] truncate">
                    {sourceLabel || 'Project'}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[10.5px] font-mono-dev text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                    {files.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setLeftCollapsed(true)}
                    title="Collapse Project Structure"
                    aria-label="Collapse Project Structure"
                    className="hidden lg:inline-flex p-1 rounded-md text-zinc-500 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#171D28] cursor-pointer"
                  >
                    <PanelLeftClose className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 p-2 overflow-hidden flex flex-col">
                <FileExplorerTree
                  fillHeight={true}
                  files={files}
                  activeFilePath={activeFilePath}
                  findings={
                    report && !analyzing
                      ? report.findings
                      : visualSession?.liveFindings || report?.findings || []
                  }
                  onSelectFile={(fp) => {
                    onSelectTab(fp);
                    setMobilePane('editor');
                  }}
                  onRemoveFile={onRemoveFile}
                />
              </div>
            </aside>
          )}

          {/* LEFT RESIZE HANDLE */}
          {!leftCollapsed && (
            <div
              onPointerDown={startLeftResize}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize project structure and editor panels"
              title="Drag horizontally to resize Project Structure"
              className="hidden lg:flex w-1 shrink-0 items-center justify-center bg-zinc-200/60 dark:bg-[#161C26] hover:bg-cyan-500/70 transition-colors cursor-col-resize select-none"
            />
          )}

          {/* CENTRE PANEL: SOURCE CODE EDITOR (~54% Desktop, flex-1) */}
          <div
            data-testid="ide-center-editor-panel"
            className={`${
              mobilePane === 'editor' ? 'flex' : 'hidden md:flex'
            } flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-white dark:bg-[#080B10]`}
          >
            {/* Open File Tabs + Overflow File Switcher */}
            {openTabs.length > 0 && (
              <div className="flex items-center border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-100/75 dark:bg-[#0F131A] shrink-0">
                <div
                  role="tablist"
                  aria-label="Open files"
                  className="flex-1 min-w-0 flex items-center gap-0.5 overflow-x-auto px-2 pt-1.5"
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

                {openTabs.length > 1 && (
                  <div className="relative px-1.5 shrink-0" ref={tabSwitcherRef}>
                    <button
                      type="button"
                      onClick={() => setTabSwitcherOpen((v) => !v)}
                      aria-expanded={tabSwitcherOpen}
                      aria-label="Open tabs switcher"
                      title="Jump to any open file"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono-dev text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/70 dark:hover:bg-[#171B22] cursor-pointer"
                    >
                      <span>{openTabs.length}</span>
                      <ChevronDown className="w-3 h-3" />
                    </button>

                    {tabSwitcherOpen && (
                      <div
                        role="menu"
                        className="absolute right-1 top-8 z-40 w-64 max-h-64 overflow-y-auto rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] shadow-2xl p-1 text-xs space-y-0.5"
                      >
                        {openTabs.map((tabPath) => {
                          const tabFile = files.find((f) => f.path === tabPath);
                          if (!tabFile) return null;
                          const active = tabPath === activeFilePath;
                          return (
                            <button
                              key={tabPath}
                              type="button"
                              onClick={() => {
                                onSelectTab(tabPath);
                                setTabSwitcherOpen(false);
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left cursor-pointer ${
                                active
                                  ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300 font-medium'
                                  : 'text-zinc-700 dark:text-[#D5DCE6] hover:bg-zinc-100 dark:hover:bg-[#1B212E]'
                              }`}
                            >
                              <span className="truncate font-mono-dev text-[11px]">{tabPath}</span>
                              {(dirtySet.has(tabPath) || tabFile.changed) && (
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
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

              {fixPreview && rightCollapsed && (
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
          </div>

          {/* RIGHT RESIZE HANDLE */}
          {!rightCollapsed && (
            <div
              onPointerDown={startRightResize}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize editor and issues panels"
              title="Drag horizontally to resize Issues & AI Fix"
              className="hidden lg:flex w-1 shrink-0 items-center justify-center bg-zinc-200/70 dark:bg-[#1A202B] hover:bg-cyan-500/70 transition-colors cursor-col-resize select-none"
            />
          )}

          {/* RIGHT PANEL: ISSUES & AI FIX (340-560px, default 420px desktop; slide-over drawer on tablet) */}
          {rightCollapsed ? (
            <div className="hidden lg:flex w-10 shrink-0 flex-col items-center py-3 gap-2 border-l border-zinc-200/80 dark:border-[#1E2532] bg-zinc-50 dark:bg-[#0A0E14]">
              <button
                type="button"
                onClick={() => setRightCollapsed(false)}
                title="Expand Issues & AI Fix panel"
                aria-label="Expand Issues & AI Fix panel"
                className="p-1.5 rounded-md text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-[#171D28] cursor-pointer"
              >
                <PanelRightOpen className="w-4 h-4" />
              </button>
              <span className="[writing-mode:vertical-rl] text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#7E899B] select-none tabular-nums">
                Issues ({analyzing ? visualSession?.liveFindings.length || 0 : metrics.totalUnresolved})
              </span>
            </div>
          ) : (
            <aside
              data-testid="ide-right-findings-panel"
              aria-label="Issues & AI Fix"
              style={{ ['--right-w' as string]: `${rightPanelWidthPx}px` }}
              className={`${
                mobilePane === 'findings' ? 'flex' : 'hidden'
              } ${
                tabletRightOpen
                  ? 'md:flex md:absolute md:right-0 md:inset-y-0 md:z-30 md:w-[min(420px,90vw)] md:shadow-2xl'
                  : 'md:hidden'
              } lg:relative lg:flex lg:shadow-none lg:w-[var(--right-w)] lg:min-w-[340px] lg:max-w-[560px] flex-1 lg:flex-none min-w-0 min-h-0 flex-col overflow-hidden border-l border-zinc-200/80 dark:border-[#1E2532] bg-white dark:bg-[#0D1016]`}
            >
              <FindingsRepairPanel
                files={files}
                dirtyPaths={dirtyPaths}
                projectEdges={projectStructure.edges}
                repairedFilePaths={repairedFilePaths}
                report={report}
                analyzing={analyzing}
                demoLoading={demoLoading}
                analysisError={analysisError}
                visualStagePhase={visualSession?.stagePhase ?? null}
                uploadProgress={uploadProgress}
                liveStream={liveStream}
                severityFilter={severityFilter}
                onSeverityFilterChange={setSeverityFilter}
                agentFilter={agentFilter}
                onAgentFilterChange={setAgentFilter}
                selectedFinding={selectedFinding}
                onSelectFinding={onSelectFinding}
                onOpenFile={(fp) => {
                  onSelectTab(fp);
                  setMobilePane('editor');
                }}
                onCollapsePanel={() => {
                  setRightCollapsed(true);
                  setTabletRightOpen(false);
                }}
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
                onApplyBatchFixes={onApplyBatchFixes}
                onToggleApproveFix={onToggleApproveFix}
                onVerifyFix={onVerifyFix}
                onRejectFix={onRejectFix}
                onDiscardFixError={onDiscardFix}
                onPreviewStoredFix={onPreviewStoredFix}
                onStartFixAllWorkflow={onRepairAllFindings}
                onOpenBatchPreviewModal={() => setBatchModalOpen(true)}
                onCancelRepairBatch={onCancelRepairBatch}
                onRevertFileToOriginal={onRevertFileToOriginal}
                onAskAiAboutFinding={onAskAiAboutFinding}
                onPublishPrReview={onPublishPrReview}
              />
            </aside>
          )}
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
        <AgentDetailModal
          agentId={selectedAgentId}
          analyzing={analyzing}
          report={report}
          visualSession={visualSession}
          onClose={() => setSelectedAgentId(null)}
          onOpenFile={(path) => {
            onSelectTab(path);
            setMobilePane('editor');
          }}
          onSelectFinding={(f) => {
            onSelectFinding(f);
            setMobilePane('findings');
          }}
        />
        </section>
      )}
      {isVisualOverlayActive && visualSession && (
        <EndgameDisintegrationOverlay
          session={visualSession}
          onCancel={() => onCancelVisualSession?.()}
          onEnterWorkspace={() => onEnterWorkspaceFromVisual?.()}
        />
      )}
    </div>
  );
};
