import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  FileCode2,
  GitBranch,
  History,
  Info,
  Loader2,
  MessageSquareCode,
  PanelRightClose,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentExecutionSummary,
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
import { LineDiffViewer } from './codeSyntax';
import {
  type RepairDashboardMetrics,
  classifyFindingForRepair,
  formatRepairOutcomeLabel,
  getEffectiveRepairStatus,
} from './repairUtils';
import type { EndgameVisualSession, ProjectDependencyEdge } from './uploadMetadata';
import type { UploadProgressState } from './ImportModals';

export type RepairStatusFilter =
  | 'all'
  | 'unverified'
  | 'ready'
  | 'approved'
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'verified_fixed'
  | 'applied_not_verified'
  | 'manual_review_required'
  | 'failed'
  | 'conflict';

export type FindingSortField = 'severity' | 'confidence';

interface FindingsRepairPanelProps {
  files: CodeProjectFile[];
  projectEdges?: ProjectDependencyEdge[];
  repairedFilePaths: Set<string>;
  report: CodeReviewReport | null;
  analyzing: boolean;
  demoLoading?: boolean;
  analysisError: string | null;
  visualStagePhase?: EndgameVisualSession['stagePhase'] | null;
  uploadProgress?: UploadProgressState | null;
  liveStream: {
    activeAgents: EndgameVisualSession['activeAgents'];
    completedAgents: EndgameVisualSession['completedAgents'];
    liveFindings: CodeFinding[];
  } | null;
  severityFilter: 'all' | CodeFindingSeverity;
  onSeverityFilterChange: (next: 'all' | CodeFindingSeverity) => void;
  agentFilter: 'all' | CodeFindingAgent;
  onAgentFilterChange: (next: 'all' | CodeFindingAgent) => void;
  selectedFinding: CodeFinding | null;
  onSelectFinding: (finding: CodeFinding) => void;
  onOpenFile?: (path: string) => void;
  onCollapsePanel?: () => void;
  decisions: Record<string, CodeFindingDecision>;
  onSetDecision: (findingId: string, decision: CodeFindingDecision) => void;
  fixLedger: Record<string, CodeFixItemState>;
  generatingFixId: string | null;
  verifyingFindingId?: string | null;
  fixError: string | null;
  repairBatchProgress: RepairBatchProgress | null;
  metrics: RepairDashboardMetrics;
  githubMeta: GitHubImportMetadata | null;
  onRequestFix: (
    finding: CodeFinding,
    options?: { regenerate?: boolean; instruction?: string },
  ) => void;
  onConfirmApplyFix: (fix: CodeFixSuggestion) => void;
  onVerifyFix?: (finding: CodeFinding) => void;
  onRejectFix?: (target: CodeFinding | CodeFixSuggestion) => void;
  onDiscardFixError?: () => void;
  onPreviewStoredFix?: (fix: CodeFixSuggestion) => void;
  onStartFixAllWorkflow?: () => void;
  onOpenBatchPreviewModal?: () => void;
  onCancelRepairBatch?: () => void;
  onRevertFileToOriginal?: (path: string) => void;
  onAskAiAboutFinding: (finding: CodeFinding) => void;
  onPublishPrReview?: (payload: {
    repository: string;
    pullNumber: number;
    summaryBody: string;
    comments: GitHubPrPublishCommentInput[];
    humanApproved: boolean;
    token?: string;
  }) => Promise<GitHubPrPublishResult>;
}

const SEVERITY_ORDER: CodeFindingSeverity[] = ['critical', 'high', 'medium', 'low'];

const SEVERITY_WEIGHT: Record<CodeFindingSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const SEVERITY_TEXT: Record<CodeFindingSeverity, string> = {
  critical: 'text-rose-600 dark:text-rose-400',
  high: 'text-orange-600 dark:text-orange-400',
  medium: 'text-amber-700 dark:text-amber-300',
  low: 'text-sky-600 dark:text-sky-400',
};

const SEVERITY_SURFACE: Record<CodeFindingSeverity, string> = {
  critical: 'text-rose-700 dark:text-rose-300 bg-rose-500/10 border-rose-500/25',
  high: 'text-orange-700 dark:text-orange-300 bg-orange-500/10 border-orange-500/25',
  medium: 'text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/25',
  low: 'text-sky-700 dark:text-sky-300 bg-sky-500/10 border-sky-500/25',
};

const SEVERITY_DOT: Record<CodeFindingSeverity, string> = {
  critical: 'bg-rose-500',
  high: 'bg-orange-500',
  medium: 'bg-amber-400',
  low: 'bg-sky-500',
};

const SEVERITY_ICON: Record<
  CodeFindingSeverity,
  React.ComponentType<{ className?: string }>
> = {
  critical: AlertOctagon,
  high: AlertTriangle,
  medium: ShieldAlert,
  low: Info,
};

function normalizeConfidencePct(score?: number, fallback?: 'high' | 'medium' | 'low'): number {
  if (typeof score === 'number' && !Number.isNaN(score)) {
    return score > 1 ? Math.min(100, Math.round(score)) : Math.min(100, Math.round(score * 100));
  }
  if (fallback === 'high') return 88;
  if (fallback === 'low') return 48;
  return 72;
}

function outcomeBadgeClass(outcome: ReturnType<typeof getEffectiveRepairStatus>): string {
  switch (outcome) {
    case 'verified_fixed':
      return 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'applied_not_verified':
      return 'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-200';
    case 'failed':
      return 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300';
    case 'conflict':
      return 'border-orange-500/35 bg-orange-500/12 text-orange-700 dark:text-orange-300';
    case 'manual_review_required':
      return 'border-zinc-300 dark:border-[#2E3540] bg-zinc-100 dark:bg-[#1A1F27] text-zinc-700 dark:text-[#9BA4B0]';
    default:
      return 'border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] text-zinc-600 dark:text-[#9BA4B0]';
  }
}

function sanitizeAgentToolLabel(value?: string): string {
  if (!value) return 'PRISM Agent';
  if (/osv\.dev/i.test(value)) return 'PRISM Dependency Audit';
  if (/gemini|groq|openrouter|nvidia|mistral|cloudflare|sambanova/i.test(value)) {
    return 'PRISM Agent Engine';
  }
  return value;
}

function getSurroundingSourceLines(
  files: CodeProjectFile[],
  filePath: string,
  startLine: number,
  radius = 2,
): Array<{ lineNumber: number; text: string; isTarget: boolean }> {
  const file = files.find((f) => f.path === filePath);
  if (!file || !file.content) return [];
  const lines = file.content.replace(/\r\n/g, '\n').split('\n');
  const safeLine = Math.max(1, Math.min(lines.length, startLine || 1));
  const from = Math.max(1, safeLine - radius);
  const to = Math.min(lines.length, safeLine + radius);
  const out: Array<{ lineNumber: number; text: string; isTarget: boolean }> = [];
  for (let ln = from; ln <= to; ln += 1) {
    out.push({
      lineNumber: ln,
      text: lines[ln - 1] ?? '',
      isTarget: ln === safeLine,
    });
  }
  return out;
}

