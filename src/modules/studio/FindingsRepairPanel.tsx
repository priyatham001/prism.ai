import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  FileCode2,
  GitBranch,
  History,
  Info,
  Loader2,
  Maximize2,
  MessageSquareCode,
  PanelRightClose,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  ThumbsDown,
  ThumbsUp,
  Wrench,
  X,
} from 'lucide-react';
import type {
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
  detectPatchConflicts,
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
export type RightPanelTab = 'findings' | 'repair';

interface FindingsRepairPanelProps {
  files: CodeProjectFile[];
  dirtyPaths?: string[];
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
  onApplyBatchFixes?: (fixes: CodeFixSuggestion[]) => Promise<void> | void;
  onToggleApproveFix?: (findingId: string, approved: boolean) => void;
  onVerifyFix?: (finding: CodeFinding) => void;
  onRejectFix?: (target: CodeFinding | CodeFixSuggestion) => void;
  onDiscardFixError?: () => void;
  onPreviewStoredFix?: (fix: CodeFixSuggestion) => void;
  onStartFixAllWorkflow?: (selectedFindingIds?: string[]) => void;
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

const SEVERITY_ICON: Record<
  CodeFindingSeverity,
  React.ComponentType<{ className?: string }>
> = {
  critical: AlertOctagon,
  high: AlertTriangle,
  medium: ShieldAlert,
  low: Info,
};

const AGENT_LABELS: Record<CodeFindingAgent, string> = {
  security: 'Security Agent',
  performance: 'Performance Agent',
  quality: 'Code Quality Agent',
  dependencies: 'Dependencies Agent',
};

function normalizeConfidencePct(score?: number, fallback?: 'high' | 'medium' | 'low'): number {
  if (typeof score === 'number' && !Number.isNaN(score)) {
    return score > 1 ? Math.min(100, Math.round(score)) : Math.min(100, Math.round(score * 100));
  }
  if (fallback === 'high') return 88;
  if (fallback === 'low') return 48;
  return 72;
}

function outcomeTextClass(outcome: ReturnType<typeof getEffectiveRepairStatus>): string {
  switch (outcome) {
    case 'verified_fixed':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'applied_not_verified':
      return 'text-amber-700 dark:text-amber-300';
    case 'failed':
      return 'text-rose-600 dark:text-rose-400';
    case 'conflict':
      return 'text-orange-600 dark:text-orange-400';
    case 'manual_review_required':
      return 'text-zinc-500 dark:text-[#9BA4B0]';
    default:
      return 'text-zinc-500 dark:text-[#8E98A8]';
  }
}

function outcomeBannerClass(outcome: ReturnType<typeof getEffectiveRepairStatus>): string {
  switch (outcome) {
    case 'verified_fixed':
      return 'border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-800 dark:text-emerald-200';
    case 'applied_not_verified':
      return 'border-amber-500/30 bg-amber-500/[0.08] text-amber-800 dark:text-amber-200';
    case 'conflict':
      return 'border-orange-500/30 bg-orange-500/[0.08] text-orange-800 dark:text-orange-200';
    case 'manual_review_required':
      return 'border-zinc-300 dark:border-[#2C3340] bg-zinc-100/80 dark:bg-[#161B23] text-zinc-700 dark:text-[#C8D0DC]';
    default:
      return 'border-rose-500/30 bg-rose-500/[0.08] text-rose-700 dark:text-rose-200';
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
  endLine?: number,
  radius = 3,
): Array<{ lineNumber: number; text: string; isTarget: boolean }> {
  const file = files.find((f) => f.path === filePath);
  if (!file || !file.content) return [];
  const lines = file.content.replace(/\r\n/g, '\n').split('\n');
  const safeStart = Math.max(1, Math.min(lines.length, startLine || 1));
  const safeEnd = Math.max(safeStart, Math.min(lines.length, endLine || safeStart));
  const from = Math.max(1, safeStart - radius);
  const to = Math.min(lines.length, safeEnd + radius);
  const out: Array<{ lineNumber: number; text: string; isTarget: boolean }> = [];
  for (let ln = from; ln <= to; ln += 1) {
    out.push({
      lineNumber: ln,
      text: lines[ln - 1] ?? '',
      isTarget: ln >= safeStart && ln <= safeEnd,
    });
  }
  return out;
}

function batchPhaseLabel(phase?: RepairBatchProgress['phase']): string {
  switch (phase) {
    case 'collecting':
      return 'Step 1/5 · Selecting eligible issues';
    case 'generating':
      return 'Step 2/5 · Generating AI patches';
    case 'reviewing_conflicts':
      return 'Step 3/5 · Checking conflicts';
    case 'applying':
      return 'Step 4/5 · Applying approved changes';
    case 'verifying':
      return 'Step 5/5 · Verifying fixes';
    case 'completed':
      return 'Repair workflow completed';
    default:
      return 'Processing repairs';
  }
}

export const FindingsRepairPanel: React.FC<FindingsRepairPanelProps> = ({
  files,
  dirtyPaths = [],
  projectEdges = [],
  repairedFilePaths,
  report,
  analyzing,
  demoLoading = false,
  analysisError,
  visualStagePhase = null,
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
  onApplyBatchFixes,
  onToggleApproveFix,
  onVerifyFix,
  onRejectFix,
  onDiscardFixError,
  onPreviewStoredFix,
  onStartFixAllWorkflow,
  onOpenBatchPreviewModal,
  onCancelRepairBatch,
  onRevertFileToOriginal,
  onAskAiAboutFinding,
}) => {
  const [activeTab, setActiveTab] = useState<RightPanelTab>('findings');
  const [searchQuery, setSearchQuery] = useState('');
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<RepairStatusFilter>('all');
  const [sortBy, setSortBy] = useState<FindingSortField>('severity');
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(
    selectedFinding?.id ?? null,
  );
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [langIntelOpen, setLangIntelOpen] = useState(false);
  const [manualSectionOpen, setManualSectionOpen] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(60);
  const [diffViewMode, setDiffViewMode] = useState<'unified' | 'split'>('unified');
  const [expandedDiffModal, setExpandedDiffModal] = useState<{
    fix: CodeFixSuggestion;
    finding?: CodeFinding;
  } | null>(null);
  const [historyExpandedIds, setHistoryExpandedIds] = useState<Record<string, boolean>>({});
  const [selectedRepairIds, setSelectedRepairIds] = useState<string[]>([]);

  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const prevScanIdRef = useRef<string | undefined>(report?.scanId);

  const activeFindingsSource = useMemo(() => {
    if (report && !analyzing) return report.findings;
    if (analyzing && liveStream) return liveStream.liveFindings;
    if (visualStagePhase === 'cancelled' && liveStream && liveStream.liveFindings.length > 0) {
      return liveStream.liveFindings;
    }
    return report?.findings || liveStream?.liveFindings || [];
  }, [analyzing, liveStream, report, visualStagePhase]);

  const findingsById = useMemo(() => {
    const map = new Map<string, CodeFinding>();
    for (const f of activeFindingsSource) {
      map.set(f.id, f);
    }
    return map;
  }, [activeFindingsSource]);

  const rootCauseById = useMemo(() => {
    const map = new Map<string, NonNullable<CodeReviewReport['rootCauseGroups']>[number]>();
    for (const grp of report?.rootCauseGroups || []) {
      map.set(grp.id, grp);
    }
    return map;
  }, [report?.rootCauseGroups]);

  const classificationsById = useMemo(() => {
    const map = new Map<string, { eligibility: 'auto_fixable' | 'manual_review'; reason: string }>();
    for (const f of activeFindingsSource) {
      const entry = fixLedger[f.id];
      if (entry?.eligibility) {
        map.set(f.id, {
          eligibility: entry.eligibility,
          reason: entry.eligibilityReason || 'Evaluated for repair eligibility.',
        });
      } else {
        map.set(f.id, classifyFindingForRepair(f, files, report?.dependencyAdvisories));
      }
    }
    return map;
  }, [activeFindingsSource, files, fixLedger, report?.dependencyAdvisories]);

  const allReadyFixes = useMemo(() => {
    const list: CodeFixSuggestion[] = [];
    for (const f of activeFindingsSource) {
      const entry = fixLedger[f.id];
      if (entry?.fix && (entry.status === 'ready' || entry.status === 'conflict')) {
        list.push(entry.fix);
      }
    }
    return list;
  }, [activeFindingsSource, fixLedger]);

  const liveConflictMap = useMemo(
    () => detectPatchConflicts(allReadyFixes, files, dirtyPaths, fixLedger),
    [allReadyFixes, dirtyPaths, files, fixLedger],
  );

  useEffect(() => {
    if (prevScanIdRef.current !== report?.scanId) {
      prevScanIdRef.current = report?.scanId;
      setAssessmentOpen(false);
      setVisibleLimit(60);
      setSelectedRepairIds([]);
      setExpandedFindingId(selectedFinding?.id ?? null);
    }
  }, [report?.scanId, selectedFinding?.id]);

  useEffect(() => {
    setVisibleLimit(60);
  }, [severityFilter, agentFilter, fileFilter, statusFilter, searchQuery]);

  useEffect(() => {
    if (selectedFinding?.id) {
      setExpandedFindingId(selectedFinding.id);
      const el = cardRefs.current[selectedFinding.id];
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [selectedFinding?.id]);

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
      const classification = classificationsById.get(f.id) || {
        eligibility: 'manual_review' as const,
        reason: '',
      };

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
        if (statusFilter === 'applied_not_verified' && repairStatus !== 'applied_not_verified') {
          return false;
        }
        if (
          statusFilter === 'manual_review_required' &&
          repairStatus !== 'manual_review_required' &&
          classification.eligibility !== 'manual_review'
        ) {
          return false;
        }
        if (statusFilter === 'failed' && repairStatus !== 'failed') return false;
        if (statusFilter === 'conflict' && repairStatus !== 'conflict' && !liveConflictMap.conflictingIds.has(f.id)) {
          return false;
        }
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
    classificationsById,
    decisions,
    fileFilter,
    fixLedger,
    liveConflictMap.conflictingIds,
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

  const eligibleForRepair = useMemo(
    () =>
      filteredFindings.filter((f) => {
        const cls = classificationsById.get(f.id);
        const entry = fixLedger[f.id];
        const status = getEffectiveRepairStatus(f, entry);
        return (
          cls?.eligibility === 'auto_fixable' &&
          status !== 'verified_fixed' &&
          entry?.status !== 'manual_review'
        );
      }),
    [classificationsById, filteredFindings, fixLedger],
  );

  const manualReviewFindings = useMemo(
    () =>
      filteredFindings.filter((f) => {
        const cls = classificationsById.get(f.id);
        const entry = fixLedger[f.id];
        const status = getEffectiveRepairStatus(f, entry);
        return cls?.eligibility === 'manual_review' || status === 'manual_review_required';
      }),
    [classificationsById, filteredFindings, fixLedger],
  );

  const generatedPatches = useMemo(
    () =>
      activeFindingsSource
        .filter((f) => Boolean(fixLedger[f.id]?.fix))
        .map((f) => ({
          finding: f,
          entry: fixLedger[f.id]!,
          fix: fixLedger[f.id]!.fix!,
          conflictReason: liveConflictMap.byFindingId[f.id] || null,
        })),
    [activeFindingsSource, fixLedger, liveConflictMap.byFindingId],
  );

  const approvedReadyFixes = useMemo(
    () =>
      generatedPatches
        .filter(
          (item) =>
            item.entry.status === 'ready' &&
            item.entry.approved !== false &&
            item.fix.validation?.valid !== false &&
            !item.conflictReason,
        )
        .map((item) => item.fix),
    [generatedPatches],
  );

  const selectedEligibleSet = useMemo(() => {
    const validEligibleIds = new Set(eligibleForRepair.map((f) => f.id));
    return new Set(selectedRepairIds.filter((id) => validEligibleIds.has(id)));
  }, [eligibleForRepair, selectedRepairIds]);

  const appliedOrVerifiableFindings = useMemo(
    () =>
      activeFindingsSource.filter((f) => {
        const entry = fixLedger[f.id];
        const status = getEffectiveRepairStatus(f, entry);
        return (
          status === 'verified_fixed' ||
          status === 'applied_not_verified' ||
          status === 'failed' ||
          status === 'conflict' ||
          entry?.status === 'applied' ||
          repairedFilePaths.has(f.filePath)
        );
      }),
    [activeFindingsSource, fixLedger, repairedFilePaths],
  );

  const handleToggleFindingRow = (finding: CodeFinding) => {
    if (expandedFindingId === finding.id) {
      setExpandedFindingId(null);
      return;
    }
    onSelectFinding(finding);
    setExpandedFindingId(finding.id);
  };

  const toggleRepairSelection = (findingId: string) => {
    const cls = classificationsById.get(findingId);
    if (cls?.eligibility === 'manual_review') return;
    setSelectedRepairIds((prev) =>
      prev.includes(findingId) ? prev.filter((id) => id !== findingId) : [...prev, findingId],
    );
  };

  const handleSelectAllEligible = () => {
    const allIds = eligibleForRepair.map((f) => f.id);
    if (allIds.length === 0) return;
    if (selectedEligibleSet.size === allIds.length) {
      setSelectedRepairIds([]);
    } else {
      setSelectedRepairIds(allIds);
    }
  };

  const hasSecondaryFilters =
    agentFilter !== 'all' || fileFilter !== 'all' || statusFilter !== 'all' || sortBy !== 'severity';

  const coordinatorRisk = report?.coordinatorAssessment?.overallRisk || null;
  const hasAssessmentContent = Boolean(
    report && (report.coordinatorAssessment?.summary || report.aiSummary),
  );

  return (
    <div
      data-testid="findings-repair-panel"
      className="flex flex-col h-full min-h-0 bg-white dark:bg-[#0D1016] text-zinc-900 dark:text-[#E5E9F0] overflow-hidden"
    >
      {/* FIXED TOP HEADER */}
      <div className="shrink-0 bg-zinc-50/90 dark:bg-[#10141B] border-b border-zinc-200 dark:border-[#202632]">
        <div className="px-4 pt-3 pb-2.5 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2
              data-testid="findings-panel-title"
              className="text-[13px] font-semibold tracking-wide text-zinc-950 dark:text-[#F4F6F8] leading-tight"
            >
              Issues &amp; AI Fix
            </h2>
            <p className="mt-0.5 text-[11.5px] text-zinc-500 dark:text-[#8E98A8] tabular-nums">
              {analyzing
                ? `${activeFindingsSource.length} detected so far`
                : `${severityCountsForFilter.total} ${severityCountsForFilter.total === 1 ? 'issue' : 'issues'} detected`}
              {metrics.verifiedFixedCount > 0 ? ` · ${metrics.verifiedFixedCount} verified fixed` : ''}
            </p>
          </div>

          {onCollapsePanel && (
            <button
              type="button"
              onClick={onCollapsePanel}
              title="Collapse Issues & AI Fix panel"
              aria-label="Collapse Issues & AI Fix panel"
              className="p-1.5 rounded-md text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#1A202B] transition-colors cursor-pointer shrink-0"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* SINGLE COMPACT SEVERITY SUMMARY & INTERACTIVE FILTER STRIP */}
        <div
          data-testid="findings-severity-summary"
          role="group"
          aria-label="Filter issues by severity"
          className="px-4 pb-2.5 flex items-center gap-1 overflow-x-auto"
        >
          {(
            [
              {
                id: 'all' as const,
                label: 'All',
                count: severityCountsForFilter.total,
                dot: '',
                active:
                  'bg-zinc-900 dark:bg-[#E8ECF2] text-white dark:text-[#0B0D10] border-transparent',
              },
              {
                id: 'critical' as const,
                label: 'Critical',
                count: severityCountsForFilter.critical,
                dot: 'bg-rose-500',
                active:
                  'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40',
              },
              {
                id: 'high' as const,
                label: 'High',
                count: severityCountsForFilter.high,
                dot: 'bg-orange-500',
                active:
                  'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/40',
              },
              {
                id: 'medium' as const,
                label: 'Medium',
                count: severityCountsForFilter.medium,
                dot: 'bg-amber-400',
                active:
                  'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40',
              },
              {
                id: 'low' as const,
                label: 'Low',
                count: severityCountsForFilter.low,
                dot: 'bg-sky-400',
                active:
                  'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40',
              },
            ]
          ).map((item) => {
            const isActive = severityFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`severity-filter-${item.id}`}
                aria-pressed={isActive}
                onClick={() => onSeverityFilterChange(item.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium tabular-nums whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive
                    ? item.active
                    : 'border-transparent text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#191F2A] hover:text-zinc-950 dark:hover:text-[#F4F6F8]'
                }`}
              >
                {item.dot && (
                  <span className={`w-1.5 h-1.5 rounded-full ${item.dot}`} aria-hidden="true" />
                )}
                <span>{item.label}</span>
                <span className={isActive ? 'opacity-90' : 'text-zinc-400 dark:text-[#6B7688]'}>
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* TWO CLEAR FULL-WIDTH TABS: FINDINGS | AI REPAIR */}
        <div
          role="tablist"
          aria-label="Issues and repair views"
          className="grid grid-cols-2 border-t border-zinc-200/80 dark:border-[#202632]"
        >
          <button
            type="button"
            role="tab"
            data-testid="tab-findings"
            aria-selected={activeTab === 'findings'}
            onClick={() => setActiveTab('findings')}
            className={`py-2.5 text-[11.5px] font-semibold tracking-wide transition-colors cursor-pointer border-b-2 whitespace-nowrap ${
              activeTab === 'findings'
                ? 'border-cyan-500 text-zinc-950 dark:text-[#F4F6F8] bg-white dark:bg-[#0D1016]'
                : 'border-transparent text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-800 dark:hover:text-[#D5DCE6]'
            }`}
          >
            Findings
          </button>
          <button
            type="button"
            role="tab"
            data-testid="tab-ai-repair"
            aria-selected={activeTab === 'repair'}
            onClick={() => setActiveTab('repair')}
            className={`py-2.5 text-[11.5px] font-semibold tracking-wide transition-colors cursor-pointer border-b-2 whitespace-nowrap ${
              activeTab === 'repair'
                ? 'border-violet-500 text-zinc-950 dark:text-[#F4F6F8] bg-white dark:bg-[#0D1016]'
                : 'border-transparent text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-800 dark:hover:text-[#D5DCE6]'
            }`}
          >
            AI Repair
            {metrics.generatedCount > 0 ? ` (${metrics.generatedCount})` : ''}
          </button>
        </div>
      </div>

      {/* GLOBAL ERROR / ACTIVE PROGRESS BANNERS (ONLY WHEN RELEVANT) */}
      {(analysisError || fixError || repairBatchProgress?.active) && (
        <div className="shrink-0 divide-y divide-zinc-200 dark:divide-[#202632] border-b border-zinc-200 dark:border-[#202632]">
          {repairBatchProgress?.active && (
            <div className="px-4 py-2.5 bg-cyan-500/[0.07] text-[11.5px] text-cyan-900 dark:text-cyan-100 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-medium min-w-0">
                  <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
                  <span className="truncate">{batchPhaseLabel(repairBatchProgress.phase)}</span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="tabular-nums font-mono-dev text-[11px] text-zinc-600 dark:text-cyan-200">
                    {repairBatchProgress.completed}/{repairBatchProgress.total}
                  </span>
                  {onCancelRepairBatch && (
                    <button
                      type="button"
                      onClick={onCancelRepairBatch}
                      className="text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
              {repairBatchProgress.total > 0 && (
                <div className="h-1 w-full rounded-full bg-zinc-200 dark:bg-[#1E2532] overflow-hidden">
                  <div
                    className="h-full bg-cyan-500 transition-all duration-200"
                    style={{
                      width: `${Math.min(100, Math.round((repairBatchProgress.completed / repairBatchProgress.total) * 100))}%`,
                    }}
                  />
                </div>
              )}
              {repairBatchProgress.currentFindingTitle && (
                <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0] truncate">
                  {repairBatchProgress.currentFindingTitle}
                </p>
              )}
            </div>
          )}

          {analysisError && (
            <div className="px-4 py-2 text-[11.5px] text-rose-700 dark:text-rose-300 bg-rose-500/10 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span className="leading-relaxed">{analysisError}</span>
            </div>
          )}

          {fixError && (
            <div
              role="alert"
              className="px-4 py-2 text-[11.5px] text-rose-700 dark:text-rose-200 bg-rose-500/10 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="leading-relaxed">{fixError}</span>
              </div>
              {onDiscardFixError && (
                <button
                  type="button"
                  onClick={onDiscardFixError}
                  aria-label="Dismiss repair error"
                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* EMPTY WORKSPACE STATE */}
      {!report && !analyzing && activeFindingsSource.length === 0 ? (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-8 text-center space-y-2.5">
          {visualStagePhase === 'cancelled' ? (
            <>
              <Ban className="w-7 h-7 text-amber-500" />
              <p className="text-[13px] font-medium text-zinc-900 dark:text-[#F4F6F8]">
                Analysis cancelled
              </p>
              <p className="max-w-xs text-[12px] text-zinc-500 dark:text-[#8E98A8] leading-relaxed">
                Run Review from the top toolbar to scan this repository again.
              </p>
            </>
          ) : (
            <>
              <ShieldCheck className="w-7 h-7 text-zinc-400 dark:text-zinc-600" />
              <p className="text-[13px] font-medium text-zinc-900 dark:text-[#F4F6F8]">
                No analysis results yet
              </p>
              <p className="max-w-xs text-[12px] text-zinc-500 dark:text-[#8E98A8] leading-relaxed">
                Click Run Review in the top bar to detect security, performance, and quality issues and generate AI fixes.
              </p>
            </>
          )}
        </div>
      ) : activeTab === 'findings' ? (
        /* ==================== FINDINGS TAB ==================== */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {analyzing && (
            <div className="px-4 py-2 border-b border-zinc-200 dark:border-[#202632] bg-cyan-500/[0.05] flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-[#C8D0DC] shrink-0">
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
              <span className="truncate">
                {demoLoading ? 'Preparing repository review...' : 'Analysis running — new issues appear below.'}
              </span>
            </div>
          )}

          {visualStagePhase === 'cancelled' && !report && activeFindingsSource.length > 0 && (
            <div className="px-4 py-2 border-b border-amber-500/25 bg-amber-500/[0.07] flex items-center gap-2 text-[11.5px] text-amber-800 dark:text-amber-200 shrink-0">
              <Ban className="w-3.5 h-3.5 shrink-0" />
              <span>Partial results shown — analysis was stopped early.</span>
            </div>
          )}

          {/* Search & Compact Filters */}
          <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-[#202632] space-y-2 shrink-0">
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search errors, files, rules..."
                  aria-label="Search errors"
                  className="w-full pl-8 pr-7 py-1.5 rounded-md border border-zinc-200 dark:border-[#262D3B] bg-zinc-50 dark:bg-[#12161E] text-[12px] text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#6E788A] focus:outline-none focus:border-cyan-500/60"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <button
                type="button"
                aria-expanded={filtersExpanded}
                onClick={() => setFiltersExpanded((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                  filtersExpanded || hasSecondaryFilters
                    ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                    : 'border-zinc-200 dark:border-[#262D3B] bg-zinc-50 dark:bg-[#12161E] text-zinc-700 dark:text-[#B9C2D0] hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filter</span>
              </button>
            </div>

            {filtersExpanded && (
              <div className="grid grid-cols-2 gap-2 pt-1 text-[11.5px]">
                <select
                  value={agentFilter}
                  onChange={(e) => onAgentFilterChange(e.target.value as 'all' | CodeFindingAgent)}
                  aria-label="Filter by agent"
                  className="px-2 py-1.5 rounded-md border border-zinc-200 dark:border-[#262D3B] bg-zinc-50 dark:bg-[#12161E] text-zinc-800 dark:text-[#E5E9F0] focus:outline-none truncate"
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
                  className="px-2 py-1.5 rounded-md border border-zinc-200 dark:border-[#262D3B] bg-zinc-50 dark:bg-[#12161E] text-zinc-800 dark:text-[#E5E9F0] focus:outline-none truncate"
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
                  className="px-2 py-1.5 rounded-md border border-zinc-200 dark:border-[#262D3B] bg-zinc-50 dark:bg-[#12161E] text-zinc-800 dark:text-[#E5E9F0] focus:outline-none truncate"
                >
                  <option value="all">All Statuses</option>
                  <option value="unverified">Pending Fix</option>
                  <option value="ready">Generated</option>
                  <option value="approved">Approved</option>
                  <option value="verified_fixed">Verified Fixed</option>
                  <option value="applied_not_verified">Applied (Not Verified)</option>
                  <option value="manual_review_required">Manual Review</option>
                  <option value="conflict">Conflict</option>
                  <option value="failed">Failed</option>
                  <option value="accepted">Accepted</option>
                  <option value="rejected">Dismissed</option>
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as FindingSortField)}
                  aria-label="Sort findings"
                  className="px-2 py-1.5 rounded-md border border-zinc-200 dark:border-[#262D3B] bg-zinc-50 dark:bg-[#12161E] text-zinc-800 dark:text-[#E5E9F0] focus:outline-none"
                >
                  <option value="severity">Sort: Severity</option>
                  <option value="confidence">Sort: Confidence</option>
                </select>

                {hasSecondaryFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      onAgentFilterChange('all');
                      setFileFilter('all');
                      setStatusFilter('all');
                      setSortBy('severity');
                    }}
                    className="col-span-2 text-left text-[11px] font-medium text-cyan-600 dark:text-cyan-400 hover:underline cursor-pointer"
                  >
                    Reset filters
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Independently Scrollable Findings Feed */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {/* Compact Expandable Overall AI Assessment Bar */}
            {hasAssessmentContent && (
              <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-[#202632] bg-zinc-50/70 dark:bg-[#10141C] flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2 text-[11.5px]">
                  <span className="font-semibold text-zinc-800 dark:text-[#E5E9F0] whitespace-nowrap">
                    Overall AI Assessment
                  </span>
                  {coordinatorRisk && (
                    <span className="text-zinc-500 dark:text-[#8E98A8] capitalize whitespace-nowrap">
                      · Risk: <strong className={
                        coordinatorRisk === 'critical'
                          ? 'text-rose-600 dark:text-rose-400'
                          : coordinatorRisk === 'high'
                            ? 'text-orange-600 dark:text-orange-400'
                            : coordinatorRisk === 'medium'
                              ? 'text-amber-700 dark:text-amber-300'
                              : 'text-sky-600 dark:text-sky-400'
                      }>{coordinatorRisk}</strong>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="toggle-coordinator-assessment"
                  onClick={() => setAssessmentOpen(true)}
                  className="text-[11px] font-medium text-cyan-600 dark:text-cyan-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  View Full Assessment
                </button>
              </div>
            )}

            {/* Compact Optional Language Report Toggle (only when skipped/unsupported files or report exists) */}
            {report?.languageReport && (
              <div className="px-4 py-2 border-b border-zinc-200/70 dark:border-[#1B202B] text-[11px] flex flex-wrap items-center justify-between gap-2 text-zinc-500 dark:text-[#8E98A8]">
                <span className="truncate">
                  {report.languageReport.detectedLanguages.slice(0, 3).join(', ') || 'Source files'}
                  {report.languageReport.skippedFiles.length > 0
                    ? ` · ${report.languageReport.skippedFiles.length} skipped`
                    : ''}
                </span>
                <button
                  type="button"
                  data-testid="language-intel-toggle"
                  onClick={() => setLangIntelOpen((v) => !v)}
                  className="text-cyan-600 dark:text-cyan-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {langIntelOpen ? 'Hide details' : 'Language report'}
                </button>
                {langIntelOpen && (
                  <div
                    data-testid="language-intelligence-details"
                    className="w-full pt-2 space-y-1 text-[11px] text-zinc-600 dark:text-[#9BA4B0]"
                  >
                    <p className="font-mono-dev">
                      {Object.entries(report.languageReport.filesAnalyzedByLanguage)
                        .map(([lang, count]) => `${lang}: ${count}`)
                        .join(' · ')}
                    </p>
                    {report.languageReport.skippedFiles.length > 0 && (
                      <p className="text-amber-700 dark:text-amber-300">
                        Skipped:{' '}
                        {report.languageReport.skippedFiles
                          .slice(0, 5)
                          .map((s) => `${s.path} (${s.reason})`)
                          .join(', ')}
                      </p>
                    )}
                    {report.languageReport.unsupportedExtensions.length > 0 && (
                      <p>
                        Unsupported: {report.languageReport.unsupportedExtensions.join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {report?.aiNotice && (
              <div className="px-4 py-2 text-[11px] text-amber-800 dark:text-amber-200 bg-amber-500/[0.06] border-b border-amber-500/20">
                {report.aiNotice}
              </div>
            )}

            {filteredFindings.length === 0 ? (
              <div className="px-6 py-12 text-center text-[12px] text-zinc-500 dark:text-[#8E98A8]">
                {analyzing
                  ? 'Scanning files — issues will appear as agents complete.'
                  : activeFindingsSource.length === 0
                    ? 'No issues detected in this repository.'
                    : 'No issues match your current search or filter.'}
              </div>
            ) : (
              SEVERITY_ORDER.map((sev) => {
                const groupItems = groupedBySeverity[sev];
                if (groupItems.length === 0) return null;
                const SevIcon = SEVERITY_ICON[sev];
                const totalBucketCount = totalCountsBySeverity[sev];

                return (
                  <section key={sev} aria-label={`${sev} issues`}>
                    <div className="sticky top-0 z-10 px-4 py-1.5 bg-zinc-100/95 dark:bg-[#12161E]/95 backdrop-blur-xs border-b border-zinc-200 dark:border-[#202632] flex items-center justify-between text-[11px] font-semibold">
                      <span className={`inline-flex items-center gap-1.5 capitalize ${SEVERITY_TEXT[sev]}`}>
                        <SevIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{sev}</span>
                      </span>
                      <span className="text-zinc-500 dark:text-[#8E98A8] tabular-nums font-medium">
                        {groupItems.length < totalBucketCount
                          ? `${groupItems.length} of ${totalBucketCount}`
                          : totalBucketCount}
                      </span>
                    </div>

                    <div className="divide-y divide-zinc-200/80 dark:divide-[#1C222D]">
                      {groupItems.map((finding) => {
                        const isExpanded = expandedFindingId === finding.id;
                        const entry = fixLedger[finding.id];
                        const readyFix = entry?.fix || null;
                        const decision = decisions[finding.id] || 'pending';
                        const repairStatus = getEffectiveRepairStatus(finding, entry);
                        const confidencePct = normalizeConfidencePct(
                          finding.confidenceScore,
                          finding.confidence,
                        );
                        const classification = classificationsById.get(finding.id) || {
                          eligibility: 'manual_review' as const,
                          reason: 'Requires manual inspection.',
                        };
                        const conflictReason = liveConflictMap.byFindingId[finding.id] || null;
                        const isGenerating = generatingFixId === finding.id;
                        const isVerifying = verifyingFindingId === finding.id;
                        const isFileModified = repairedFilePaths.has(finding.filePath);
                        const isVerifiedFixed = repairStatus === 'verified_fixed';
                        const isManual =
                          classification.eligibility === 'manual_review' ||
                          repairStatus === 'manual_review_required';
                        const relatedFiles = relatedFilesByPath.get(finding.filePath) || [];
                        const contextLines = isExpanded
                          ? getSurroundingSourceLines(
                              files,
                              finding.filePath,
                              finding.startLine,
                              finding.endLine,
                              2,
                            )
                          : [];

                        return (
                          <div
                            key={finding.id}
                            data-testid={`finding-card-${finding.id}`}
                            ref={(el) => {
                              cardRefs.current[finding.id] = el;
                            }}
                            className={
                              isExpanded
                                ? 'bg-zinc-50/75 dark:bg-[#111620]'
                                : 'bg-transparent'
                            }
                          >
                            {/* Clean Collapsed Issue Row */}
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => handleToggleFindingRow(finding)}
                              className="w-full text-left px-4 py-3 hover:bg-zinc-100/70 dark:hover:bg-[#151B26] transition-colors cursor-pointer"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <p className="text-[13px] font-medium text-zinc-950 dark:text-[#F4F6F8] leading-snug">
                                    {finding.title}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-zinc-500 dark:text-[#8E98A8]">
                                    <span
                                      title={finding.filePath}
                                      className="font-mono-dev text-zinc-700 dark:text-[#B9C2D0] truncate max-w-[190px]"
                                    >
                                      {finding.filePath}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="tabular-nums whitespace-nowrap">
                                      Line {finding.startLine}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="whitespace-nowrap">
                                      {AGENT_LABELS[finding.agent]}
                                    </span>
                                  </div>
                                  {(repairStatus !== 'unverified' ||
                                    conflictReason ||
                                    entry?.status === 'ready' ||
                                    decision !== 'pending') && (
                                    <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-medium pt-0.5">
                                      {conflictReason ? (
                                        <span className="text-orange-600 dark:text-orange-400">
                                          Conflict detected
                                        </span>
                                      ) : repairStatus !== 'unverified' ? (
                                        <span className={outcomeTextClass(repairStatus)}>
                                          {formatRepairOutcomeLabel(repairStatus)}
                                        </span>
                                      ) : entry?.status === 'ready' ? (
                                        <span className="text-cyan-600 dark:text-cyan-400">
                                          AI fix ready
                                        </span>
                                      ) : null}
                                      {decision !== 'pending' && (
                                        <span
                                          className={
                                            decision === 'accepted'
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : 'text-rose-600 dark:text-rose-400'
                                          }
                                        >
                                          {decision === 'accepted' ? 'Accepted' : 'Dismissed'}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>

                                <span className="inline-flex items-center gap-1 pt-0.5 text-[11px] font-medium text-cyan-600 dark:text-cyan-400 whitespace-nowrap shrink-0">
                                  <span>{isExpanded ? 'Hide' : 'View Details'}</span>
                                  {isExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  )}
                                </span>
                              </div>
                            </button>

                            {/* Expanded Actionable Detail + Original Code + AI Fix */}
                            {isExpanded && (
                              <div className="px-4 pb-4 pt-1 space-y-4 border-t border-zinc-200/70 dark:border-[#1E2532]">
                                {/* 1. Issue Explanation & Evidence Summary */}
                                <div className="space-y-2.5 pt-2 text-[12px]">
                                  <div>
                                    <p className="text-[11px] font-semibold text-zinc-500 dark:text-[#8E98A8] mb-1">
                                      What is wrong
                                    </p>
                                    <p className="text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
                                      {finding.explanation || finding.description}
                                    </p>
                                  </div>

                                  {finding.impact && (
                                    <div>
                                      <p className="text-[11px] font-semibold text-zinc-500 dark:text-[#8E98A8] mb-1">
                                        Why it matters
                                      </p>
                                      <p className="text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                                        {finding.impact}
                                      </p>
                                    </div>
                                  )}

                                  <div>
                                    <p className="text-[11px] font-semibold text-zinc-500 dark:text-[#8E98A8] mb-1">
                                      Recommended correction
                                    </p>
                                    <p className="text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                                      {finding.recommendation}
                                    </p>
                                  </div>

                                  <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                                    Confidence: {confidencePct}% · {sanitizeAgentToolLabel(finding.source || finding.tool)} · {finding.ruleId}
                                  </p>

                                  {relatedFiles.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                                      <span className="text-zinc-500 dark:text-[#8E98A8]">
                                        Related files:
                                      </span>
                                      {relatedFiles.slice(0, 4).map((relPath) => (
                                        <button
                                          key={relPath}
                                          type="button"
                                          onClick={() =>
                                            onOpenFile
                                              ? onOpenFile(relPath)
                                              : onSelectFinding({
                                                  ...finding,
                                                  filePath: relPath,
                                                  startLine: 1,
                                                })
                                          }
                                          className="inline-flex items-center gap-1 font-mono-dev text-cyan-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                        >
                                          <GitBranch className="w-3 h-3" />
                                          <span>{relPath}</span>
                                        </button>
                                      ))}
                                    </div>
                                  )}

                                  {finding.rootCauseGroupId && (() => {
                                    const grp = rootCauseById.get(finding.rootCauseGroupId);
                                    if (!grp || grp.findingIds.length <= 1) return null;
                                    const siblingIds = grp.findingIds.filter((id) => id !== finding.id);
                                    return (
                                      <div
                                        data-testid={`root-cause-group-${grp.id}`}
                                        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]"
                                      >
                                        <span className="text-violet-600 dark:text-violet-400 font-medium">
                                          Related occurrences ({grp.findingIds.length}):
                                        </span>
                                        {siblingIds.slice(0, 4).map((sibId) => {
                                          const sib = findingsById.get(sibId);
                                          if (!sib) return null;
                                          return (
                                            <button
                                              key={sibId}
                                              type="button"
                                              onClick={() => onSelectFinding(sib)}
                                              className="font-mono-dev text-violet-600 dark:text-violet-300 hover:underline cursor-pointer"
                                            >
                                              {sib.filePath.split('/').pop()}:{sib.startLine}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    );
                                  })()}
                                </div>

                                {/* 2. ORIGINAL CODE */}
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold text-zinc-700 dark:text-[#C8D0DC]">
                                      Original Code
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => onSelectFinding(finding)}
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-600 dark:text-cyan-400 hover:underline cursor-pointer"
                                    >
                                      <FileCode2 className="w-3 h-3" />
                                      <span>Open in editor</span>
                                    </button>
                                  </div>

                                  {contextLines.length > 0 ? (
                                    <div className="rounded-md border border-zinc-200 dark:border-[#242B38] bg-zinc-950 text-zinc-100 overflow-x-auto">
                                      <pre className="py-2 font-mono-dev text-[11.5px] leading-5">
                                        {contextLines.map((ln) => (
                                          <div
                                            key={ln.lineNumber}
                                            className={`px-3 whitespace-pre ${
                                              ln.isTarget
                                                ? 'bg-rose-500/20 text-rose-100'
                                                : 'text-zinc-300'
                                            }`}
                                          >
                                            <span className="inline-block w-8 select-none text-zinc-500 tabular-nums">
                                              {ln.lineNumber}
                                            </span>
                                            <span>{ln.text || ' '}</span>
                                          </div>
                                        ))}
                                      </pre>
                                    </div>
                                  ) : finding.evidence || finding.snippet ? (
                                    <pre className="rounded-md border border-zinc-200 dark:border-[#242B38] bg-zinc-950 text-zinc-100 p-3 font-mono-dev text-[11.5px] overflow-x-auto leading-5">
                                      <code>{finding.evidence || finding.snippet}</code>
                                    </pre>
                                  ) : (
                                    <p className="text-[11.5px] text-zinc-500 dark:text-[#8E98A8]">
                                      Open the file in the editor to inspect line {finding.startLine}.
                                    </p>
                                  )}
                                </div>

                                {/* 3. AI SUGGESTED FIX WORKFLOW */}
                                <div className="space-y-2.5 pt-2 border-t border-zinc-200/70 dark:border-[#1E2532]">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold text-zinc-700 dark:text-[#C8D0DC]">
                                      AI Suggested Fix
                                    </span>
                                    {readyFix && (
                                      <div className="flex items-center gap-2 text-[11px]">
                                        <div className="inline-flex rounded-md border border-zinc-200 dark:border-[#262D3B] overflow-hidden">
                                          <button
                                            type="button"
                                            onClick={() => setDiffViewMode('unified')}
                                            className={`px-2 py-0.5 cursor-pointer ${
                                              diffViewMode === 'unified'
                                                ? 'bg-zinc-900 dark:bg-[#E8ECF2] text-white dark:text-[#0B0D10] font-medium'
                                                : 'text-zinc-500 dark:text-[#8E98A8]'
                                            }`}
                                          >
                                            Unified
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setDiffViewMode('split')}
                                            className={`px-2 py-0.5 cursor-pointer ${
                                              diffViewMode === 'split'
                                                ? 'bg-zinc-900 dark:bg-[#E8ECF2] text-white dark:text-[#0B0D10] font-medium'
                                                : 'text-zinc-500 dark:text-[#8E98A8]'
                                            }`}
                                          >
                                            Split
                                          </button>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => setExpandedDiffModal({ fix: readyFix, finding })}
                                          title="Expand full diff view"
                                          aria-label="Expand diff view"
                                          className="p-1 rounded text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-950 dark:hover:text-white cursor-pointer"
                                        >
                                          <Maximize2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    )}
                                  </div>

                                  {isManual && (
                                    <div className="rounded-md border border-amber-500/30 bg-amber-500/[0.07] px-3 py-2 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed">
                                      <strong className="font-semibold">Manual Review Required:</strong>{' '}
                                      {classification.reason}
                                    </div>
                                  )}

                                  {conflictReason && (
                                    <div className="rounded-md border border-orange-500/35 bg-orange-500/[0.08] px-3 py-2 text-[11.5px] text-orange-800 dark:text-orange-200 leading-relaxed">
                                      <strong className="font-semibold">Conflict:</strong>{' '}
                                      {conflictReason} Regenerate the fix to match the latest file contents before applying.
                                    </div>
                                  )}

                                  {entry?.error && !conflictReason && (
                                    <div className="rounded-md border border-rose-500/30 bg-rose-500/[0.08] px-3 py-2 text-[11.5px] text-rose-700 dark:text-rose-200 leading-relaxed">
                                      {entry.error}
                                    </div>
                                  )}

                                  {readyFix && (
                                    <div className="space-y-2">
                                      <p className="text-[11.5px] text-zinc-600 dark:text-[#9BA4B0] leading-relaxed">
                                        {readyFix.explanation}
                                      </p>
                                      <LineDiffViewer
                                        originalSnippet={readyFix.originalSnippet}
                                        fixedSnippet={readyFix.fixedSnippet}
                                        startLine={readyFix.startLine}
                                        endLine={readyFix.endLine}
                                        mode={diffViewMode}
                                      />
                                      {readyFix.validation && !readyFix.validation.valid && (
                                        <p className="text-[11px] text-rose-600 dark:text-rose-400">
                                          Syntax check failed: {readyFix.validation.errors.join(' · ')}
                                        </p>
                                      )}
                                    </div>
                                  )}

                                  {/* Verification Status Result */}
                                  {entry?.verification && (
                                    <div
                                      className={`rounded-md border px-3 py-2 text-[11.5px] space-y-0.5 ${outcomeBannerClass(entry.verification.outcome)}`}
                                    >
                                      <div className="flex items-center justify-between gap-2 font-semibold">
                                        <span>{formatRepairOutcomeLabel(entry.verification.outcome)}</span>
                                        <span className="text-[10.5px] font-normal tabular-nums opacity-80">
                                          {new Date(entry.verification.verifiedAt).toLocaleTimeString()}
                                        </span>
                                      </div>
                                      <p className="leading-relaxed opacity-90">{entry.verification.summary}</p>
                                    </div>
                                  )}

                                  {/* Primary Step Actions */}
                                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                    {!isManual && !isVerifiedFixed && !readyFix && (
                                      <button
                                        type="button"
                                        disabled={isGenerating || Boolean(repairBatchProgress?.active)}
                                        onClick={() => onRequestFix(finding)}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-[12px] font-semibold transition-colors disabled:opacity-45 cursor-pointer"
                                      >
                                        {isGenerating ? (
                                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                          <Wrench className="w-3.5 h-3.5" />
                                        )}
                                        <span>{isGenerating ? 'Generating...' : 'Generate AI Fix'}</span>
                                      </button>
                                    )}

                                    {readyFix && entry?.status !== 'verified_fixed' && (
                                      <>
                                        {(entry?.status === 'ready' || conflictReason) && (
                                          <button
                                            type="button"
                                            disabled={
                                              readyFix.validation?.valid === false ||
                                              Boolean(conflictReason) ||
                                              isGenerating
                                            }
                                            onClick={() => onConfirmApplyFix(readyFix)}
                                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[12px] font-semibold transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                                          >
                                            <Check className="w-3.5 h-3.5" />
                                            <span>Approve &amp; Apply</span>
                                          </button>
                                        )}

                                        {!isManual && (
                                          <button
                                            type="button"
                                            disabled={isGenerating || Boolean(repairBatchProgress?.active)}
                                            onClick={() => onRequestFix(finding, { regenerate: true })}
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-zinc-200 dark:border-[#2A3240] bg-white dark:bg-[#151A24] text-zinc-800 dark:text-[#E5E9F0] text-[12px] font-medium hover:bg-zinc-100 dark:hover:bg-[#1C2230] disabled:opacity-45 cursor-pointer"
                                          >
                                            {isGenerating ? (
                                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                            ) : (
                                              <RefreshCw className="w-3.5 h-3.5" />
                                            )}
                                            <span>Regenerate Fix</span>
                                          </button>
                                        )}

                                        {onRejectFix && entry?.status === 'ready' && (
                                          <button
                                            type="button"
                                            onClick={() => onRejectFix(finding)}
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12px] font-medium hover:bg-rose-500/10 cursor-pointer"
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
                                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-cyan-500/35 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 text-[12px] font-medium hover:bg-cyan-500/20 disabled:opacity-45 cursor-pointer"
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
                                        className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-md text-[12px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 cursor-pointer"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        <span>Revert</span>
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Quiet Secondary Utilities */}
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200/60 dark:border-[#1B212D] text-[11.5px]">
                                  <div className="flex items-center gap-3">
                                    <button
                                      type="button"
                                      onClick={() => onSetDecision(finding.id, 'accepted')}
                                      className={`inline-flex items-center gap-1 cursor-pointer transition-colors ${
                                        decision === 'accepted'
                                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                          : 'text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-900 dark:hover:text-white'
                                      }`}
                                    >
                                      <ThumbsUp className="w-3 h-3" />
                                      <span>{decision === 'accepted' ? 'Accepted' : 'Accept'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onSetDecision(finding.id, 'rejected')}
                                      className={`inline-flex items-center gap-1 cursor-pointer transition-colors ${
                                        decision === 'rejected'
                                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                          : 'text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-900 dark:hover:text-white'
                                      }`}
                                    >
                                      <ThumbsDown className="w-3 h-3" />
                                      <span>{decision === 'rejected' ? 'Dismissed' : 'Dismiss'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onAskAiAboutFinding(finding)}
                                      className="inline-flex items-center gap-1 text-zinc-500 dark:text-[#8E98A8] hover:text-cyan-600 dark:hover:text-cyan-400 cursor-pointer transition-colors"
                                    >
                                      <MessageSquareCode className="w-3.5 h-3.5" />
                                      <span>Ask AI</span>
                                    </button>
                                  </div>

                                  {entry?.history && entry.history.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setHistoryExpandedIds((prev) => ({
                                          ...prev,
                                          [finding.id]: !prev[finding.id],
                                        }))
                                      }
                                      className="inline-flex items-center gap-1 text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                                    >
                                      <History className="w-3 h-3" />
                                      <span>History ({entry.history.length})</span>
                                    </button>
                                  )}
                                </div>

                                {historyExpandedIds[finding.id] && entry?.history && entry.history.length > 0 && (
                                  <div className="space-y-1 text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                                    {entry.history.slice(0, 6).map((h) => (
                                      <div key={h.id} className="flex items-start justify-between gap-2">
                                        <span className="leading-snug">{h.summary}</span>
                                        <span className="font-mono-dev text-[10.5px] text-zinc-400 shrink-0 tabular-nums">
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
                  </section>
                );
              })
            )}

            {filteredFindings.length > visibleLimit && (
              <div className="px-4 py-3 border-t border-zinc-200 dark:border-[#202632] flex items-center justify-between gap-2 text-[11.5px]">
                <span className="text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                  Showing {boundedFindings.length} of {filteredFindings.length} findings
                </span>
                <button
                  type="button"
                  data-testid="load-more-findings"
                  onClick={() => setVisibleLimit((n) => n + 60)}
                  className="px-3 py-1.5 rounded-md border border-zinc-200 dark:border-[#2A3240] bg-zinc-50 dark:bg-[#141821] text-zinc-800 dark:text-[#F4F6F8] font-medium hover:bg-zinc-100 dark:hover:bg-[#1C2230] cursor-pointer"
                >
                  Show more ({Math.min(60, filteredFindings.length - visibleLimit)})
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ==================== AI REPAIR CENTER TAB ==================== */
        <div
          data-testid="ai-repair-center"
          className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5"
        >
          {/* Repair Center Header & Compact Dynamic Counters */}
          <div className="space-y-3">
            <div>
              <h3 className="text-[12.5px] font-semibold tracking-wide text-zinc-950 dark:text-[#F4F6F8]">
                AI Repair Center
              </h3>
              <p className="mt-0.5 text-[11.5px] text-zinc-500 dark:text-[#8E98A8]">
                Review eligible issues, generate real patches, inspect diffs, and verify fixes.
              </p>
            </div>

            <div
              data-testid="repair-lifecycle-summary"
              className="grid grid-cols-3 gap-px rounded-lg overflow-hidden border border-zinc-200 dark:border-[#202632] bg-zinc-200 dark:bg-[#202632] text-center"
            >
              {(
                [
                  { label: 'Eligible', value: metrics.eligibleCount, tone: 'text-zinc-950 dark:text-[#F4F6F8]' },
                  { label: 'Generated', value: metrics.generatedCount, tone: 'text-cyan-600 dark:text-cyan-400' },
                  { label: 'Approved', value: metrics.approvedCount, tone: 'text-violet-600 dark:text-violet-400' },
                  { label: 'Applied', value: metrics.appliedCount, tone: 'text-amber-700 dark:text-amber-300' },
                  { label: 'Verified', value: metrics.verifiedFixedCount, tone: 'text-emerald-600 dark:text-emerald-400' },
                  { label: 'Manual Review', value: metrics.manualReviewCount, tone: 'text-zinc-600 dark:text-[#9BA4B0]' },
                ]
              ).map((stat) => (
                <div
                  key={stat.label}
                  className="bg-white dark:bg-[#10141B] py-2.5 px-2"
                >
                  <p className={`text-[15px] font-semibold tabular-nums leading-none ${stat.tone}`}>
                    {stat.value}
                  </p>
                  <p className="mt-1 text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
                    {stat.label}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* STEP 1 — SELECT ISSUES */}
          <section className="space-y-2.5 pt-1 border-t border-zinc-200 dark:border-[#1E2532]">
            <div className="flex items-center justify-between gap-2 pt-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                  Step 1 — Select Issues
                </p>
                <p className="text-[11.5px] text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                  {selectedEligibleSet.size} of {eligibleForRepair.length} eligible selected
                </p>
              </div>
              {eligibleForRepair.length > 0 && (
                <button
                  type="button"
                  data-testid="select-all-eligible-btn"
                  onClick={handleSelectAllEligible}
                  className="text-[11.5px] font-medium text-cyan-600 dark:text-cyan-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  {selectedEligibleSet.size === eligibleForRepair.length
                    ? 'Clear Selection'
                    : 'Select All Eligible'}
                </button>
              )}
            </div>

            {eligibleForRepair.length === 0 ? (
              <p className="text-[12px] text-zinc-500 dark:text-[#8E98A8] py-2">
                No remaining auto-fixable issues in the current filter.
              </p>
            ) : (
              <div className="max-h-56 overflow-y-auto divide-y divide-zinc-200/80 dark:divide-[#1C222D] border border-zinc-200 dark:border-[#202632] rounded-lg">
                {eligibleForRepair.slice(0, 60).map((finding) => {
                  const checked = selectedEligibleSet.has(finding.id);
                  const entry = fixLedger[finding.id];
                  const status = getEffectiveRepairStatus(finding, entry);
                  return (
                    <label
                      key={finding.id}
                      className="flex items-start gap-2.5 px-3 py-2.5 hover:bg-zinc-50 dark:hover:bg-[#141923] cursor-pointer text-[12px]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleRepairSelection(finding.id)}
                        className="mt-0.5 rounded border-zinc-300 dark:border-[#3A4352] accent-cyan-500 cursor-pointer"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-zinc-900 dark:text-[#F4F6F8] leading-snug truncate">
                          {finding.title}
                        </p>
                        <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8] truncate">
                          <span className={SEVERITY_TEXT[finding.severity]}>{finding.severity}</span>
                          {' · '}
                          <span className="font-mono-dev">{finding.filePath}:{finding.startLine}</span>
                          {entry?.status === 'ready' ? ' · Generated' : status !== 'unverified' ? ` · ${formatRepairOutcomeLabel(status)}` : ''}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {manualReviewFindings.length > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  aria-expanded={manualSectionOpen}
                  onClick={() => setManualSectionOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white cursor-pointer"
                >
                  {manualSectionOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>
                    Manual Review Required ({manualReviewFindings.length}) — never auto-selected
                  </span>
                </button>
                {manualSectionOpen && (
                  <div className="mt-2 divide-y divide-zinc-200/70 dark:divide-[#1C222D] border border-zinc-200/80 dark:border-[#202632] rounded-lg max-h-44 overflow-y-auto">
                    {manualReviewFindings.slice(0, 40).map((f) => {
                      const cls = classificationsById.get(f.id);
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            onSelectFinding(f);
                            setActiveTab('findings');
                          }}
                          className="w-full text-left px-3 py-2 hover:bg-zinc-50 dark:hover:bg-[#141923] cursor-pointer space-y-0.5"
                        >
                          <p className="text-[11.5px] font-medium text-zinc-800 dark:text-[#E5E9F0] truncate">
                            {f.title}
                          </p>
                          <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
                            {f.filePath}:{f.startLine} — {cls?.reason || 'Requires manual review'}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* STEP 2 — GENERATE FIXES */}
          <section className="space-y-2.5 pt-3 border-t border-zinc-200 dark:border-[#1E2532]">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Step 2 — Generate Fixes
            </p>
            {onStartFixAllWorkflow && (
              <button
                type="button"
                data-testid="fix-all-button"
                disabled={
                  analyzing ||
                  Boolean(generatingFixId) ||
                  Boolean(repairBatchProgress?.active) ||
                  eligibleForRepair.length === 0
                }
                onClick={() =>
                  onStartFixAllWorkflow(
                    selectedEligibleSet.size > 0
                      ? Array.from(selectedEligibleSet)
                      : undefined,
                  )
                }
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[12.5px] font-semibold tracking-wide transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {repairBatchProgress?.active ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Wrench className="w-4 h-4" />
                )}
                <span>
                  {repairBatchProgress?.active
                    ? 'Generating AI Fixes...'
                    : selectedEligibleSet.size > 0
                      ? `Generate AI Fixes (${selectedEligibleSet.size})`
                      : `Generate AI Fixes (${eligibleForRepair.length} Eligible)`}
                </span>
              </button>
            )}
            <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8]">
              Patches are generated as proposals only. Source files are never changed before your approval.
            </p>
          </section>

          {/* STEP 3 — REVIEW CHANGES */}
          <section className="space-y-2.5 pt-3 border-t border-zinc-200 dark:border-[#1E2532]">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                Step 3 — Review Changes ({generatedPatches.length})
              </p>
              {generatedPatches.length > 0 && (
                <div className="inline-flex rounded-md border border-zinc-200 dark:border-[#262D3B] overflow-hidden text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDiffViewMode('unified')}
                    className={`px-2 py-0.5 cursor-pointer ${
                      diffViewMode === 'unified'
                        ? 'bg-zinc-900 dark:bg-[#E8ECF2] text-white dark:text-[#0B0D10] font-medium'
                        : 'text-zinc-500 dark:text-[#8E98A8]'
                    }`}
                  >
                    Unified
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiffViewMode('split')}
                    className={`px-2 py-0.5 cursor-pointer ${
                      diffViewMode === 'split'
                        ? 'bg-zinc-900 dark:bg-[#E8ECF2] text-white dark:text-[#0B0D10] font-medium'
                        : 'text-zinc-500 dark:text-[#8E98A8]'
                    }`}
                  >
                    Split
                  </button>
                </div>
              )}
            </div>

            {generatedPatches.length === 0 ? (
              <p className="text-[12px] text-zinc-500 dark:text-[#8E98A8]">
                Select eligible issues above and generate fixes to inspect before/after diffs here.
              </p>
            ) : (
              <div className="space-y-3">
                {generatedPatches.map(({ finding, entry, fix, conflictReason }) => {
                  const status = getEffectiveRepairStatus(finding, entry);
                  const isApproved = entry.approved !== false && entry.status === 'ready';
                  const isInvalid = fix.validation?.valid === false;

                  return (
                    <div
                      key={finding.id}
                      className="rounded-lg border border-zinc-200 dark:border-[#242B38] bg-zinc-50/50 dark:bg-[#10141C] p-3 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            {onToggleApproveFix && entry.status === 'ready' && !conflictReason && !isInvalid && (
                              <input
                                type="checkbox"
                                checked={isApproved}
                                onChange={(e) => onToggleApproveFix(finding.id, e.target.checked)}
                                aria-label={`Approve fix for ${finding.title}`}
                                className="accent-emerald-500 cursor-pointer"
                              />
                            )}
                            <p className="text-[12px] font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                              {finding.title}
                            </p>
                          </div>
                          <p className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#8E98A8]">
                            {fix.filePath}:{fix.startLine}–{fix.endLine}
                            {status !== 'unverified' ? ` · ${formatRepairOutcomeLabel(status)}` : ''}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => setExpandedDiffModal({ fix, finding })}
                          title="Open full diff view"
                          aria-label="Open full diff view"
                          className="p-1 text-zinc-500 dark:text-[#8E98A8] hover:text-zinc-950 dark:hover:text-white cursor-pointer shrink-0"
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <p className="text-[11.5px] text-zinc-600 dark:text-[#9BA4B0] leading-relaxed">
                        {fix.explanation}
                      </p>

                      {conflictReason && (
                        <p className="text-[11px] text-orange-600 dark:text-orange-400 font-medium">
                          Conflict: {conflictReason}
                        </p>
                      )}

                      {isInvalid && (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400">
                          Syntax error: {fix.validation?.errors.join(' · ')}
                        </p>
                      )}

                      <LineDiffViewer
                        originalSnippet={fix.originalSnippet}
                        fixedSnippet={fix.fixedSnippet}
                        startLine={fix.startLine}
                        endLine={fix.endLine}
                        mode={diffViewMode}
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        {entry.status === 'ready' && (
                          <button
                            type="button"
                            disabled={isInvalid || Boolean(conflictReason)}
                            onClick={() => onConfirmApplyFix(fix)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-semibold disabled:opacity-45 cursor-pointer"
                          >
                            <Check className="w-3 h-3" />
                            <span>Approve &amp; Apply</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onSelectFinding(finding);
                            if (onPreviewStoredFix) onPreviewStoredFix(fix);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#2A3240] text-[11.5px] text-zinc-700 dark:text-[#D5DCE6] hover:bg-zinc-100 dark:hover:bg-[#1B2230] cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Open File</span>
                        </button>
                        {onRejectFix && entry.status === 'ready' && (
                          <button
                            type="button"
                            onClick={() => onRejectFix(finding)}
                            className="px-2 py-1.5 text-[11.5px] text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                          >
                            Reject
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* STEP 4 — APPROVE & APPLY */}
          <section className="space-y-2.5 pt-3 border-t border-zinc-200 dark:border-[#1E2532]">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Step 4 — Approve &amp; Apply
            </p>
            {liveConflictMap.conflictingIds.size > 0 && (
              <p className="text-[11.5px] text-orange-600 dark:text-orange-400">
                {liveConflictMap.conflictingIds.size} patch(es) have conflicts because source lines changed. Conflicts are skipped automatically to prevent overwriting your edits.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={approvedReadyFixes.length === 0 || Boolean(repairBatchProgress?.active)}
                onClick={() => {
                  if (onApplyBatchFixes) {
                    void onApplyBatchFixes(approvedReadyFixes);
                  } else if (onOpenBatchPreviewModal) {
                    onOpenBatchPreviewModal();
                  }
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[12px] font-semibold disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Approve &amp; Apply ({approvedReadyFixes.length})</span>
              </button>
              {onOpenBatchPreviewModal && generatedPatches.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenBatchPreviewModal}
                  className="px-3 py-2 rounded-md border border-zinc-200 dark:border-[#2A3240] text-[12px] font-medium text-zinc-700 dark:text-[#D5DCE6] hover:bg-zinc-100 dark:hover:bg-[#1B2230] cursor-pointer"
                >
                  Review All
                </button>
              )}
            </div>
          </section>

          {/* STEP 5 — VERIFY */}
          <section className="space-y-2.5 pt-3 border-t border-zinc-200 dark:border-[#1E2532]">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Step 5 — Verify
            </p>
            {appliedOrVerifiableFindings.length === 0 ? (
              <p className="text-[12px] text-zinc-500 dark:text-[#8E98A8]">
                Apply an approved patch above to run real verification checks. Issues are marked Verified Fixed only when verification passes.
              </p>
            ) : (
              <div className="divide-y divide-zinc-200/80 dark:divide-[#1C222D] border border-zinc-200 dark:border-[#202632] rounded-lg">
                {appliedOrVerifiableFindings.map((finding) => {
                  const entry = fixLedger[finding.id];
                  const outcome = getEffectiveRepairStatus(finding, entry);
                  const isVerifying = verifyingFindingId === finding.id;
                  return (
                    <div
                      key={finding.id}
                      className="px-3 py-2.5 flex items-start justify-between gap-2 text-[11.5px]"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="font-medium text-zinc-900 dark:text-[#F4F6F8] truncate">
                          {finding.title}
                        </p>
                        <p className={`font-semibold text-[11px] ${outcomeTextClass(outcome)}`}>
                          {formatRepairOutcomeLabel(outcome)}
                        </p>
                        {entry?.verification?.summary && (
                          <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8] leading-snug">
                            {entry.verification.summary}
                          </p>
                        )}
                      </div>
                      {onVerifyFix && outcome !== 'verified_fixed' && (
                        <button
                          type="button"
                          disabled={isVerifying}
                          onClick={() => onVerifyFix(finding)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-cyan-500/35 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 text-[11px] font-medium hover:bg-cyan-500/20 disabled:opacity-45 cursor-pointer shrink-0"
                        >
                          {isVerifying ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <ShieldCheck className="w-3 h-3" />
                          )}
                          <span>Verify</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* FULL COORDINATOR ASSESSMENT DRAWER / MODAL */}
      {assessmentOpen && report && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          onClick={() => setAssessmentOpen(false)}
        >
          <div
            data-testid="consolidated-agent-report"
            role="dialog"
            aria-modal="true"
            aria-label="Overall AI Assessment"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-xl border border-zinc-200 dark:border-[#262D3B] bg-white dark:bg-[#10141C] shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-[#202632] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-[14px] font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                  Overall AI Assessment
                </h3>
                <p className="text-[12px] text-zinc-500 dark:text-[#8E98A8] mt-0.5 capitalize">
                  {coordinatorRisk ? `Risk: ${coordinatorRisk}` : 'Multi-agent summary'}
                  {report.coordinatorAssessment?.conflictsResolved
                    ? ` · ${report.coordinatorAssessment.conflictsResolved} duplicates reconciled`
                    : ''}
                  {githubMeta?.branch ? ` · ${githubMeta.branch}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssessmentOpen(false)}
                aria-label="Close assessment"
                className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-[13px] leading-relaxed text-zinc-700 dark:text-[#D5DCE6]">
              <p>{report.coordinatorAssessment?.summary || report.aiSummary}</p>

              {report.coordinatorAssessment?.topPriorities &&
                report.coordinatorAssessment.topPriorities.length > 0 && (
                  <div>
                    <h4 className="text-[11.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8] mb-2">
                      Top Priorities
                    </h4>
                    <ul className="list-disc pl-5 space-y-1.5 text-[12.5px]">
                      {report.coordinatorAssessment.topPriorities.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

              {report.coordinatorAssessment?.strengths &&
                report.coordinatorAssessment.strengths.length > 0 && (
                  <div>
                    <h4 className="text-[11.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8] mb-2">
                      Strengths Observed
                    </h4>
                    <ul className="list-disc pl-5 space-y-1.5 text-[12.5px]">
                      {report.coordinatorAssessment.strengths.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
            </div>
          </div>
        </div>
      )}

      {/* EXPANDED DIFF OVERLAY MODAL */}
      {expandedDiffModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          onClick={() => setExpandedDiffModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Expanded patch diff preview"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl max-h-[86vh] flex flex-col rounded-xl border border-zinc-200 dark:border-[#262D3B] bg-white dark:bg-[#10141C] shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-[#202632] flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                  {expandedDiffModal.finding?.title || 'AI Patch Diff'}
                </h3>
                <p className="text-[12px] font-mono-dev text-zinc-500 dark:text-[#8E98A8]">
                  {expandedDiffModal.fix.filePath}:{expandedDiffModal.fix.startLine}–{expandedDiffModal.fix.endLine}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDiffViewMode((m) => (m === 'unified' ? 'split' : 'unified'))
                  }
                  className="px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#2A3240] text-[12px] font-medium text-zinc-700 dark:text-[#D5DCE6] cursor-pointer"
                >
                  {diffViewMode === 'unified' ? 'Split View' : 'Unified View'}
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedDiffModal(null)}
                  aria-label="Close diff preview"
                  className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-5 space-y-4">
              <p className="text-[13px] text-zinc-700 dark:text-[#C8D0DC] leading-relaxed">
                {expandedDiffModal.fix.explanation}
              </p>
              <LineDiffViewer
                originalSnippet={expandedDiffModal.fix.originalSnippet}
                fixedSnippet={expandedDiffModal.fix.fixedSnippet}
                startLine={expandedDiffModal.fix.startLine}
                endLine={expandedDiffModal.fix.endLine}
                mode={diffViewMode}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
