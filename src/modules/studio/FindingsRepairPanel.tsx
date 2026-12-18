import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  FileCode2,
  History,
  Info,
  Loader2,
  MessageSquareCode,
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
import { LineDiffViewer, tokenizeCodeLine } from './codeSyntax';
import {
  buildStructuredFindingExplanation,
  formatDetailedRepairStatusLabel,
} from './findingExplanations';
import { ProjectAnalysisPipeline } from './ProjectUploadVisuals';
import {
  type RepairDashboardMetrics,
  classifyFindingForRepair,
  formatRepairOutcomeLabel,
  getEffectiveRepairStatus,
  validatePatchBeforeApply,
} from './repairUtils';
import type { EndgameVisualSession } from './uploadMetadata';
import type { UploadProgressState } from './ImportModals';

export type RepairStatusFilter =
  | 'all'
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
  repairedFilePaths: Set<string>;
  report: CodeReviewReport | null;
  analyzing: boolean;
  demoLoading?: boolean;
  analysisError: string | null;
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
  onViewFullDiff?: (path: string) => void;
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

export const FindingsRepairPanel: React.FC<FindingsRepairPanelProps> = ({
  files,
  repairedFilePaths,
  report,
  analyzing,
  demoLoading = false,
  analysisError,
  uploadProgress = null,
  liveStream,
  severityFilter,
  onSeverityFilterChange,
  agentFilter,
  onAgentFilterChange,
  selectedFinding,
  onSelectFinding,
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
  onViewFullDiff,
  onAskAiAboutFinding,
  onPublishPrReview,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<RepairStatusFilter>('all');
  const [sortBy, setSortBy] = useState<FindingSortField>('severity');
  const [inspectOpen, setInspectOpen] = useState(false);
  const [diffViewMode, setDiffViewMode] = useState<'unified' | 'split'>('unified');
  const [showInlineDiff, setShowInlineDiff] = useState(true);
  const [prDrawerOpen, setPrDrawerOpen] = useState(false);
  const [prToken, setPrToken] = useState('');
  const [prPublishing, setPrPublishing] = useState(false);
  const [prPublishError, setPrPublishError] = useState<string | null>(null);
  const [prPublishResult, setPrPublishResult] = useState<GitHubPrPublishResult | null>(null);

  const uniqueFindingFiles = useMemo(() => {
    const set = new Set<string>();
    for (const f of report?.findings || []) {
      set.add(f.filePath);
    }
    return Array.from(set).sort();
  }, [report?.findings]);

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = (report?.findings || []).filter((f) => {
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
    agentFilter,
    decisions,
    fileFilter,
    files,
    fixLedger,
    report?.findings,
    searchQuery,
    severityFilter,
    sortBy,
    statusFilter,
  ]);

  const groupedBySeverity = useMemo(() => {
    const groups: Record<CodeFindingSeverity, CodeFinding[]> = {
      critical: [],
      high: [],
      medium: [],
      low: [],
    };
    for (const f of filteredFindings) {
      groups[f.severity].push(f);
    }
    return groups;
  }, [filteredFindings]);

  const inspectedFinding = useMemo(() => {
    if (!inspectOpen || !selectedFinding || !report) return null;
    return report.findings.find((f) => f.id === selectedFinding.id) || null;
  }, [inspectOpen, report, selectedFinding]);

  const inspectedIndex = useMemo(() => {
    if (!inspectedFinding) return -1;
    return filteredFindings.findIndex((f) => f.id === inspectedFinding.id);
  }, [filteredFindings, inspectedFinding]);

  const handleOpenFindingDetail = (finding: CodeFinding) => {
    onSelectFinding(finding);
    setInspectOpen(true);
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
      <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/90 dark:bg-[#11151C] space-y-2.5 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-zinc-700 dark:text-zinc-300 shrink-0" />
            <h2 className="text-xs font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
              Findings &amp; AI Repair
            </h2>
            {report && (
              <span className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                · {metrics.totalUnresolved} active
                {metrics.verifiedFixedCount > 0 ? ` (${metrics.verifiedFixedCount} verified fixed)` : ''}
              </span>
            )}
          </div>

          {report && report.findings.length > 0 && (
            <div className="flex items-center gap-1.5 shrink-0">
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
                      <span>Preview Batch ({metrics.generatedCount})</span>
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
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
                    >
                      <Wrench className="w-3 h-3" />
                      <span>FIX ALL ERRORS ({metrics.eligibleCount})</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Dedicated Repair Summary Strip */}
        {report && report.findings.length > 0 && (
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5 text-[10.5px]">
            {[
              { label: 'Total', val: metrics.totalFindings, tone: 'text-zinc-950 dark:text-white' },
              { label: 'Eligible', val: metrics.eligibleCount, tone: 'text-zinc-900 dark:text-[#F4F6F8]' },
              { label: 'Generated', val: metrics.generatedCount, tone: 'text-sky-600 dark:text-sky-400' },
              { label: 'Approved', val: metrics.approvedCount, tone: 'text-indigo-600 dark:text-indigo-300' },
              { label: 'Applied', val: metrics.appliedCount, tone: 'text-amber-700 dark:text-amber-300' },
              { label: 'Verified', val: metrics.verifiedFixedCount, tone: 'text-emerald-600 dark:text-emerald-400' },
              {
                label: metrics.validationFailedCount > 0 ? 'Val. Failed' : 'Failed',
                val: Math.max(metrics.failedCount + metrics.conflictCount, metrics.validationFailedCount),
                tone: 'text-rose-600 dark:text-rose-400',
              },
              { label: 'Manual', val: metrics.manualReviewCount, tone: 'text-zinc-500 dark:text-[#9BA4B0]' },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] px-2 py-1"
              >
                <p className="text-[9.5px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8] truncate">
                  {item.label}
                </p>
                <p className={`text-xs font-semibold tabular-nums ${item.tone}`}>{item.val}</p>
              </div>
            ))}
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

      {analyzing ? (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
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
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-zinc-500 dark:text-[#9BA4B0]">
                Live detected issues ({liveStream.liveFindings.length})
              </p>
              <div className="divide-y divide-zinc-200/80 dark:divide-[#242A34] rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] overflow-hidden">
                {liveStream.liveFindings.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => handleOpenFindingDetail(f)}
                    className="w-full text-left px-3 py-2 hover:bg-zinc-50 dark:hover:bg-[#141923] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${SEVERITY_DOT[f.severity]}`} />
                      <span className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8] truncate">
                        {f.title}
                      </span>
                      <span className="ml-auto text-[10.5px] font-mono-dev text-zinc-500 dark:text-[#8E98A8] shrink-0">
                        {f.filePath}:{f.startLine}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : !report ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-2.5 text-xs text-zinc-500 dark:text-[#9BA4B0]">
          <ShieldCheck className="w-7 h-7 text-zinc-400 dark:text-zinc-600" />
          <p className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
            No analysis report loaded for this workspace
          </p>
          <p className="max-w-xs text-[11px] leading-relaxed">
            Click <strong>Run Code Review</strong> in the top toolbar to inspect security, secret, performance, quality, and dependency vulnerabilities.
          </p>
        </div>
      ) : inspectedFinding ? (
        /* DETAILED ISSUE INSPECTION + INDIVIDUAL REPAIR VIEW */
        (() => {
          const finding = inspectedFinding;
          const entry = fixLedger[finding.id];
          const readyFix = entry?.fix || null;
          const decision = decisions[finding.id] || 'pending';
          const effectiveStatus = getEffectiveRepairStatus(finding, entry);
          const classification = entry?.eligibility
            ? {
                eligibility: entry.eligibility,
                reason: entry.eligibilityReason || 'Evaluated for repair eligibility.',
              }
            : classifyFindingForRepair(finding, files, report?.dependencyAdvisories);
          const confidencePct = normalizeConfidencePct(finding.confidenceScore, finding.confidence);
          const isGenerating = generatingFixId === finding.id;
          const isVerifying = verifyingFindingId === finding.id;
          const isFileModified = repairedFilePaths.has(finding.filePath);
          const isVerifiedFixed = effectiveStatus === 'verified_fixed';
          const isManual =
            classification.eligibility === 'manual_review' ||
            effectiveStatus === 'manual_review_required';

          return (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* Inspection Breadcrumb Header */}
              <div className="px-3.5 py-2 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#10141B] flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectOpen(false)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>All Findings ({filteredFindings.length})</span>
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={inspectedIndex <= 0}
                    onClick={() => {
                      if (inspectedIndex > 0) {
                        handleOpenFindingDetail(filteredFindings[inspectedIndex - 1]);
                      }
                    }}
                    aria-label="Previous finding"
                    className="p-1 rounded border border-zinc-200 dark:border-[#242A34] text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-100 dark:hover:bg-[#181E29] disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#9BA4B0] tabular-nums px-1">
                    {inspectedIndex >= 0 ? `${inspectedIndex + 1}/${filteredFindings.length}` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={inspectedIndex < 0 || inspectedIndex >= filteredFindings.length - 1}
                    onClick={() => {
                      if (inspectedIndex >= 0 && inspectedIndex < filteredFindings.length - 1) {
                        handleOpenFindingDetail(filteredFindings[inspectedIndex + 1]);
                      }
                    }}
                    aria-label="Next finding"
                    className="p-1 rounded border border-zinc-200 dark:border-[#242A34] text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-100 dark:hover:bg-[#181E29] disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Scrollable Issue Detail Body */}
              <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs">
                {(() => {
                  const structured = buildStructuredFindingExplanation(
                    finding,
                    files,
                    readyFix,
                    report?.dependencyAdvisories,
                  );
                  const detailedStatus = formatDetailedRepairStatusLabel(
                    effectiveStatus,
                    classification.eligibility,
                    classification.reason,
                  );
                  const problemLines = structured.problematicCode.split(/\r?\n/);
                  const readyFixValidation = readyFix
                    ? validatePatchBeforeApply({
                        fix: readyFix,
                        finding,
                        currentFiles: files,
                        baseContentSha: entry?.baseContentSha,
                      })
                    : null;
                  const canApplyReadyFix = Boolean(
                    readyFix && entry?.status === 'ready' && readyFixValidation?.valid !== false,
                  );
                  return (
                    <>
                      {/* 1, 10, 11: Title, Severity, Honest Status & Confidence */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            data-testid="finding-severity-badge"
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold uppercase tracking-wide ${SEVERITY_SURFACE[structured.severity]}`}
                          >
                            {structured.severityLabel}
                          </span>
                          <span
                            title={formatRepairOutcomeLabel(effectiveStatus)}
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold tracking-wide ${outcomeBadgeClass(effectiveStatus)}`}
                          >
                            {detailedStatus}
                          </span>
                          {structured.confidencePct !== null && (
                            <span className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                              Confidence: <strong className="text-zinc-900 dark:text-[#F4F6F8]">{structured.confidencePct}%</strong>
                            </span>
                          )}
                        </div>

                        <h3 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] leading-snug">
                          {structured.title}
                        </h3>

                        {/* 4: Where is the problem? */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] p-2.5 text-[11px]">
                          <div className="min-w-0">
                            <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px] uppercase tracking-wider">
                              Where is the problem?
                            </span>
                            <button
                              type="button"
                              onClick={() => onSelectFinding(finding)}
                              className="inline-flex items-center gap-1 font-mono-dev text-sky-700 dark:text-sky-400 hover:underline truncate max-w-full cursor-pointer"
                            >
                              <FileCode2 className="w-3 h-3 shrink-0" />
                              <span className="truncate">{structured.locationLabel}</span>
                            </button>
                          </div>
                          <div className="min-w-0">
                            <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px] uppercase tracking-wider">
                              Category &amp; Rule
                            </span>
                            <span className="text-zinc-900 dark:text-[#F4F6F8] font-medium truncate block">
                              {finding.agent.toUpperCase()} · {finding.category || finding.ruleId} ({finding.ruleId})
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 2 & 3: What is wrong? Why does it matter? */}
                      <div className="space-y-2.5 rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#11151C] p-3">
                        <div>
                          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                            What is wrong?
                          </p>
                          <p className="mt-0.5 text-xs text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
                            {structured.whatIsWrong}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                            Why does it matter?
                          </p>
                          <p className="mt-0.5 text-xs text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                            {structured.whyItMatters}
                          </p>
                        </div>
                      </div>

                      {structured.isSecurityOrDependency && (
                        <div
                          data-testid="security-explanation-panel"
                          className="space-y-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                              Security &amp; Advisory Intelligence
                            </p>
                            <span className="text-[10px] font-mono-dev text-zinc-500 dark:text-[#8E98A8]">
                              Severity: {structured.severityLabel}
                              {structured.cvssScore !== null
                                ? ` · CVSS ${structured.cvssVersion || '3.1'}: ${structured.cvssScore.toFixed(1)}`
                                : ''}
                            </span>
                          </div>

                          {/* 1. Vulnerability Overview Identifiers */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            {structured.advisoryId && (
                              <span className="px-2 py-0.5 rounded border border-zinc-300 dark:border-[#2E3644] bg-white dark:bg-[#0B0E14] font-mono-dev font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                                {structured.advisoryId}
                              </span>
                            )}
                            {structured.cveIds.length > 0 ? (
                              structured.cveIds.map((cve) => (
                                <span
                                  key={cve}
                                  className="px-2 py-0.5 rounded border border-sky-500/30 bg-sky-500/10 font-mono-dev text-sky-800 dark:text-sky-300"
                                >
                                  {cve}
                                </span>
                              ))
                            ) : (
                              <span className="px-2 py-0.5 rounded border border-zinc-200 dark:border-[#242A34] bg-zinc-100/70 dark:bg-[#0B0E14] text-zinc-500 dark:text-[#8E98A8]">
                                CVE: Unavailable for this finding
                              </span>
                            )}
                            {structured.cweIds.length > 0 ? (
                              structured.cweIds.map((cwe) => (
                                <span
                                  key={cwe}
                                  className="px-2 py-0.5 rounded border border-purple-500/30 bg-purple-500/10 font-mono-dev text-purple-800 dark:text-purple-300"
                                >
                                  {cwe}
                                </span>
                              ))
                            ) : (
                              <span className="px-2 py-0.5 rounded border border-zinc-200 dark:border-[#242A34] bg-zinc-100/70 dark:bg-[#0B0E14] text-zinc-500 dark:text-[#8E98A8]">
                                CWE: Unavailable
                              </span>
                            )}
                            {structured.packageName && (
                              <span className="px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 font-mono-dev text-amber-900 dark:text-amber-200">
                                {structured.packageName}
                                {structured.installedVersion ? `@${structured.installedVersion}` : ''}
                              </span>
                            )}
                          </div>

                          {(structured.affectedRange || structured.fixedVersion || structured.dependencyPath) && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white/80 dark:bg-[#0B0E14] p-2">
                              <div>
                                <span className="text-zinc-500 dark:text-[#8E98A8] text-[10px] uppercase block">
                                  Affected Versions
                                </span>
                                <span className="font-mono-dev text-zinc-900 dark:text-[#F4F6F8]">
                                  {structured.affectedRange || 'Unavailable'}
                                </span>
                              </div>
                              <div>
                                <span className="text-zinc-500 dark:text-[#8E98A8] text-[10px] uppercase block">
                                  Fixed Version
                                </span>
                                <span className="font-mono-dev text-emerald-700 dark:text-emerald-300 font-semibold">
                                  {structured.fixedVersion || 'Unavailable (see advisory)'}
                                </span>
                              </div>
                            </div>
                          )}

                          {/* 3. How can it be exploited? */}
                          <div>
                            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                              How can it be exploited?
                            </p>
                            <p className="mt-0.5 text-xs text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
                              {structured.exploitScenario}
                            </p>
                          </div>

                          {/* 4. Security Impact */}
                          <div>
                            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                              Security Impact
                            </p>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {structured.securityImpacts.map((imp) => (
                                <span
                                  key={imp}
                                  className="px-2 py-0.5 rounded-md border border-rose-500/25 bg-rose-500/10 text-[10.5px] font-medium text-rose-800 dark:text-rose-200"
                                >
                                  {imp}
                                </span>
                              ))}
                            </div>
                          </div>

                          {/* 5. Why should developers care? */}
                          <div>
                            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                              Why should developers care?
                            </p>
                            <p className="mt-0.5 text-xs text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                              {structured.whyDevelopersCare}
                            </p>
                          </div>

                          {/* 7 & 8. Compatibility, Automation Safety & Verification */}
                          <div className="grid grid-cols-1 gap-1.5 pt-1 border-t border-zinc-200/70 dark:border-[#242A34] text-[11px]">
                            <p className="text-zinc-700 dark:text-[#C8D0DC]">
                              <strong className="text-zinc-900 dark:text-[#F4F6F8]">Compatibility &amp; Automation: </strong>
                              {structured.compatibilityNotes} ({structured.repairEligibilityLabel})
                            </p>
                            <p className="text-zinc-700 dark:text-[#C8D0DC]">
                              <strong className="text-zinc-900 dark:text-[#F4F6F8]">Verification Method: </strong>
                              {structured.verificationMethod}
                            </p>
                            {structured.advisoryUrl ? (
                              <a
                                href={structured.advisoryUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 hover:underline font-medium w-fit"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Official Advisory Reference ({structured.advisoryId || 'Link'})</span>
                              </a>
                            ) : (
                              <span className="text-zinc-500 dark:text-[#8E98A8] text-[10.5px]">
                                External Advisory Reference URL: Unavailable
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* 5 & 6: Problematic Code + Why is this code problematic? */}
                      <div className="space-y-1.5 rounded-lg border border-rose-500/25 bg-rose-500/[0.04] p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                            BEFORE — Problematic Code
                          </p>
                          <span className="font-mono-dev text-[10px] text-zinc-500 dark:text-[#8E98A8]">
                            {structured.language}
                          </span>
                        </div>
                        <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#0B0D10] py-1.5 overflow-x-auto font-mono-dev text-[11px] leading-5">
                          {problemLines.map((ln, idx) => (
                            <div key={idx} className="flex items-start whitespace-pre px-2 bg-rose-500/[0.07]">
                              <span className="select-none opacity-55 w-7 shrink-0 text-right pr-2 tabular-nums text-zinc-500 dark:text-[#8E98A8]">
                                {structured.problematicCodeStartLine + idx}
                              </span>
                              <span>
                                {tokenizeCodeLine(ln, structured.language).map((tok, ti) => (
                                  <span key={ti} className={tok.className}>{tok.text}</span>
                                ))}
                              </span>
                            </div>
                          ))}
                        </div>
                        <p className="text-[11px] text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                          <strong className="text-zinc-900 dark:text-[#F4F6F8]">Why this code is problematic: </strong>
                          {structured.whyCodeProblematic}
                        </p>
                      </div>

                      {/* 7 & 9: Recommended Solution + Why does the fix work? */}
                      <div className="space-y-2 rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#11151C] p-3">
                        <div>
                          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                            Recommended Solution
                          </p>
                          <p className="mt-0.5 text-xs text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
                            {structured.recommendedSolution}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                            Why does this fix work?
                          </p>
                          <p className="mt-0.5 text-xs text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                            {structured.whyFixWorks}
                          </p>
                        </div>
                        {structured.whatChanged.length > 0 && (
                          <div>
                            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                              Exact Changes in Proposed Patch
                            </p>
                            <ul className="mt-1 list-disc pl-4 space-y-0.5 text-[11px] text-zinc-700 dark:text-[#C8D0DC]">
                              {structured.whatChanged.map((item, idx) => (
                                <li key={idx}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>

                      {/* Eligibility & Verification Feedback */}
                      {isManual && (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.08] p-2.5 text-[11px] text-amber-800 dark:text-amber-200 space-y-1">
                          <p className="font-semibold">{detailedStatus}</p>
                          <p>{classification.reason}</p>
                        </div>
                      )}

                      {entry?.error && (
                        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-700 dark:text-rose-200 space-y-1">
                          <p className="font-semibold">Repair Issue / Conflict</p>
                          <p>{entry.error}</p>
                        </div>
                      )}

                      {entry?.verification && (
                        <div
                          className={`rounded-lg border p-2.5 text-[11px] space-y-1.5 ${
                            entry.verification.outcome === 'verified_fixed'
                              ? 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-800 dark:text-emerald-200'
                              : entry.verification.outcome === 'applied_not_verified'
                                ? 'border-amber-500/30 bg-amber-500/[0.08] text-amber-800 dark:text-amber-200'
                                : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 font-semibold">
                            <span>Post-Repair Verification: {detailedStatus}</span>
                            <span className="text-[10px] font-normal opacity-80">
                              {new Date(entry.verification.verifiedAt).toLocaleTimeString()}
                            </span>
                          </div>
                          <p>{entry.verification.summary}</p>
                          {entry.verification.checks.length > 0 && (
                            <ul className="list-disc pl-4 space-y-0.5 text-[10.5px] opacity-90">
                              {entry.verification.checks.map((chk, idx) => (
                                <li key={idx}>{chk}</li>
                              ))}
                            </ul>
                          )}
                          {entry.verification.warnings.length > 0 && (
                            <p className="text-[10.5px] font-medium">
                              Notes: {entry.verification.warnings.join(' · ')}
                            </p>
                          )}
                        </div>
                      )}

                      {/* Individual Action Toolbar */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {!isManual && !isVerifiedFixed && (
                          <button
                            type="button"
                            disabled={isGenerating || Boolean(repairBatchProgress?.active)}
                            onClick={() =>
                              onRequestFix(finding, {
                                regenerate: Boolean(readyFix) || entry?.status === 'rejected',
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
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
                                ? 'Generating Patch...'
                                : readyFix
                                  ? 'Regenerate Patch'
                                  : 'Fix This Issue'}
                            </span>
                          </button>
                        )}

                        {readyFix && entry?.status === 'ready' && (
                          <>
                            <button
                              type="button"
                              data-testid="panel-apply-approved-fix-button"
                              disabled={!canApplyReadyFix || isGenerating}
                              title={
                                !canApplyReadyFix
                                  ? `Apply blocked: ${readyFixValidation?.errors.join('; ') || 'Validation failed.'}`
                                  : 'Apply validated patch to Repaired Workspace'
                              }
                              onClick={() => onConfirmApplyFix(readyFix)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Apply Approved Fix</span>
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
                                <span>{showInlineDiff ? 'Review Proposed Fix' : 'Show Diff'}</span>
                              </button>
                            )}

                            {onRejectFix && (
                              <button
                                type="button"
                                onClick={() => onRejectFix(finding)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-500/10 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                                <span>Reject Suggestion</span>
                              </button>
                            )}
                          </>
                        )}

                        {onVerifyFix &&
                          (effectiveStatus === 'applied_not_verified' ||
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

                        {onViewFullDiff && (
                          <button
                            type="button"
                            onClick={() => onViewFullDiff(finding.filePath)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141821] text-zinc-700 dark:text-[#F4F6F8] text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-[#1B202C] cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View Full Diff</span>
                          </button>
                        )}

                        {onRevertFileToOriginal && isFileModified && (
                          <button
                            type="button"
                            onClick={() => onRevertFileToOriginal(finding.filePath)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-[11px] font-medium hover:bg-amber-500/20 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Revert File</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => onSetDecision(finding.id, 'accepted')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                            decision === 'accepted'
                              ? 'border-emerald-500 bg-emerald-600 text-white'
                              : 'border-zinc-200 dark:border-[#242A34] text-zinc-700 dark:text-[#9BA4B0] hover:border-emerald-500/40'
                          }`}
                        >
                          <ThumbsUp className="w-3 h-3" />
                          <span>{decision === 'accepted' ? 'Accepted' : 'Mark as Accepted'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onSetDecision(finding.id, 'rejected')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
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
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] text-zinc-700 dark:text-[#F4F6F8] text-[11px] font-medium hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
                        >
                          <MessageSquareCode className="w-3 h-3" />
                          <span>Ask AI</span>
                        </button>
                      </div>

                      {/* 8: AFTER — Proposed Fixed Code & Before/After Diff */}
                      {readyFix && showInlineDiff && (
                        <div className="space-y-2 rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#11151C] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                                Proposed Code Comparison ({readyFix.model})
                              </p>
                              <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0] mt-0.5">
                                {readyFix.explanation}
                              </p>
                            </div>
                            <div className="inline-flex rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] p-0.5 text-[10.5px]">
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
                                Side-by-Side
                              </button>
                            </div>
                          </div>

                          {readyFixValidation && !readyFixValidation.valid && (
                            <div
                              data-testid="panel-patch-validation-error"
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200"
                            >
                              <strong>Apply blocked ? validation failed:</strong>{' '}
                              {readyFixValidation.errors.join(' · ')}. Regenerate the patch before applying.
                            </div>
                          )}

                          <LineDiffViewer
                            originalSnippet={readyFix.originalSnippet}
                            fixedSnippet={readyFix.fixedSnippet}
                            startLine={readyFix.startLine}
                            endLine={readyFix.endLine}
                            language={structured.language}
                            contextBefore={structured.contextBefore}
                            contextAfter={structured.contextAfter}
                            onViewFullDiff={onViewFullDiff ? () => onViewFullDiff(finding.filePath) : undefined}
                            mode={diffViewMode}
                          />
                        </div>
                      )}
                    </>
                  );
                })()}
                {/* Repair History Timeline (preserved even after VERIFIED FIXED) */}
                {entry?.history && entry.history.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/60 dark:bg-[#11151C] p-2.5">
                    <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                      <History className="w-3 h-3" />
                      <span>Repair History ({entry.history.length})</span>
                    </div>
                    <div className="space-y-1">
                      {entry.history.map((h) => (
                        <div
                          key={h.id}
                          className="flex items-start justify-between gap-2 text-[11px] text-zinc-700 dark:text-[#C8D0DC]"
                        >
                          <span className="leading-snug">{h.summary}</span>
                          <span className="text-[10px] font-mono-dev text-zinc-400 shrink-0 tabular-nums">
                            {new Date(h.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()
      ) : (
        /* FINDINGS LIST VIEW (GROUPED BY SEVERITY + FILTERS + SORTING) */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Transparent Agent Execution Status Strip */}
          {(report.agentStatuses || report.coordinatorStatus) && (
            <div className="px-3.5 py-1.5 border-b border-zinc-200/75 dark:border-[#242A34] bg-zinc-50/60 dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-1.5 text-[10.5px] shrink-0">
              <div className="flex flex-wrap items-center gap-2 text-zinc-600 dark:text-[#9BA4B0]">
                {[...(report.agentStatuses || []), ...(report.coordinatorStatus ? [report.coordinatorStatus] : [])].map(
                  (st: AgentExecutionSummary) => {
                    const labelMap: Record<string, string> = {
                      security: 'Security',
                      performance: 'Perf',
                      quality: 'Quality',
                      dependencies: 'OSV',
                      coordinator: 'Coord',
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
                      st.status === 'completed'
                        ? st.provider === 'prism-deterministic'
                          ? 'Det'
                          : st.provider === 'static'
                            ? 'Static'
                            : st.provider === 'osv'
                              ? 'OSV'
                              : 'AI'
                        : st.status;
                    return (
                      <span
                        key={st.agent}
                        title={
                          st.error ||
                          st.note ||
                          `${st.agent}: ${st.status} via ${st.provider} (${st.model})`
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
                  },
                )}
              </div>

              {githubMeta?.pullNumber && onPublishPrReview && report.findings.length > 0 && (
                <button
                  type="button"
                  onClick={() => setPrDrawerOpen((v) => !v)}
                  className="text-[10.5px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  Publish PR #{githubMeta.pullNumber}
                </button>
              )}
            </div>
          )}

          {report.aiNotice && (
            <div className="px-3.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200 bg-amber-500/[0.08] border-b border-amber-500/20 flex items-center gap-1.5 shrink-0">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate" title={report.aiNotice}>
                {report.aiNotice}
              </span>
            </div>
          )}

          {prDrawerOpen && githubMeta?.pullNumber && onPublishPrReview && (
            <div className="px-3.5 py-2 border-b border-sky-500/25 bg-sky-500/[0.06] space-y-1.5 text-[11px] shrink-0">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                  Publish Review to {githubMeta.owner}/{githubMeta.repo} #{githubMeta.pullNumber}
                </span>
                <button
                  type="button"
                  onClick={() => setPrDrawerOpen(false)}
                  className="text-zinc-500 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                >
                  Close
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="password"
                  value={prToken}
                  onChange={(e) => setPrToken(e.target.value)}
                  placeholder="Optional GitHub PAT (if not set on server)"
                  className="flex-1 min-w-0 px-2 py-1 rounded border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] font-mono-dev text-[11px]"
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
                      const chosen = filteredFindings.slice(0, 25).map((f) => ({
                        findingId: f.id,
                        filePath: f.filePath,
                        line: f.startLine,
                        body: `**[${f.severity.toUpperCase()}] ${f.title}**\n\n${f.explanation || f.description}\n\n**Recommendation:** ${f.recommendation}`,
                      }));
                      const res = await onPublishPrReview({
                        repository: `${githubMeta.owner}/${githubMeta.repo}`,
                        pullNumber: githubMeta.pullNumber!,
                        summaryBody:
                          report.aiSummary ||
                          `PRISM AI Review: ${metrics.totalUnresolved} active finding(s).`,
                        comments: chosen,
                        humanApproved: true,
                        token: prToken.trim() || undefined,
                      });
                      setPrPublishResult(res);
                    } catch (err) {
                      setPrPublishError(err instanceof Error ? err.message : 'Unable to publish PR comments.');
                    } finally {
                      setPrPublishing(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] font-medium cursor-pointer disabled:opacity-50"
                >
                  {prPublishing ? 'Posting...' : 'Confirm & Post'}
                </button>
              </div>
              {prPublishError && <p className="text-rose-500">{prPublishError}</p>}
              {prPublishResult && <p className="text-emerald-500">{prPublishResult.message}</p>}
            </div>
          )}

          {/* Search, Filters & Sort Controls */}
          <div className="px-3.5 py-2 border-b border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#0D1016] space-y-2 shrink-0">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search findings, files, or rule IDs..."
                  aria-label="Search findings"
                  className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#11151C] text-xs text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 focus:outline-none focus:border-sky-500/60"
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
                <option value="all">All Agents ({report.findings.length})</option>
                <option value="security">Security ({report.byAgent.security || 0})</option>
                <option value="performance">Performance ({report.byAgent.performance || 0})</option>
                <option value="quality">Quality ({report.byAgent.quality || 0})</option>
                <option value="dependencies">Dependencies ({report.byAgent.dependencies || 0})</option>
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

            {severityFilter !== 'all' && (
              <div className="flex items-center justify-between text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                <span>
                  Filtered to <strong className={SEVERITY_TEXT[severityFilter]}>{severityFilter.toUpperCase()}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => onSeverityFilterChange('all')}
                  className="text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  Show all severities
                </button>
              </div>
            )}
          </div>

          {/* Scrollable Grouped Findings List */}
          <div className="flex-1 overflow-y-auto">
            {report.aiSummary && agentFilter === 'all' && severityFilter === 'all' && !searchQuery && (
              <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-sky-500/[0.05] text-[11.5px] text-zinc-700 dark:text-[#D5DCE6] space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300 text-[11px]">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>Coordinator Summary</span>
                </div>
                <p className="leading-relaxed">{report.aiSummary}</p>
              </div>
            )}

            {filteredFindings.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-zinc-500 dark:text-[#9BA4B0]">
                {report.findings.length === 0
                  ? 'No security, quality, performance, or dependency issues detected.'
                  : 'No findings match the current search or filter criteria.'}
              </div>
            ) : (
              SEVERITY_ORDER.map((sev) => {
                const groupItems = groupedBySeverity[sev];
                if (groupItems.length === 0) return null;

                return (
                  <div key={sev} className="border-b border-zinc-200/80 dark:border-[#242A34] last:border-b-0">
                    <div className="sticky top-0 z-10 px-3.5 py-1.5 bg-zinc-100/95 dark:bg-[#131822]/95 backdrop-blur-xs border-b border-zinc-200/70 dark:border-[#242A34] flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider">
                      <span className={`inline-flex items-center gap-1.5 ${SEVERITY_TEXT[sev]}`}>
                        <span className={`w-2 h-2 rounded-full ${SEVERITY_DOT[sev]}`} />
                        <span>{sev}</span>
                      </span>
                      <span className="text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                        {groupItems.length}
                      </span>
                    </div>

                    <div className="divide-y divide-zinc-200/70 dark:divide-[#202631]">
                      {groupItems.map((finding) => {
                        const isSelected = selectedFinding?.id === finding.id;
                        const entry = fixLedger[finding.id];
                        const decision = decisions[finding.id] || 'pending';
                        const repairStatus = getEffectiveRepairStatus(finding, entry);
                        const confidencePct = normalizeConfidencePct(
                          finding.confidenceScore,
                          finding.confidence,
                        );
                        const classification = entry?.eligibility
                          ? entry.eligibility
                          : classifyFindingForRepair(finding, files, report?.dependencyAdvisories).eligibility;

                        return (
                          <div
                            key={finding.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => handleOpenFindingDetail(finding)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleOpenFindingDetail(finding);
                              }
                            }}
                            className={`px-3.5 py-2.5 cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-sky-500/[0.08] dark:bg-sky-500/[0.11]'
                                : 'hover:bg-zinc-50 dark:hover:bg-[#141923]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <p className="text-xs font-medium text-zinc-950 dark:text-[#F4F6F8] leading-snug">
                                  {finding.title}
                                </p>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
                                  <span className="font-mono-dev text-zinc-700 dark:text-[#B9C2D0] truncate max-w-[200px]">
                                    {finding.filePath}:{finding.startLine}
                                  </span>
                                  <span className="uppercase">{finding.agent}</span>
                                  <span className="tabular-nums">{confidencePct}% conf</span>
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

                              <div className="flex flex-col items-end gap-1 shrink-0">
                                {repairStatus !== 'unverified' ? (
                                  <span
                                    className={`px-1.5 py-0.5 rounded border text-[9.5px] font-semibold tracking-wide ${outcomeBadgeClass(repairStatus)}`}
                                  >
                                    {formatRepairOutcomeLabel(repairStatus)}
                                  </span>
                                ) : entry?.status === 'ready' ? (
                                  <span className="px-1.5 py-0.5 rounded border border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300 text-[9.5px] font-semibold">
                                    PATCH READY
                                  </span>
                                ) : classification === 'manual_review' ? (
                                  <span className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#2A313D] text-zinc-500 dark:text-[#8E98A8] text-[9.5px] font-medium">
                                    Manual
                                  </span>
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#2A313D] text-zinc-600 dark:text-[#B9C2D0] text-[9.5px] font-medium">
                                    Inspect
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