export const FindingsRepairPanel: React.FC<FindingsRepairPanelProps> = ({
  files,
  projectEdges = [],
  repairedFilePaths,
  report,
  analyzing,
  demoLoading = false,
  analysisError,
  visualStagePhase = null,
  uploadProgress = null,
  liveStream,
  severityFilter,
  onSeverityFilterChange,
  agentFilter,
  onAgentFilterChange,
  selectedFinding,
  onSelectFinding,
  onOpenFile,
  onCollapsePanel,
  decisions,
  onSetDecision,
  fixLedger,
  generatingFixId,
  verifyingFindingId = null,
  fixError,
  repairBatchProgress,
  metrics,
  githubMeta,
  onRequestFix,
  onConfirmApplyFix,
  onVerifyFix,
  onRejectFix,
  onDiscardFixError,
  onPreviewStoredFix,
  onStartFixAllWorkflow,
  onOpenBatchPreviewModal,
  onCancelRepairBatch,
  onRevertFileToOriginal,
  onAskAiAboutFinding,
  onPublishPrReview,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<RepairStatusFilter>('all');
  const [sortBy, setSortBy] = useState<FindingSortField>('severity');
  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(
    selectedFinding?.id ?? null,
  );
  const [coordinatorOpen, setCoordinatorOpen] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(60);
  const [diffViewMode, setDiffViewMode] = useState<'unified' | 'split'>('unified');
  const [showInlineDiff, setShowInlineDiff] = useState(true);
  const [langIntelOpen, setLangIntelOpen] = useState(false);
  const [prDrawerOpen, setPrDrawerOpen] = useState(false);
  const [prToken, setPrToken] = useState('');
  const [prPublishing, setPrPublishing] = useState(false);
  const [prPublishError, setPrPublishError] = useState<string | null>(null);
  const [prPublishResult, setPrPublishResult] = useState<GitHubPrPublishResult | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const prevScanIdRef = useRef<string | undefined>(report?.scanId);

  const findingsById = useMemo(() => {
    const map = new Map<string, CodeFinding>();
    for (const f of report?.findings || []) {
      map.set(f.id, f);
    }
    return map;
  }, [report?.findings]);

  const rootCauseById = useMemo(() => {
    const map = new Map<string, NonNullable<CodeReviewReport['rootCauseGroups']>[number]>();
    for (const grp of report?.rootCauseGroups || []) {
      map.set(grp.id, grp);
    }
    return map;
  }, [report?.rootCauseGroups]);

  useEffect(() => {
    if (prevScanIdRef.current !== report?.scanId) {
      prevScanIdRef.current = report?.scanId;
      setCoordinatorOpen(false);
      setVisibleLimit(60);
      setExpandedFindingId(selectedFinding?.id ?? null);
    }
  }, [report?.scanId, selectedFinding?.id]);

  useEffect(() => {
    setVisibleLimit(60);
  }, [severityFilter, agentFilter, fileFilter, statusFilter, searchQuery]);

  useEffect(() => {
    if (selectedFinding?.id) {
      setExpandedFindingId(selectedFinding.id);
      setShowInlineDiff(true);
      const el = cardRefs.current[selectedFinding.id];
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [selectedFinding?.id]);

  // Active dataset: completed report findings when available (and not mid-rescan), otherwise live streaming findings
  const activeFindingsSource = useMemo(() => {
    if (report && !analyzing) return report.findings;
    if (analyzing && liveStream) return liveStream.liveFindings;
    if (visualStagePhase === 'cancelled' && liveStream && liveStream.liveFindings.length > 0) {
      return liveStream.liveFindings;
    }
    return report?.findings || liveStream?.liveFindings || [];
  }, [analyzing, liveStream, report, visualStagePhase]);

  const severityCountsForFilter = useMemo(() => {
    const counts = { total: activeFindingsSource.length, critical: 0, high: 0, medium: 0, low: 0 };
    for (const f of activeFindingsSource) {
      counts[f.severity] += 1;
    }
    return counts;
  }, [activeFindingsSource]);

  const agentCountsForFilter = useMemo(() => {
    const counts = { security: 0, performance: 0, quality: 0, dependencies: 0 };
    for (const f of activeFindingsSource) {
      counts[f.agent] = (counts[f.agent] || 0) + 1;
    }
    return counts;
  }, [activeFindingsSource]);

  const relatedFilesByPath = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const edge of projectEdges) {
      const fromArr = map.get(edge.fromPath) || [];
      if (!fromArr.includes(edge.toPath)) fromArr.push(edge.toPath);
      map.set(edge.fromPath, fromArr);

      const toArr = map.get(edge.toPath) || [];
      if (!toArr.includes(edge.fromPath)) toArr.push(edge.fromPath);
      map.set(edge.toPath, toArr);
    }
    return map;
  }, [projectEdges]);

  const uniqueFindingFiles = useMemo(() => {
    const set = new Set<string>();
    for (const f of activeFindingsSource) {
      set.add(f.filePath);
    }
    return Array.from(set).sort();
  }, [activeFindingsSource]);

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = activeFindingsSource.filter((f) => {
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      if (agentFilter !== 'all' && f.agent !== agentFilter) return false;
      if (fileFilter !== 'all' && f.filePath !== fileFilter) return false;

      const decision = decisions[f.id] || 'pending';
      const ledger = fixLedger[f.id];
      const repairStatus = getEffectiveRepairStatus(f, ledger);
      const classification = ledger?.eligibility
        ? { eligibility: ledger.eligibility }
        : classifyFindingForRepair(f, files, report?.dependencyAdvisories);

      if (statusFilter !== 'all') {
        if (statusFilter === 'unverified' && (repairStatus !== 'unverified' || Boolean(ledger?.fix))) {
          return false;
        }
        if (statusFilter === 'ready' && ledger?.status !== 'ready') return false;
        if (statusFilter === 'approved' && !(ledger?.status === 'ready' && ledger?.approved !== false)) {
          return false;
        }
        if (statusFilter === 'pending' && decision !== 'pending') return false;
        if (statusFilter === 'accepted' && decision !== 'accepted') return false;
        if (statusFilter === 'rejected' && decision !== 'rejected') return false;
        if (statusFilter === 'verified_fixed' && repairStatus !== 'verified_fixed') return false;
        if (statusFilter === 'applied_not_verified' && repairStatus !== 'applied_not_verified')
          return false;
        if (
          statusFilter === 'manual_review_required' &&
          repairStatus !== 'manual_review_required' &&
          classification.eligibility !== 'manual_review'
        ) {
          return false;
        }
        if (statusFilter === 'failed' && repairStatus !== 'failed') return false;
        if (statusFilter === 'conflict' && repairStatus !== 'conflict') return false;
      }

      if (q) {
        const hay = `${f.title} ${f.description} ${f.filePath} ${f.ruleId} ${f.agent} ${f.snippet || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'confidence') {
        const ca = normalizeConfidencePct(a.confidenceScore, a.confidence);
        const cb = normalizeConfidencePct(b.confidenceScore, b.confidence);
        if (cb !== ca) return cb - ca;
        return SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
      }
      const sd = SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
      if (sd !== 0) return sd;
      const ca = normalizeConfidencePct(a.confidenceScore, a.confidence);
      const cb = normalizeConfidencePct(b.confidenceScore, b.confidence);
      return cb - ca;
    });
  }, [
    activeFindingsSource,
    agentFilter,
    decisions,
    fileFilter,
    files,
    fixLedger,
    report?.dependencyAdvisories,
    searchQuery,
    severityFilter,
    sortBy,
    statusFilter,
  ]);

  const totalCountsBySeverity = useMemo(() => {
    const counts: Record<CodeFindingSeverity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
    };
    for (const f of filteredFindings) {
      counts[f.severity] += 1;
    }
    return counts;
  }, [filteredFindings]);

  const boundedFindings = useMemo(
    () => filteredFindings.slice(0, visibleLimit),
    [filteredFindings, visibleLimit],
  );

  const groupedBySeverity = useMemo(() => {
    const groups: Record<CodeFindingSeverity, CodeFinding[]> = {
      critical: [],
      high: [],
      medium: [],
      low: [],
    };
    for (const f of boundedFindings) {
      groups[f.severity].push(f);
    }
    return groups;
  }, [boundedFindings]);

  const handleToggleFindingRow = (finding: CodeFinding) => {
    if (expandedFindingId === finding.id) {
      setExpandedFindingId(null);
      return;
    }
    onSelectFinding(finding);
    setExpandedFindingId(finding.id);
    setShowInlineDiff(true);
  };

  const batchPhaseLabel = (phase?: RepairBatchProgress['phase']) => {
    switch (phase) {
      case 'collecting':
        return 'Step 1/5 · Collecting eligible issues';
      case 'generating':
        return 'Step 2/5 · Generating targeted patches';
      case 'reviewing_conflicts':
        return 'Step 3/5 · Checking conflicts & preview';
      case 'applying':
        return 'Step 4/5 · Applying approved patches';
      case 'verifying':
        return 'Step 5/5 · Verifying repaired files';
      case 'completed':
        return 'Repair batch finished';
      default:
        return 'Processing repairs';
    }
  };

  return (
    <div
      data-testid="findings-repair-panel"
      className="flex flex-col h-full min-h-0 bg-white dark:bg-[#0D1016] border-zinc-200 dark:border-[#242A34]"
    >
      {/* Panel Header & Repair Summary */}
      <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/90 dark:bg-[#11151C] space-y-2 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-cyan-500 shrink-0" />
            <h2
              data-testid="findings-panel-title"
              className="text-xs font-semibold uppercase tracking-wide text-zinc-950 dark:text-[#F4F6F8] truncate"
            >
              Findings &amp; AI Repair
            </h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {report && report.findings.length > 0 && !analyzing && (
              <>
                {repairBatchProgress?.active ? (
                  onCancelRepairBatch && (
                    <button
                      type="button"
                      onClick={onCancelRepairBatch}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-500/20 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>Cancel</span>
                    </button>
                  )
                ) : (
                  <>
                    {metrics.generatedCount > 0 && onOpenBatchPreviewModal && (
                      <button
                        type="button"
                        onClick={onOpenBatchPreviewModal}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#2A313D] bg-white dark:bg-[#161B24] text-zinc-800 dark:text-[#F4F6F8] text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-[#1D232E] cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Batch ({metrics.generatedCount})</span>
                      </button>
                    )}
                    {onStartFixAllWorkflow && (
                      <button
                        type="button"
                        data-testid="fix-all-button"
                        disabled={analyzing || Boolean(generatingFixId) || metrics.eligibleCount === 0}
                        onClick={onStartFixAllWorkflow}
                        title={
                          metrics.eligibleCount === 0
                            ? 'No auto-fixable findings remaining'
                            : 'Generate patches for eligible findings and review before applying'
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
                      >
                        <Wrench className="w-3 h-3" />
                        <span>FIX ALL ({metrics.eligibleCount})</span>
                      </button>
                    )}
                  </>
                )}
              </>
            )}

            {onCollapsePanel && (
              <button
                type="button"
                onClick={onCollapsePanel}
                title="Collapse Findings & AI Repair panel"
                aria-label="Collapse Findings & AI Repair panel"
                className="hidden lg:inline-flex p-1 rounded-md text-zinc-500 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#1A202B] cursor-pointer"
              >
                <PanelRightClose className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Compact Severity Metrics Row */}
        {(report || activeFindingsSource.length > 0) && (
          <div
            data-testid="findings-severity-summary"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-600 dark:text-[#9BA4B0] tabular-nums"
          >
            <span>
              <strong className="text-zinc-950 dark:text-[#F4F6F8]">{severityCountsForFilter.total}</strong> Total
            </span>
            <span className="text-zinc-300 dark:text-[#2D3542]">|</span>
            <span>
              <strong className="text-rose-600 dark:text-rose-400">{severityCountsForFilter.critical}</strong> Critical
            </span>
            <span className="text-zinc-300 dark:text-[#2D3542]">|</span>
            <span>
              <strong className="text-orange-600 dark:text-orange-400">{severityCountsForFilter.high}</strong> High
            </span>
            <span className="text-zinc-300 dark:text-[#2D3542]">|</span>
            <span>
              <strong className="text-amber-700 dark:text-amber-300">{severityCountsForFilter.medium}</strong> Medium
            </span>
            <span className="text-zinc-300 dark:text-[#2D3542]">|</span>
            <span>
              <strong className="text-sky-600 dark:text-sky-400">{severityCountsForFilter.low}</strong> Low
            </span>
          </div>
        )}

        {/* Transparent Repair Lifecycle Strip (Generated != Verified) */}
        {report && report.findings.length > 0 && (
          <div
            data-testid="repair-lifecycle-summary"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-zinc-600 dark:text-[#9BA4B0] tabular-nums"
          >
            <span>
              Eligible: <strong className="text-zinc-900 dark:text-[#F4F6F8]">{metrics.eligibleCount}</strong>
            </span>
            <span>
              Generated: <strong className="text-sky-600 dark:text-sky-400">{metrics.generatedCount}</strong>
            </span>
            <span>
              Approved: <strong className="text-indigo-600 dark:text-indigo-400">{metrics.approvedCount}</strong>
            </span>
            <span>
              Applied: <strong className="text-amber-700 dark:text-amber-300">{metrics.appliedCount}</strong>
            </span>
            <span>
              Verified: <strong className="text-emerald-600 dark:text-emerald-400">{metrics.verifiedFixedCount}</strong>
            </span>
            <span>
              Manual: <strong className="text-zinc-800 dark:text-[#E5E9F0]">{metrics.manualReviewCount}</strong>
            </span>
            <span>
              Failed: <strong className="text-rose-600 dark:text-rose-400">{metrics.failedCount}</strong>
            </span>
            {metrics.conflictCount > 0 && (
              <span>
                Conflicts: <strong className="text-orange-600 dark:text-orange-400">{metrics.conflictCount}</strong>
              </span>
            )}
          </div>
        )}

        {/* Active Batch Execution Status */}
        {repairBatchProgress?.active && (
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.07] px-2.5 py-2 text-[11px] text-sky-800 dark:text-sky-200 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span className="truncate">{batchPhaseLabel(repairBatchProgress.phase)}</span>
              </span>
              <span className="tabular-nums shrink-0 font-mono-dev text-[10.5px]">
                {repairBatchProgress.completed}/{repairBatchProgress.total}
              </span>
            </div>
            {repairBatchProgress.currentFindingTitle && (
              <p className="text-[10.5px] opacity-85 truncate">
                {repairBatchProgress.currentFindingTitle}
              </p>
            )}
          </div>
        )}

        {/* Fix / Provider Error Banner */}
        {fixError && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-200 flex items-start justify-between gap-2"
          >
            <div className="flex items-start gap-1.5 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span className="leading-relaxed">{fixError}</span>
            </div>
            {onDiscardFixError && (
              <button
                type="button"
                onClick={onDiscardFixError}
                aria-label="Dismiss repair error"
                className="p-0.5 hover:bg-black/10 dark:hover:bg-white/10 rounded cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main Content Area: Analyzing / Empty / Detail Inspection / Grouped List */}
      {analysisError && (
        <div className="px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 bg-rose-500/10 border-b border-rose-500/20 flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{analysisError}</span>
        </div>
      )}

      {!report && !analyzing && activeFindingsSource.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-2.5 text-xs text-zinc-500 dark:text-[#9BA4B0]">
          {visualStagePhase === 'cancelled' ? (
            <>
              <Ban className="w-7 h-7 text-amber-500" />
              <p className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
                Analysis cancelled before findings arrived
              </p>
              <p className="max-w-xs text-[11px] leading-relaxed">
                Click <strong>Run Review</strong> in the top toolbar to start a fresh multi-agent analysis.
              </p>
            </>
          ) : (
            <>
              <ShieldCheck className="w-7 h-7 text-zinc-400 dark:text-zinc-600" />
              <p className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
                No analysis report loaded for this workspace
              </p>
              <p className="max-w-xs text-[11px] leading-relaxed">
                Click <strong>Run Review</strong> in the top toolbar to inspect security, secret, performance, quality, and dependency vulnerabilities.
              </p>
            </>
          )}
        </div>
      ) : (
        /* FINDINGS LIST VIEW (SUPPORTS BOTH LIVE STREAMING AND COMPLETED REPORT) */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {analyzing && (
            <div className="px-3.5 py-2 border-b border-cyan-500/25 bg-cyan-500/[0.06] flex items-center gap-2.5 text-xs text-cyan-900 dark:text-cyan-100 shrink-0">
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-[11.5px]">
                  {demoLoading ? 'Preparing demo codebase review...' : 'Background analysis running'}
                </p>
                <p className="text-[10.5px] text-zinc-600 dark:text-[#9BA4B0] truncate">
                  {activeFindingsSource.length > 0
                    ? `${activeFindingsSource.length} findings streamed so far — inspect or filter below.`
                    : 'Waiting for agent findings...'}
                </p>
              </div>
            </div>
          )}

          {visualStagePhase === 'cancelled' && !report && activeFindingsSource.length > 0 && (
            <div className="px-3.5 py-2 border-b border-amber-500/25 bg-amber-500/[0.08] flex items-center gap-2 text-[11px] text-amber-800 dark:text-amber-200 shrink-0">
              <Ban className="w-3.5 h-3.5 shrink-0" />
              <span>Analysis cancelled — showing {activeFindingsSource.length} partial findings captured before stop.</span>
            </div>
          )}

          {/* Transparent Agent Execution Status Strip */}
          {report && (report.agentStatuses || report.coordinatorStatus) && (
            <div className="px-3.5 py-1.5 border-b border-zinc-200/75 dark:border-[#242A34] bg-zinc-50/60 dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-1.5 text-[10.5px] shrink-0">
              <div className="flex flex-wrap items-center gap-2.5 text-zinc-600 dark:text-[#9BA4B0]">
                {[...(report.agentStatuses || []), ...(report.coordinatorStatus ? [report.coordinatorStatus] : [])]
                  .filter((st) => st.agent !== 'dependencies')
                  .map((st: AgentExecutionSummary) => {
                    const labelMap: Record<string, string> = {
                      security: 'Security Agent',
                      performance: 'Performance Agent',
                      quality: 'Code Quality Agent',
                      coordinator: 'Coordinator',
                    };
                    const dotColor =
                      st.status === 'completed'
                        ? st.provider === 'static' || st.provider === 'none'
                          ? 'bg-sky-500'
                          : 'bg-emerald-500'
                        : st.status === 'failed'
                          ? 'bg-rose-500'
                          : st.status === 'partial'
                            ? 'bg-amber-400'
                            : 'bg-zinc-400';
                    const modeText =
                      st.lifecycleState
                        ? st.lifecycleState.replace(/_/g, ' ')
                        : st.status === 'completed'
                          ? st.provider === 'static'
                            ? 'Static'
                            : 'Completed'
                          : st.status;
                    return (
                      <span
                        key={st.agent}
                        title={
                          st.error ||
                          st.completionSummary ||
                          st.note ||
                          `${labelMap[st.agent] || st.agent}: ${modeText}`
                        }
                        className="inline-flex items-center gap-1"
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                        <span className="font-medium text-zinc-800 dark:text-[#E5E9F0]">
                          {labelMap[st.agent] || st.agent}
                        </span>
                        <span className="text-zinc-500 dark:text-[#8E98A8] capitalize">
                          {modeText}
                        </span>
                      </span>
                    );
                  })}
              </div>

              {githubMeta?.pullNumber && onPublishPrReview && report.findings.length > 0 && (
                <button
                  type="button"
                  disabled={true}
                  aria-disabled="true"
                  title="Publishing PR review comments to GitHub is disabled in local read-only audit mode"
                  className="text-[10.5px] font-medium text-zinc-400 dark:text-[#6E788A] cursor-not-allowed"
                >
                  PR #{githubMeta.pullNumber} Write Disabled
                </button>
              )}
            </div>
          )}

          {report?.languageReport && (
            <div className="px-3.5 py-1.5 border-b border-zinc-200/75 dark:border-[#242A34] bg-zinc-50/40 dark:bg-[#0A0D13] text-[11px] shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-zinc-600 dark:text-[#9BA4B0]">
                  <span className="font-semibold text-zinc-800 dark:text-[#E5E9F0]">
                    Languages:
                  </span>
                  <span>
                    {report.languageReport.detectedLanguages.length > 0
                      ? report.languageReport.detectedLanguages.slice(0, 4).join(', ')
                      : 'None'}
                  </span>
                  {report.languageReport.skippedFiles.length > 0 && (
                    <span className="text-amber-700 dark:text-amber-300">
                      · {report.languageReport.skippedFiles.length} skipped
                    </span>
                  )}
                  {report.languageReport.unsupportedExtensions.length > 0 && (
                    <span className="text-zinc-500 dark:text-[#8E98A8]">
                      · {report.languageReport.unsupportedExtensions.length} unsupported ext
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="language-intel-toggle"
                  onClick={() => setLangIntelOpen((v) => !v)}
                  className="text-[10.5px] font-medium text-cyan-600 dark:text-cyan-400 hover:underline cursor-pointer"
                >
                  {langIntelOpen ? 'Hide Language Report' : 'Language Report'}
                </button>
              </div>
              {langIntelOpen && (
                <div
                  data-testid="language-intelligence-details"
                  className="mt-2 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] p-2.5 space-y-1.5 text-[10.5px]"
                >
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(report.languageReport.filesAnalyzedByLanguage).map(([lang, count]) => (
                      <span
                        key={lang}
                        className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0D1016] font-mono-dev text-zinc-700 dark:text-[#D5DCE6]"
                      >
                        {lang}: {count}
                      </span>
                    ))}
                  </div>
                  <p className="text-zinc-600 dark:text-[#9BA4B0]">
                    <strong>Analyzers Executed:</strong>{' '}
                    {report.languageReport.analyzersExecuted.join(', ') || 'PRISM Static Analyzer'}
                  </p>
                  {report.languageReport.skippedFiles.length > 0 && (
                    <p className="text-amber-700 dark:text-amber-300">
                      <strong>Skipped Files:</strong>{' '}
                      {report.languageReport.skippedFiles
                        .slice(0, 6)
                        .map((s) => `${s.path} (${s.reason})`)
                        .join(', ')}
                    </p>
                  )}
                  {report.languageReport.unsupportedExtensions.length > 0 && (
                    <p className="text-zinc-500 dark:text-[#8E98A8]">
                      <strong>Unsupported Extensions:</strong>{' '}
                      {report.languageReport.unsupportedExtensions.join(', ')}
                    </p>
                  )}
                  {report.languageReport.analyzerFailures.length > 0 && (
                    <p className="text-rose-600 dark:text-rose-400">
                      <strong>Analyzer Warnings:</strong>{' '}
                      {report.languageReport.analyzerFailures.map((a) => `${a.analyzer}: ${a.message}`).join('; ')}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {report?.aiNotice && (
            <div className="px-3.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200 bg-amber-500/[0.08] border-b border-amber-500/20 flex items-center gap-1.5 shrink-0">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate" title={report.aiNotice}>
                {report.aiNotice}
              </span>
            </div>
          )}

          {prDrawerOpen && githubMeta?.pullNumber && onPublishPrReview && (
            <div className="px-3.5 py-2 border-b border-amber-500/25 bg-amber-500/[0.06] space-y-1.5 text-[11px] shrink-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                  PR #{githubMeta.pullNumber} Review Publishing Disabled
                </span>
                <button
                  type="button"
                  onClick={() => setPrDrawerOpen(false)}
                  className="text-zinc-500 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                >
                  Close
                </button>
              </div>
              <p className="text-amber-800 dark:text-amber-200">
                GitHub PR comment publishing is turned off in local audit mode. You can still inspect all PR files and export Markdown or PDF reports.
              </p>
            </div>
          )}

          {/* Quick Severity Filter Bar + Search + Agent/File/Status Filters */}
          <div className="px-3.5 py-2 border-b border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#0D1016] space-y-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter findings by severity">
              {(
                [
                  { id: 'all' as const, label: 'All', count: severityCountsForFilter.total, activeClass: 'bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] border-zinc-900 dark:border-[#F4F6F8]' },
                  { id: 'critical' as const, label: 'Critical', count: severityCountsForFilter.critical, activeClass: 'bg-rose-500/18 text-rose-700 dark:text-rose-300 border-rose-500/45' },
                  { id: 'high' as const, label: 'High', count: severityCountsForFilter.high, activeClass: 'bg-orange-500/18 text-orange-700 dark:text-orange-300 border-orange-500/45' },
                  { id: 'medium' as const, label: 'Medium', count: severityCountsForFilter.medium, activeClass: 'bg-amber-500/18 text-amber-800 dark:text-amber-300 border-amber-500/45' },
                  { id: 'low' as const, label: 'Low', count: severityCountsForFilter.low, activeClass: 'bg-sky-500/18 text-sky-700 dark:text-sky-300 border-sky-500/45' },
                ]
              ).map((sevBtn) => {
                const active = severityFilter === sevBtn.id;
                return (
                  <button
                    key={sevBtn.id}
                    type="button"
                    data-testid={`severity-filter-${sevBtn.id}`}
                    aria-pressed={active}
                    onClick={() => onSeverityFilterChange(sevBtn.id)}
                    className={`px-2 py-0.5 rounded-md border text-[10.5px] font-medium tabular-nums transition-colors cursor-pointer ${
                      active
                        ? sevBtn.activeClass
                        : 'border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    {sevBtn.label} ({sevBtn.count})
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search findings, files, or rule IDs..."
                  aria-label="Search findings"
                  className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-xs text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 focus:outline-none focus:border-cyan-500/60"
                />
              </div>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FindingSortField)}
                aria-label="Sort findings"
                className="px-2 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-[11px] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none"
              >
                <option value="severity">Sort: Severity</option>
                <option value="confidence">Sort: Confidence</option>
              </select>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              <select
                value={agentFilter}
                onChange={(e) => onAgentFilterChange(e.target.value as 'all' | CodeFindingAgent)}
                aria-label="Filter by agent"
                className="px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none truncate"
              >
                <option value="all">All Agents ({activeFindingsSource.length})</option>
                <option value="security">Security ({agentCountsForFilter.security})</option>
                <option value="performance">Performance ({agentCountsForFilter.performance})</option>
                <option value="quality">Code Quality ({agentCountsForFilter.quality})</option>
                <option value="dependencies">Dependencies ({agentCountsForFilter.dependencies})</option>
              </select>

              <select
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
                aria-label="Filter by file"
                className="px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none truncate"
              >
                <option value="all">All Files ({uniqueFindingFiles.length})</option>
                {uniqueFindingFiles.map((fp) => (
                  <option key={fp} value={fp}>
                    {fp.split('/').pop() || fp}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as RepairStatusFilter)}
                aria-label="Filter by status"
                className="px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-zinc-800 dark:text-[#F4F6F8] focus:outline-none truncate"
              >
                <option value="all">All Statuses</option>
                <option value="unverified">Not Started</option>
                <option value="ready">Generated</option>
                <option value="approved">Approved</option>
                <option value="pending">Pending Review</option>
                <option value="accepted">Accepted</option>
                <option value="rejected">Dismissed</option>
                <option value="verified_fixed">Verified Fixed</option>
                <option value="applied_not_verified">Applied (Unverified)</option>
                <option value="manual_review_required">Manual Review</option>
                <option value="failed">Failed</option>
                <option value="conflict">Conflict</option>
              </select>
            </div>
          </div>

          {/* Scrollable Grouped Findings List */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {report &&
              (report.coordinatorAssessment || report.aiSummary) &&
              agentFilter === 'all' &&
              severityFilter === 'all' &&
              !searchQuery && (
                <div className="border-b border-zinc-200/80 dark:border-[#242A34] bg-indigo-500/[0.04]">
                  <button
                    type="button"
                    data-testid="toggle-coordinator-assessment"
                    aria-expanded={coordinatorOpen}
                    onClick={() => setCoordinatorOpen((v) => !v)}
                    className="w-full px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-indigo-500/[0.07] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-300 shrink-0" />
                      <span className="text-[10.5px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300 shrink-0">
                        Coordinator Assessment
                      </span>
                      {report.coordinatorAssessment && (
                        <span className="text-[10.5px] text-zinc-600 dark:text-[#9BA4B0] tabular-nums truncate">
                          · Risk:{' '}
                          <strong className="uppercase text-zinc-800 dark:text-[#F4F6F8]">
                            {report.coordinatorAssessment.overallRisk}
                          </strong>
                          {report.coordinatorAssessment.conflictsResolved > 0
                            ? ` · ${report.coordinatorAssessment.conflictsResolved} duplicates reconciled`
                            : ''}
                          {report.coordinatorAssessment.crossAgentVerifications > 0
                            ? ` · ${report.coordinatorAssessment.crossAgentVerifications} cross-checks`
                            : ''}
                        </span>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-indigo-600 dark:text-indigo-300 shrink-0">
                      <span>{coordinatorOpen ? 'Hide' : 'View assessment'}</span>
                      {coordinatorOpen ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </span>
                  </button>

                  {coordinatorOpen && (
                    <div
                      data-testid="consolidated-agent-report"
                      className="px-3.5 pb-3 pt-1 text-[11.5px] text-zinc-700 dark:text-[#D5DCE6] space-y-2 border-t border-indigo-500/15"
                    >
                      <p className="leading-relaxed">
                        {report.coordinatorAssessment?.summary || report.aiSummary}
                      </p>
                      {report.coordinatorAssessment?.topPriorities &&
                        report.coordinatorAssessment.topPriorities.length > 0 && (
                          <ul className="space-y-0.5 text-[11px] text-zinc-600 dark:text-[#9BA4B0] list-disc pl-4">
                            {report.coordinatorAssessment.topPriorities.slice(0, 3).map((item, i) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ul>
                        )}
                    </div>
                  )}
                </div>
              )}

            {filteredFindings.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-zinc-500 dark:text-[#9BA4B0]">
                {analyzing
                  ? 'Analyzing codebase — detected issues will appear here in real time.'
                  : activeFindingsSource.length === 0
                    ? 'No security, quality, performance, or dependency issues detected.'
                    : 'No findings match the current search or filter criteria.'}
              </div>
            ) : (
              SEVERITY_ORDER.map((sev) => {
                const groupItems = groupedBySeverity[sev];
                if (groupItems.length === 0) return null;
                const SevIcon = SEVERITY_ICON[sev];

                const totalBucketCount = totalCountsBySeverity[sev];

                return (
                  <div key={sev} className="border-b border-zinc-200/80 dark:border-[#242A34] last:border-b-0">
                    <div className="sticky top-0 z-10 px-3.5 py-1.5 bg-zinc-100/95 dark:bg-[#131822]/95 backdrop-blur-xs border-b border-zinc-200/70 dark:border-[#242A34] flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider">
                      <span className={`inline-flex items-center gap-1.5 ${SEVERITY_TEXT[sev]}`}>
                        <SevIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{sev}</span>
                      </span>
                      <span className="text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                        {groupItems.length < totalBucketCount
                          ? `${groupItems.length} of ${totalBucketCount}`
                          : totalBucketCount}
                      </span>
                    </div>

                    <div className="divide-y divide-zinc-200/70 dark:divide-[#202631]">
                      {groupItems.map((finding) => {
                        const isExpanded = expandedFindingId === finding.id;
                        const isSelected = selectedFinding?.id === finding.id;
                        const entry = fixLedger[finding.id];
                        const readyFix = entry?.fix || null;
                        const decision = decisions[finding.id] || 'pending';
                        const repairStatus = getEffectiveRepairStatus(finding, entry);
                        const confidencePct = normalizeConfidencePct(
                          finding.confidenceScore,
                          finding.confidence,
                        );
                        const classification = entry?.eligibility
                          ? {
                              eligibility: entry.eligibility,
                              reason: entry.eligibilityReason || 'Evaluated for repair eligibility.',
                            }
                          : classifyFindingForRepair(finding, files, report?.dependencyAdvisories);
                        const isGenerating = generatingFixId === finding.id;
                        const isVerifying = verifyingFindingId === finding.id;
                        const isFileModified = repairedFilePaths.has(finding.filePath);
                        const isVerifiedFixed = repairStatus === 'verified_fixed';
                        const isManual =
                          classification.eligibility === 'manual_review' ||
                          repairStatus === 'manual_review_required';
                        const relatedFiles = relatedFilesByPath.get(finding.filePath) || [];
                        const agentDisplayLabel =
                          finding.agent === 'quality'
                            ? 'Code Quality Agent'
                            : finding.agent === 'security'
                              ? 'Security Agent'
                              : finding.agent === 'performance'
                                ? 'Performance Agent'
                                : 'Dependencies Agent';

                        return (
                          <div
                            key={finding.id}
                            data-testid={`finding-card-${finding.id}`}
                            ref={(el) => {
                              cardRefs.current[finding.id] = el;
                            }}
                            className={`transition-colors ${
                              isExpanded
                                ? 'bg-cyan-500/[0.05] dark:bg-cyan-500/[0.07]'
                                : isSelected
                                  ? 'bg-cyan-500/[0.04]'
                                  : ''
                            }`}
                          >
                            {/* Compact Row Trigger (collapsed by default; toggles inline details + opens code line) */}
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => handleToggleFindingRow(finding)}
                              className="w-full text-left px-3.5 py-2.5 hover:bg-zinc-50 dark:hover:bg-[#141923] transition-colors cursor-pointer"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded border text-[9.5px] font-semibold uppercase tracking-wide shrink-0 ${SEVERITY_SURFACE[finding.severity]}`}
                                    >
                                      <SevIcon className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                      <span>{finding.severity}</span>
                                    </span>
                                    <p className="text-xs font-medium text-zinc-950 dark:text-[#F4F6F8] leading-snug truncate">
                                      {finding.title}
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
                                    <span
                                      title={finding.filePath}
                                      className="font-mono-dev text-zinc-700 dark:text-[#B9C2D0] truncate max-w-[160px]"
                                    >
                                      {finding.filePath}
                                    </span>
                                    <span className="font-mono-dev tabular-nums text-zinc-600 dark:text-[#9BA4B0]">
                                      Line {finding.startLine}
                                    </span>
                                    <span>{agentDisplayLabel}</span>
                                    {decision !== 'pending' && (
                                      <span
                                        className={
                                          decision === 'accepted'
                                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                            : 'text-rose-600 dark:text-rose-400 font-medium'
                                        }
                                      >
                                        {decision === 'accepted' ? 'Accepted' : 'Dismissed'}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                                  {repairStatus !== 'unverified' ? (
                                    <span
                                      className={`px-1.5 py-0.5 rounded border text-[9.5px] font-semibold tracking-wide ${outcomeBadgeClass(repairStatus)}`}
                                    >
                                      {formatRepairOutcomeLabel(repairStatus)}
                                    </span>
                                  ) : entry?.status === 'ready' ? (
                                    <span className="px-1.5 py-0.5 rounded border border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300 text-[9.5px] font-semibold">
                                      GENERATED
                                    </span>
                                  ) : classification.eligibility === 'manual_review' ? (
                                    <span className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#2A313D] text-zinc-500 dark:text-[#8E98A8] text-[9.5px] font-medium">
                                      Manual
                                    </span>
                                  ) : null}
                                  <span className="text-[10px] font-medium text-cyan-600 dark:text-cyan-400">
                                    {isExpanded ? 'Hide' : 'View Details'}
                                  </span>
                                  {isExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5 text-zinc-400" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                                  )}
                                </div>
                              </div>
                            </button>

                            {/* Inline Expanded Details & Actions */}
                            {isExpanded && (
                              <div className="px-3.5 pb-3.5 pt-1 space-y-3 text-xs border-t border-zinc-200/60 dark:border-[#242A34]/80">
                                {/* Quick Metadata, Analyzer & Confidence */}
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-[#8E98A8]">
                                  <button
                                    type="button"
                                    onClick={() => onSelectFinding(finding)}
                                    className="inline-flex items-center gap-1 font-mono-dev text-cyan-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                  >
                                    <FileCode2 className="w-3 h-3 shrink-0" />
                                    <span>
                                      {finding.filePath}:{finding.startLine}
                                      {finding.endLine > finding.startLine ? `–${finding.endLine}` : ''}
                                    </span>
                                  </button>
                                  <span className="font-mono-dev text-[10.5px]">
                                    {sanitizeAgentToolLabel(finding.source || finding.tool)} · {finding.ruleId} · {confidencePct}% confidence
                                  </span>
                                </div>

                                {/* Technical Explanation, Impact, Context, Related Files & Recommendation */}
                                <div className="space-y-2 rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#11151C] p-2.5">
                                  <div>
                                    <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                                      Why Issue Exists
                                    </p>
                                    <p className="mt-0.5 text-xs text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
                                      {finding.explanation || finding.description}
                                    </p>
                                  </div>
                                  {finding.impact && (
                                    <div>
                                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                                        Impact
                                      </p>
                                      <p className="mt-0.5 text-xs text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                                        {finding.impact}
                                      </p>
                                    </div>
                                  )}
                                  <div>
                                    <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                                      Relevant Context
                                    </p>
                                    <p className="mt-0.5 text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                                      Category: <span className="text-zinc-800 dark:text-[#D5DCE6]">{finding.category}</span> · Lines{' '}
                                      <span className="font-mono-dev text-zinc-800 dark:text-[#D5DCE6]">
                                        {finding.startLine}–{Math.max(finding.startLine, finding.endLine)}
                                      </span>{' '}
                                      · Analyzer:{' '}
                                      <span className="text-zinc-800 dark:text-[#D5DCE6]">
                                        {sanitizeAgentToolLabel(finding.source || finding.tool)}
                                      </span>
                                    </p>
                                  </div>
                                  {relatedFiles.length > 0 && (
                                    <div>
                                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                                        Related Files
                                      </p>
                                      <div className="mt-1 flex flex-wrap gap-1">
                                        {relatedFiles.slice(0, 5).map((relPath) => (
                                          <button
                                            key={relPath}
                                            type="button"
                                            onClick={() => (onOpenFile ? onOpenFile(relPath) : onSelectFinding({ ...finding, filePath: relPath, startLine: 1 }))}
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0D1016] hover:border-cyan-500/45 text-[10.5px] font-mono-dev text-cyan-700 dark:text-cyan-300 cursor-pointer"
                                          >
                                            <GitBranch className="w-2.5 h-2.5" />
                                            <span>{relPath}</span>
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                  {finding.rootCauseGroupId && (() => {
                                    const grp = rootCauseById.get(finding.rootCauseGroupId);
                                    if (!grp || grp.findingIds.length <= 1) return null;
                                    const siblingIds = grp.findingIds.filter((id) => id !== finding.id);
                                    return (
                                      <div data-testid={`root-cause-group-${grp.id}`}>
                                        <p className="text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                                          Root-Cause Group ({grp.findingIds.length} related occurrences)
                                        </p>
                                        <div className="mt-1 flex flex-wrap gap-1">
                                          {siblingIds.slice(0, 4).map((sibId) => {
                                            const sib = findingsById.get(sibId);
                                            if (!sib) return null;
                                            return (
                                              <button
                                                key={sibId}
                                                type="button"
                                                onClick={() => onSelectFinding(sib)}
                                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-[10.5px] font-mono-dev text-indigo-700 dark:text-indigo-300 cursor-pointer"
                                              >
                                                <span>
                                                  {sib.filePath.split('/').pop()}:{sib.startLine}
                                                </span>
                                              </button>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    );
                                  })()}
                                  <div>
                                    <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                                      Suggested Correction
                                    </p>
                                    <p className="mt-0.5 text-xs text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                                      {finding.recommendation}
                                    </p>
                                  </div>
                                </div>

                                {/* Surrounding Source Context + Vulnerable Evidence */}
                                {(() => {
                                  const contextLines = getSurroundingSourceLines(
                                    files,
                                    finding.filePath,
                                    finding.startLine,
                                    2,
                                  );
                                  if (contextLines.length > 0) {
                                    return (
                                      <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-950 text-zinc-100 overflow-hidden">
                                        <div className="px-2.5 py-1 border-b border-zinc-800 bg-zinc-900/90 flex items-center justify-between text-[10px] text-zinc-400">
                                          <span className="font-mono-dev truncate">
                                            Context · {finding.filePath}:{finding.startLine}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => onSelectFinding(finding)}
                                            className="text-cyan-400 hover:underline cursor-pointer shrink-0"
                                          >
                                            View Code
                                          </button>
                                        </div>
                                        <pre className="p-2 font-mono-dev text-[11px] overflow-x-auto leading-relaxed">
                                          {contextLines.map((ln) => (
                                            <div
                                              key={ln.lineNumber}
                                              className={
                                                ln.isTarget
                                                  ? 'bg-rose-500/20 text-rose-100 -mx-2 px-2'
                                                  : 'text-zinc-300'
                                              }
                                            >
                                              <span className="inline-block w-8 select-none text-zinc-500 tabular-nums">
                                                {ln.lineNumber}
                                              </span>
                                              <span>{ln.text}</span>
                                            </div>
                                          ))}
                                        </pre>
                                      </div>
                                    );
                                  }
                                  if (finding.evidence || finding.snippet) {
                                    return (
                                      <pre className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-950 text-zinc-100 p-2.5 font-mono-dev text-[11px] overflow-x-auto leading-relaxed">
                                        <code>{finding.evidence || finding.snippet}</code>
                                      </pre>
                                    );
                                  }
                                  return null;
                                })()}

                                {isManual && (
                                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.08] px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                                    <strong>Manual Review:</strong> {classification.reason}
                                  </div>
                                )}

                                {entry?.error && (
                                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-200">
                                    <strong>Repair Issue:</strong> {entry.error}
                                  </div>
                                )}

                                {entry?.verification && (
                                  <div
                                    className={`rounded-lg border p-2.5 text-[11px] space-y-1 ${
                                      entry.verification.outcome === 'verified_fixed'
                                        ? 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-800 dark:text-emerald-200'
                                        : entry.verification.outcome === 'applied_not_verified'
                                          ? 'border-amber-500/30 bg-amber-500/[0.08] text-amber-800 dark:text-amber-200'
                                          : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2 font-semibold">
                                      <span>
                                        Verification: {formatRepairOutcomeLabel(entry.verification.outcome)}
                                      </span>
                                      <span className="text-[10px] font-normal opacity-80">
                                        {new Date(entry.verification.verifiedAt).toLocaleTimeString()}
                                      </span>
                                    </div>
                                    <p>{entry.verification.summary}</p>
                                  </div>
                                )}

                                {/* Action Buttons */}
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => onSelectFinding(finding)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141821] text-zinc-700 dark:text-[#F4F6F8] text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-[#1B202C] cursor-pointer"
                                  >
                                    <FileCode2 className="w-3.5 h-3.5 text-cyan-500" />
                                    <span>View Code</span>
                                  </button>

                                  {!isManual && !isVerifiedFixed && (
                                    <button
                                      type="button"
                                      disabled={isGenerating || Boolean(repairBatchProgress?.active)}
                                      onClick={() =>
                                        onRequestFix(finding, {
                                          regenerate:
                                            Boolean(readyFix) || entry?.status === 'rejected',
                                        })
                                      }
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
                                    >
                                      {isGenerating ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : readyFix ? (
                                        <RefreshCw className="w-3.5 h-3.5" />
                                      ) : (
                                        <Wrench className="w-3.5 h-3.5" />
                                      )}
                                      <span>
                                        {isGenerating
                                          ? 'Generating...'
                                          : readyFix
                                            ? 'Regenerate'
                                            : 'Generate Fix'}
                                      </span>
                                    </button>
                                  )}

                                  {readyFix && entry?.status === 'ready' && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={readyFix.validation?.valid === false || isGenerating}
                                        onClick={() => onConfirmApplyFix(readyFix)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                                      >
                                        <Check className="w-3.5 h-3.5" />
                                        <span>Approve &amp; Apply</span>
                                      </button>

                                      {onPreviewStoredFix && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setShowInlineDiff((v) => !v);
                                            onPreviewStoredFix(readyFix);
                                          }}
                                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141821] text-zinc-700 dark:text-[#F4F6F8] text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-[#1B202C] cursor-pointer"
                                        >
                                          <Eye className="w-3.5 h-3.5" />
                                          <span>{showInlineDiff ? 'Hide Diff' : 'Show Diff'}</span>
                                        </button>
                                      )}

                                      {onRejectFix && (
                                        <button
                                          type="button"
                                          onClick={() => onRejectFix(finding)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-500/10 cursor-pointer"
                                        >
                                          <X className="w-3.5 h-3.5" />
                                          <span>Reject</span>
                                        </button>
                                      )}
                                    </>
                                  )}

                                  {onVerifyFix &&
                                    (repairStatus === 'applied_not_verified' ||
                                      entry?.status === 'applied' ||
                                      isFileModified) && (
                                      <button
                                        type="button"
                                        disabled={isVerifying}
                                        onClick={() => onVerifyFix(finding)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[11px] font-medium hover:bg-sky-500/20 disabled:opacity-45 cursor-pointer"
                                      >
                                        {isVerifying ? (
                                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                          <ShieldCheck className="w-3.5 h-3.5" />
                                        )}
                                        <span>{isVerifying ? 'Verifying...' : 'Verify Fix'}</span>
                                      </button>
                                    )}

                                  {onRevertFileToOriginal && isFileModified && (
                                    <button
                                      type="button"
                                      onClick={() => onRevertFileToOriginal(finding.filePath)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-[11px] font-medium hover:bg-amber-500/20 cursor-pointer"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" />
                                      <span>Revert</span>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => onSetDecision(finding.id, 'accepted')}
                                    className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                      decision === 'accepted'
                                        ? 'border-emerald-500 bg-emerald-600 text-white'
                                        : 'border-zinc-200 dark:border-[#242A34] text-zinc-700 dark:text-[#9BA4B0] hover:border-emerald-500/40'
                                    }`}
                                  >
                                    <ThumbsUp className="w-3 h-3" />
                                    <span>{decision === 'accepted' ? 'Accepted' : 'Accept'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => onSetDecision(finding.id, 'rejected')}
                                    className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                      decision === 'rejected'
                                        ? 'border-rose-500 bg-rose-600 text-white'
                                        : 'border-zinc-200 dark:border-[#242A34] text-zinc-700 dark:text-[#9BA4B0] hover:border-rose-500/40'
                                    }`}
                                  >
                                    <ThumbsDown className="w-3 h-3" />
                                    <span>{decision === 'rejected' ? 'Dismissed' : 'Dismiss'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => onAskAiAboutFinding(finding)}
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] text-zinc-700 dark:text-[#F4F6F8] text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
                                  >
                                    <MessageSquareCode className="w-3 h-3" />
                                    <span>Ask AI</span>
                                  </button>
                                </div>

                                {/* Inline Diff Preview */}
                                {readyFix && showInlineDiff && (
                                  <div className="space-y-2 rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] p-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="text-[11px] font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                                        Proposed Patch · PRISM Repair Agent
                                      </p>
                                      <div className="inline-flex rounded-lg border border-zinc-200 dark:border-[#242A34] p-0.5 text-[10px]">
                                        <button
                                          type="button"
                                          onClick={() => setDiffViewMode('unified')}
                                          className={`px-2 py-0.5 rounded font-medium cursor-pointer ${
                                            diffViewMode === 'unified'
                                              ? 'bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                                              : 'text-zinc-500 dark:text-[#9BA4B0]'
                                          }`}
                                        >
                                          Unified
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setDiffViewMode('split')}
                                          className={`px-2 py-0.5 rounded font-medium cursor-pointer ${
                                            diffViewMode === 'split'
                                              ? 'bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                                              : 'text-zinc-500 dark:text-[#9BA4B0]'
                                          }`}
                                        >
                                          Split
                                        </button>
                                      </div>
                                    </div>
                                    <LineDiffViewer
                                      originalSnippet={readyFix.originalSnippet}
                                      fixedSnippet={readyFix.fixedSnippet}
                                      startLine={readyFix.startLine}
                                      endLine={readyFix.endLine}
                                      mode={diffViewMode}
                                    />
                                  </div>
                                )}

                                {/* History */}
                                {entry?.history && entry.history.length > 0 && (
                                  <div className="space-y-1 rounded-lg border border-zinc-200/70 dark:border-[#242A34] bg-white/70 dark:bg-[#11151C] p-2">
                                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                                      <History className="w-3 h-3" />
                                      <span>History ({entry.history.length})</span>
                                    </div>
                                    {entry.history.slice(0, 5).map((h) => (
                                      <div
                                        key={h.id}
                                        className="flex items-start justify-between gap-2 text-[10.5px] text-zinc-600 dark:text-[#C8D0DC]"
                                      >
                                        <span className="leading-snug">{h.summary}</span>
                                        <span className="text-[10px] font-mono-dev text-zinc-400 shrink-0 tabular-nums">
                                          {new Date(h.timestamp).toLocaleTimeString()}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
            {filteredFindings.length > visibleLimit && (
              <div className="px-3.5 py-3 border-t border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#10141C] flex items-center justify-between gap-2 text-[11px]">
                <span className="text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                  Showing {boundedFindings.length} of {filteredFindings.length} findings
                </span>
                <button
                  type="button"
                  data-testid="load-more-findings"
                  onClick={() => setVisibleLimit((n) => n + 60)}
                  className="px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#2A313D] bg-white dark:bg-[#161B24] text-zinc-800 dark:text-[#F4F6F8] font-medium hover:bg-zinc-100 dark:hover:bg-[#1D232E] cursor-pointer"
                >
                  Show more ({Math.min(60, filteredFindings.length - visibleLimit)})
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
