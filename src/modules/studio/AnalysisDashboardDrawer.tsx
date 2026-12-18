import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  FolderTree,
  Gauge,
  GripHorizontal,
  Layers,
  Loader2,
  Network,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AgentExecutionSummary,
  AgentLifecycleState,
  CodeFinding,
  CodeProjectFile,
  CodeReviewReport,
  GitHubImportMetadata,
} from '../../types/contracts';
import type { PrimaryAgentId } from './AgentIntelligenceBoard';
import type { EndgameVisualSession } from './uploadMetadata';

export type DashboardAnalysisStatus =
  | 'Waiting'
  | 'Running'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export type DashboardPanelMode = 'collapsed' | 'expanded_initial' | 'expanded_manual';

interface AgentCardConfig {
  id: PrimaryAgentId;
  name: string;
  description: string;
  accentBorder: string;
  accentIconBg: string;
  accentText: string;
  accentGlow: string;
  Icon: React.FC<{ className?: string }>;
}

const DASHBOARD_AGENTS: AgentCardConfig[] = [
  {
    id: 'security',
    name: 'Security Agent',
    description:
      'Investigates security vulnerabilities, insecure configurations, and potential security risks.',
    accentBorder: 'border-rose-500/25 hover:border-rose-400/50',
    accentIconBg: 'bg-rose-500/12 border-rose-500/25',
    accentText: 'text-rose-500 dark:text-rose-400',
    accentGlow: 'from-rose-500/25 via-rose-500/5 to-transparent',
    Icon: ShieldAlert,
  },
  {
    id: 'performance',
    name: 'Performance Agent',
    description:
      'Investigates performance bottlenecks, inefficient operations, and resource-management concerns.',
    accentBorder: 'border-cyan-500/25 hover:border-cyan-400/50',
    accentIconBg: 'bg-cyan-500/12 border-cyan-500/25',
    accentText: 'text-cyan-600 dark:text-cyan-400',
    accentGlow: 'from-cyan-500/25 via-cyan-500/5 to-transparent',
    Icon: Gauge,
  },
  {
    id: 'quality',
    name: 'Code Quality Agent',
    description:
      'Examines code structure, maintainability problems, and language-specific issues.',
    accentBorder: 'border-emerald-500/25 hover:border-emerald-400/50',
    accentIconBg: 'bg-emerald-500/12 border-emerald-500/25',
    accentText: 'text-emerald-600 dark:text-emerald-400',
    accentGlow: 'from-emerald-500/25 via-emerald-500/5 to-transparent',
    Icon: Code2,
  },
  {
    id: 'coordinator',
    name: 'Coordinator Agent',
    description:
      'Consolidates results, removes duplicate findings, validates evidence, and prepares the final report.',
    accentBorder: 'border-violet-500/25 hover:border-violet-400/50',
    accentIconBg: 'bg-violet-500/12 border-violet-500/25',
    accentText: 'text-violet-600 dark:text-violet-400',
    accentGlow: 'from-violet-500/25 via-violet-500/5 to-transparent',
    Icon: Network,
  },
];

export const INITIAL_PRESENTATION_DURATION_MS = 4500;
const DRAG_ACTIVATION_PX = 6;
const DRAG_SNAP_THRESHOLD_PX = 48;

function countUniqueFolders(files: CodeProjectFile[]): number {
  const folderSet = new Set<string>();
  for (const file of files) {
    const clean = file.path.replace(/^\/+/, '');
    const parts = clean.split('/').filter(Boolean);
    let accum = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      accum = accum ? `${accum}/${parts[i]}` : parts[i];
      folderSet.add(accum);
    }
  }
  return folderSet.size;
}

function mapAgentStatusLabel(params: {
  lifecycleState?: AgentLifecycleState;
  execStatus?: AgentExecutionSummary['status'];
  stagePhase?: EndgameVisualSession['stagePhase'];
  analyzing: boolean;
  isLiveActive?: boolean;
  hasCompletedEntry?: boolean;
  hasError?: boolean;
}): DashboardAnalysisStatus {
  const {
    lifecycleState,
    execStatus,
    stagePhase,
    analyzing,
    isLiveActive,
    hasCompletedEntry,
    hasError,
  } = params;

  if (stagePhase === 'cancelled') {
    if (lifecycleState === 'completed' || execStatus === 'completed' || hasCompletedEntry) {
      return 'Completed';
    }
    if (lifecycleState === 'failed' || execStatus === 'failed') {
      return 'Failed';
    }
    return 'Cancelled';
  }

  if (lifecycleState === 'failed' || execStatus === 'failed') {
    return 'Failed';
  }
  if (lifecycleState === 'completed' || execStatus === 'completed' || hasCompletedEntry) {
    return 'Completed';
  }
  if (
    analyzing &&
    (isLiveActive ||
      lifecycleState === 'initializing' ||
      lifecycleState === 'analyzing' ||
      lifecycleState === 'investigating_context' ||
      lifecycleState === 'validating_findings')
  ) {
    return 'Running';
  }
  if (!analyzing && hasError && !hasCompletedEntry) {
    return 'Failed';
  }
  return 'Waiting';
}

function statusBadgeTone(status: DashboardAnalysisStatus): string {
  switch (status) {
    case 'Running':
      return 'border-cyan-500/35 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300';
    case 'Completed':
      return 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'Failed':
      return 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300';
    case 'Cancelled':
      return 'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300';
    default:
      return 'border-zinc-300/80 dark:border-[#2A313D] bg-zinc-100/80 dark:bg-[#171C25] text-zinc-600 dark:text-[#9BA4B0]';
  }
}

export interface AnalysisDashboardDrawerProps {
  sourceLabel: string;
  githubMeta: GitHubImportMetadata | null;
  files: CodeProjectFile[];
  languageSummary: Array<{ language: string; fileCount: number; findingCount: number }>;
  dependencyEdgesCount?: number;
  analyzing: boolean;
  report: CodeReviewReport | null;
  visualSession: EndgameVisualSession | null;
  analysisError: string | null;
  presentationKey: string | null;
  selectedAgentId: PrimaryAgentId | null;
  onSelectAgent: (agentId: PrimaryAgentId) => void;
  onCancelAnalysis?: () => void;
  metricsTotalUnresolved: number;
  unresolvedCounts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  verifiedFixedCount: number;
  onSelectSeverityChip?: (severity: 'all' | 'critical' | 'high' | 'medium' | 'low') => void;
}

export const AnalysisDashboardDrawer: React.FC<AnalysisDashboardDrawerProps> = ({
  sourceLabel,
  githubMeta,
  files,
  languageSummary,
  dependencyEdgesCount = 0,
  analyzing,
  report,
  visualSession,
  analysisError,
  presentationKey,
  selectedAgentId,
  onSelectAgent,
  onCancelAnalysis,
  metricsTotalUnresolved,
  unresolvedCounts,
  verifiedFixedCount,
  onSelectSeverityChip,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [panelMode, setPanelMode] = useState<DashboardPanelMode>('collapsed');
  const [remainingMs, setRemainingMs] = useState<number>(0);

  // Pointer drag state
  const [isDragging, setIsDragging] = useState(false);
  const [dragDeltaY, setDragDeltaY] = useState(0);
  const dragOriginRef = useRef<{
    startY: number;
    modeAtStart: DashboardPanelMode;
    activated: boolean;
    pointerId: number;
    captureEl: HTMLElement | null;
  } | null>(null);
  const completedKeysRef = useRef<Set<string>>(new Set());
  const activeDeadlineRef = useRef<{ key: string; expiresAt: number } | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);

  const isExpanded = panelMode !== 'collapsed';

  // Exact 5.5-second (5500ms) initial presentation timer.
  // Independent of whether backend finishes before or after 5.5s, and resilient to StrictMode remounts.
  useEffect(() => {
    if (!presentationKey) return;
    if (completedKeysRef.current.has(presentationKey)) return;

    const now = Date.now();
    const expiresAt =
      activeDeadlineRef.current?.key === presentationKey
        ? activeDeadlineRef.current.expiresAt
        : now + INITIAL_PRESENTATION_DURATION_MS;
    activeDeadlineRef.current = { key: presentationKey, expiresAt };

    setPanelMode('expanded_initial');
    setRemainingMs(Math.max(0, expiresAt - now));

    const intervalId = window.setInterval(() => {
      const left = Math.max(0, expiresAt - Date.now());
      setRemainingMs(left);
    }, 100);

    const timerId = window.setTimeout(() => {
      window.clearInterval(intervalId);
      completedKeysRef.current.add(presentationKey);
      activeDeadlineRef.current = null;
      setRemainingMs(0);
      setPanelMode((curr) => (curr === 'expanded_initial' ? 'collapsed' : curr));
    }, Math.max(0, expiresAt - now));

    return () => {
      window.clearTimeout(timerId);
      window.clearInterval(intervalId);
    };
  }, [presentationKey]);

  const markPresentationHandled = useCallback(() => {
    if (presentationKey) {
      completedKeysRef.current.add(presentationKey);
    }
    activeDeadlineRef.current = null;
    setRemainingMs(0);
  }, [presentationKey]);

  // Escape key collapses an expanded drawer cleanly
  useEffect(() => {
    if (!isExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        markPresentationHandled();
        setPanelMode('collapsed');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isExpanded, markPresentationHandled]);

  const folderCount = useMemo(() => countUniqueFolders(files), [files]);

  const overallStatus: DashboardAnalysisStatus = useMemo(() => {
    if (visualSession?.stagePhase === 'cancelled') return 'Cancelled';
    if (analyzing || visualSession?.stagePhase === 'analyzing') return 'Running';
    if (analysisError || visualSession?.stagePhase === 'error') return 'Failed';
    if (report || visualSession?.stagePhase === 'completed') return 'Completed';
    return 'Waiting';
  }, [analysisError, analyzing, report, visualSession?.stagePhase]);

  const summaryMap = useMemo(() => {
    const map = new Map<PrimaryAgentId, AgentExecutionSummary>();
    for (const st of report?.agentStatuses || []) {
      if (st.agent === 'security' || st.agent === 'performance' || st.agent === 'quality') {
        map.set(st.agent, st);
      }
    }
    if (report?.coordinatorStatus) {
      map.set('coordinator', report.coordinatorStatus);
    }
    return map;
  }, [report?.agentStatuses, report?.coordinatorStatus]);

  const agentCards = useMemo(() => {
    return DASHBOARD_AGENTS.map((def) => {
      const liveDetail = visualSession?.agentDetails?.[def.id];
      const liveCompleted = visualSession?.completedAgents?.[def.id];
      const liveActive = visualSession?.activeAgents?.includes(def.id);
      const reportSummary = summaryMap.get(def.id);

      const status = mapAgentStatusLabel({
        lifecycleState: reportSummary?.lifecycleState || liveDetail?.lifecycleState,
        execStatus: reportSummary?.status || liveCompleted?.status,
        stagePhase: visualSession?.stagePhase,
        analyzing,
        isLiveActive: liveActive,
        hasCompletedEntry: Boolean(liveCompleted || reportSummary?.status === 'completed'),
        hasError: Boolean(analysisError && !report),
      });

      const liveFindingsForAgent = (visualSession?.liveFindings || []).filter((f: CodeFinding) => {
        if (def.id === 'coordinator') return false;
        if (def.id === 'security') return f.agent === 'security' || f.agent === 'dependencies';
        return f.agent === def.id;
      }).length;

      const reportFindingsForAgent =
        def.id === 'coordinator'
          ? report?.findings.length ?? 0
          : def.id === 'security'
            ? (report?.byAgent.security || 0) + (report?.byAgent.dependencies || 0)
            : report?.byAgent[def.id] || 0;

      const findingsCount =
        report && !analyzing
          ? reportFindingsForAgent
          : liveCompleted?.findingsCount ??
            liveDetail?.findingsCount ??
            (def.id === 'coordinator'
              ? visualSession?.liveFindings.length ?? 0
              : liveFindingsForAgent);

      const filesInspectedCount =
        reportSummary?.filesInspected?.length ?? liveDetail?.filesInspected?.length ?? 0;

      const durationMs =
        reportSummary?.durationMs ?? liveDetail?.durationMs ?? liveCompleted?.durationMs;

      const subDetail =
        status === 'Running' && liveDetail?.lifecycleState
          ? liveDetail.lifecycleState.replace(/_/g, ' ')
          : status === 'Running' && liveDetail?.message
            ? liveDetail.message
            : reportSummary?.completionSummary || liveDetail?.completionSummary || null;

      return {
        ...def,
        status,
        findingsCount,
        filesInspectedCount,
        durationMs,
        subDetail,
      };
    });
  }, [analysisError, analyzing, report, summaryMap, visualSession]);

  const completedAgentsCount = useMemo(
    () => agentCards.filter((c) => c.status === 'Completed').length,
    [agentCards],
  );

  const liveFindingsList = useMemo(() => {
    if (report && !analyzing) {
      return {
        total: metricsTotalUnresolved,
        critical: unresolvedCounts.critical,
        high: unresolvedCounts.high,
        medium: unresolvedCounts.medium,
        low: unresolvedCounts.low,
      };
    }
    const items = visualSession?.liveFindings || [];
    const counts = { total: items.length, critical: 0, high: 0, medium: 0, low: 0 };
    for (const f of items) {
      counts[f.severity] += 1;
    }
    return counts;
  }, [analyzing, metricsTotalUnresolved, report, unresolvedCounts, visualSession?.liveFindings]);

  const expandManual = useCallback(() => {
    markPresentationHandled();
    setPanelMode('expanded_manual');
  }, [markPresentationHandled]);

  const collapseManual = useCallback(() => {
    markPresentationHandled();
    setPanelMode('collapsed');
  }, [markPresentationHandled]);

  const failedAgentsList = useMemo(
    () => agentCards.filter((c) => c.status === 'Failed'),
    [agentCards],
  );

  const effectiveOverallStatus: DashboardAnalysisStatus = useMemo(() => {
    if (overallStatus === 'Cancelled' || overallStatus === 'Running' || overallStatus === 'Failed') {
      return overallStatus;
    }
    if (overallStatus === 'Completed' && failedAgentsList.length === agentCards.length) {
      return 'Failed';
    }
    return overallStatus;
  }, [agentCards.length, failedAgentsList.length, overallStatus]);

  const dependencyInfoSummary = useMemo(() => {
    const manifestCount = files.filter((f) => {
      const base = f.name.toLowerCase();
      return (
        base === 'package.json' ||
        base === 'requirements.txt' ||
        base === 'cargo.toml' ||
        base === 'go.mod' ||
        base === 'pom.xml' ||
        base === 'pyproject.toml'
      );
    }).length;
    const edgesCount =
      visualSession?.contextSummary?.dependencyEdgesCount ?? dependencyEdgesCount;
    const advisoriesCount = report?.dependencyAdvisories?.length ?? 0;
    const parts: string[] = [];
    if (edgesCount > 0) parts.push(`${edgesCount} dep links`);
    if (manifestCount > 0) parts.push(`${manifestCount} manifest${manifestCount === 1 ? '' : 's'}`);
    if (advisoriesCount > 0) {
      parts.push(`${advisoriesCount} advisor${advisoriesCount === 1 ? 'y' : 'ies'}`);
    }
    return parts.join(' · ');
  }, [dependencyEdgesCount, files, report?.dependencyAdvisories?.length, visualSession?.contextSummary?.dependencyEdgesCount]);

  // Pointer drag lifecycle on window so mouse & touch dragging stay silky smooth even outside handle bounds
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin || e.pointerId !== origin.pointerId) return;
      const delta = e.clientY - origin.startY;
      if (!origin.activated && Math.abs(delta) >= DRAG_ACTIVATION_PX) {
        origin.activated = true;
        setIsDragging(true);
      }
      if (!origin.activated) return;

      if (origin.modeAtStart === 'collapsed') {
        // Dragging down from collapsed bar
        setDragDeltaY(Math.max(0, Math.min(360, delta)));
      } else {
        // Dragging up from expanded drawer
        setDragDeltaY(Math.min(0, Math.max(-380, delta)));
      }
    };

    const onPointerEnd = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin || e.pointerId !== origin.pointerId) return;
      if (origin.captureEl) {
        try {
          if (origin.captureEl.hasPointerCapture?.(e.pointerId)) {
            origin.captureEl.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore pointer capture release errors on detached elements
        }
      }
      const delta = e.clientY - origin.startY;
      const wasActivated = origin.activated;
      const modeAtStart = origin.modeAtStart;
      dragOriginRef.current = null;
      setIsDragging(false);
      setDragDeltaY(0);

      if (!wasActivated) return;

      if (modeAtStart === 'collapsed') {
        if (delta >= DRAG_SNAP_THRESHOLD_PX) {
          markPresentationHandled();
          setPanelMode('expanded_manual');
        }
      } else if (delta <= -DRAG_SNAP_THRESHOLD_PX) {
        markPresentationHandled();
        setPanelMode('collapsed');
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
    };
  }, [markPresentationHandled]);

  const beginDragPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    modeAtStart: DashboardPanelMode,
  ) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const target = e.target as HTMLElement | null;
    // Allow drag if initiated directly on a drag handle OR non-interactive area of the bar,
    // never hijack clicks on agent cards, Cancel, inputs, or inner action buttons.
    if (target) {
      const interactive = target.closest('button, a, input, select, [data-no-drag="true"]');
      const isDragHandle = Boolean(target.closest('[data-drag-handle="true"]'));
      if (interactive && !isDragHandle) return;
    }
    const captureEl = e.currentTarget;
    try {
      captureEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic events or unsupported environments can fall back to window listeners
    }
    dragOriginRef.current = {
      startY: e.clientY,
      modeAtStart,
      activated: false,
      pointerId: e.pointerId,
      captureEl,
    };
  };

  const handleDragHandleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown' && !isExpanded) {
      e.preventDefault();
      expandManual();
    } else if (e.key === 'ArrowUp' && isExpanded) {
      e.preventDefault();
      collapseManual();
    }
  };

  const transitionDuration = prefersReducedMotion ? 0.01 : 0.6;
  const drawerTransition = {
    duration: transitionDuration,
    ease: [0.22, 1, 0.36, 1] as const,
  };

  const showDragPreviewOverlay = isDragging && panelMode === 'collapsed' && dragDeltaY > 12;

  return (
    <div className="relative z-30 shrink-0">
      {/* STAGE 2 COMPACT TOP BAR (always accessible, never blocks code editor) */}
      <div
        data-testid="analysis-compact-bar"
        onPointerDown={(e) => beginDragPointerDown(e, panelMode)}
        className={`px-3.5 py-1.5 border-b border-zinc-200/85 dark:border-[#222936] bg-zinc-50/95 dark:bg-[#0D1118] flex flex-wrap items-center justify-between gap-2 select-none touch-none ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-semibold tracking-wider uppercase text-zinc-900 dark:text-[#F4F6F8]">
            {effectiveOverallStatus === 'Running' ? (
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
            ) : effectiveOverallStatus === 'Completed' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            ) : effectiveOverallStatus === 'Failed' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            ) : effectiveOverallStatus === 'Cancelled' ? (
              <Ban className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
            )}
            <span>PRISM AI ANALYSIS</span>
          </span>

          <span className="text-zinc-300 dark:text-[#2B3342]">|</span>

          <span className="font-mono-dev text-zinc-700 dark:text-[#D5DCE6] truncate max-w-[180px]">
            {sourceLabel || 'Workspace'}
          </span>

          <span className="text-zinc-300 dark:text-[#2B3342]">|</span>

          <button
            type="button"
            data-testid="compact-agent-summary-trigger"
            onClick={() => (isExpanded ? collapseManual() : expandManual())}
            className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-zinc-200/70 dark:hover:bg-[#171D28] text-zinc-700 dark:text-[#C8D0DC] font-medium tabular-nums cursor-pointer transition-colors"
            title={isExpanded ? 'Collapse analysis dashboard' : 'Expand analysis dashboard'}
          >
            <span>
              {completedAgentsCount}/4 AGENTS
            </span>
          </button>

          <span className="text-zinc-300 dark:text-[#2B3342]">|</span>

          <button
            type="button"
            onClick={() => (isExpanded ? collapseManual() : expandManual())}
            className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-zinc-200/70 dark:hover:bg-[#171D28] text-zinc-800 dark:text-[#F4F6F8] font-semibold tabular-nums cursor-pointer transition-colors"
          >
            <span>{liveFindingsList.total} FINDINGS</span>
            {liveFindingsList.critical > 0 && (
              <span className="text-[10px] font-medium text-rose-600 dark:text-rose-400">
                ({liveFindingsList.critical} crit)
              </span>
            )}
          </button>

          <span className="text-zinc-300 dark:text-[#2B3342] hidden sm:inline">|</span>

          <span
            data-testid="compact-analysis-status"
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${statusBadgeTone(effectiveOverallStatus)}`}
          >
            {effectiveOverallStatus}
            {failedAgentsList.length > 0 && effectiveOverallStatus === 'Completed'
              ? ` (${failedAgentsList.length} agent failed)`
              : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {analyzing && onCancelAnalysis && (
            <button
              type="button"
              data-testid="cancel-agent-analysis-btn"
              onClick={onCancelAnalysis}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-[10.5px] font-medium text-rose-700 dark:text-rose-300 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Cancel</span>
            </button>
          )}

          <button
            type="button"
            data-drag-handle="true"
            data-testid="analysis-drawer-toggle-btn"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? 'Collapse AI analysis dashboard' : 'Expand or drag AI analysis dashboard'}
            onKeyDown={handleDragHandleKeyDown}
            onClick={() => {
              if (isExpanded) collapseManual();
              else expandManual();
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-[#28303E] bg-white dark:bg-[#131822] hover:bg-zinc-100 dark:hover:bg-[#1A2130] text-[11px] font-medium text-zinc-700 dark:text-[#E5E9F0] cursor-pointer"
          >
            <GripHorizontal className="w-3.5 h-3.5 text-cyan-500" />
            <span className="hidden sm:inline">
              {isExpanded ? 'Collapse' : 'Drag / Expand'}
            </span>
            {isExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* STAGE 1 — FULL AI ANALYSIS DASHBOARD OVERLAY DRAWER */}
      <AnimatePresence>
        {(isExpanded || showDragPreviewOverlay) && (
          <motion.div
            key="dashboard-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: showDragPreviewOverlay ? Math.min(0.6, dragDeltaY / 280) : 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.3 }}
            onClick={collapseManual}
            aria-hidden="true"
            className="fixed inset-x-0 bottom-0 top-[88px] z-30 bg-black/45 backdrop-blur-[2px]"
          />
        )}
      </AnimatePresence>

      <div className="absolute left-0 right-0 top-full z-40 overflow-hidden pointer-events-none">
        <AnimatePresence>
          {(isExpanded || showDragPreviewOverlay) && (
            <motion.section
              ref={drawerRef}
              key="stage1-analysis-dashboard"
              data-testid="stage1-analysis-dashboard"
              aria-label="PRISM AI Analysis Dashboard"
              initial={{ y: '-100%', opacity: 0.92 }}
              animate={{
                y: isDragging
                  ? panelMode === 'collapsed'
                    ? Math.min(0, -320 + dragDeltaY)
                    : dragDeltaY
                  : 0,
                opacity: 1,
              }}
              exit={{ y: '-105%', opacity: 0.85 }}
              transition={isDragging ? { duration: 0 } : drawerTransition}
              onPointerDown={(e) => beginDragPointerDown(e, panelMode)}
              className="pointer-events-auto border-b border-zinc-200 dark:border-[#242C3A] bg-white/98 dark:bg-[#0B0F17]/98 backdrop-blur-xl shadow-[0_24px_60px_-15px_rgba(0,0,0,0.65)] max-h-[calc(100vh-120px)] overflow-y-auto"
            >
              <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 space-y-3.5">
                {/* Repository Metadata Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-zinc-200/80 dark:border-[#1E2532]">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 text-[10.5px] font-semibold uppercase tracking-wider text-cyan-700 dark:text-cyan-300">
                        <Sparkles className="w-3 h-3" />
                        <span>PRISM AI · Multi-Agent Analysis</span>
                      </span>
                      <h2 className="text-sm sm:text-base font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                        {sourceLabel || 'Active Repository'}
                      </h2>
                      {githubMeta && (
                        <span className="text-[11px] font-mono-dev text-zinc-500 dark:text-[#8E98A8]">
                          {githubMeta.branch}
                          {githubMeta.pullNumber ? ` · PR #${githubMeta.pullNumber}` : ''}
                        </span>
                      )}
                      <span
                        data-testid="stage1-analysis-status"
                        className={`px-2 py-0.5 rounded border text-[10.5px] font-semibold uppercase tracking-wide ${statusBadgeTone(effectiveOverallStatus)}`}
                      >
                        {effectiveOverallStatus}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-[#9BA4B0] tabular-nums">
                      <span className="inline-flex items-center gap-1.5">
                        <Code2 className="w-3.5 h-3.5 text-cyan-500" />
                        <strong className="text-zinc-900 dark:text-[#F4F6F8]">{files.length}</strong>{' '}
                        {files.length === 1 ? 'imported file' : 'imported files'}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <FolderTree className="w-3.5 h-3.5 text-amber-500" />
                        <strong className="text-zinc-900 dark:text-[#F4F6F8]">{folderCount}</strong>{' '}
                        {folderCount === 1 ? 'folder' : 'folders'}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-violet-400" />
                        <span>Languages:</span>
                        {languageSummary.slice(0, 4).map((l, idx) => (
                          <span key={l.language} className="font-mono-dev text-zinc-800 dark:text-[#D5DCE6]">
                            {l.language}
                            {idx < Math.min(3, languageSummary.length - 1) ? ',' : ''}
                          </span>
                        ))}
                        {languageSummary.length > 4 && (
                          <span className="text-zinc-400">+{languageSummary.length - 4}</span>
                        )}
                      </span>
                      {dependencyInfoSummary && (
                        <span
                          data-testid="stage1-dependency-info"
                          className="inline-flex items-center gap-1 text-[11px] font-mono-dev text-zinc-700 dark:text-[#C8D0DC]"
                        >
                          · {dependencyInfoSummary}
                        </span>
                      )}
                      {report?.executionMetadata && (
                        <span
                          data-testid="stage1-execution-source"
                          title={
                            report.executionMetadata.fallbackReason ||
                            `Engine: ${report.executionMetadata.executionSource}`
                          }
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${
                            report.executionMetadata.executionSource === 'n8n'
                              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : report.executionMetadata.executionSource === 'local-fallback'
                                ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                                : 'border-zinc-300/80 dark:border-[#2A313D] bg-zinc-100/80 dark:bg-[#171C25] text-zinc-600 dark:text-[#9BA4B0]'
                          }`}
                        >
                          {report.executionMetadata.executionSource === 'n8n'
                            ? 'n8n Workflow'
                            : report.executionMetadata.executionSource === 'local-fallback'
                              ? 'Local Fallback'
                              : 'PRISM Local'}
                        </span>
                      )}
                      {report?.languageReport && report.languageReport.skippedFiles.length > 0 && (
                        <span
                          title={report.languageReport.skippedFiles
                            .slice(0, 5)
                            .map((s) => `${s.path} (${s.reason})`)
                            .join('\n')}
                          className="text-[11px] text-amber-700 dark:text-amber-300"
                        >
                          · {report.languageReport.skippedFiles.length} skipped
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Status & Severity Counters */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {panelMode === 'expanded_initial' && remainingMs > 0 && (
                      <span
                        data-testid="stage1-countdown-label"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-[#242C3A] bg-zinc-50 dark:bg-[#121722] text-[11px] font-mono-dev text-zinc-600 dark:text-[#9BA4B0] tabular-nums"
                      >
                        <Clock className="w-3 h-3 text-cyan-500" />
                        <span>Workspace in {(remainingMs / 1000).toFixed(1)}s</span>
                      </span>
                    )}

                    {analyzing && onCancelAnalysis && (
                      <button
                        type="button"
                        onClick={onCancelAnalysis}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-medium text-rose-700 dark:text-rose-300 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Cancel Scan</span>
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="stage1-collapse-btn"
                      onClick={collapseManual}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#262E3D] bg-zinc-100 dark:bg-[#151B26] hover:bg-zinc-200 dark:hover:bg-[#1C2433] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>Collapse</span>
                    </button>
                  </div>
                </div>

                {/* Live Severity Summary Row */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {(
                    [
                      {
                        id: 'all' as const,
                        label: 'Total Findings',
                        count: liveFindingsList.total,
                        sub: verifiedFixedCount > 0 ? `${verifiedFixedCount} verified fixed` : `${completedAgentsCount}/4 agents ready`,
                        tone: 'border-cyan-500/25 bg-cyan-500/[0.06] text-cyan-700 dark:text-cyan-300',
                      },
                      {
                        id: 'critical' as const,
                        label: 'Critical',
                        count: liveFindingsList.critical,
                        sub: 'Immediate risk',
                        tone: 'border-rose-500/25 bg-rose-500/[0.07] text-rose-600 dark:text-rose-400',
                      },
                      {
                        id: 'high' as const,
                        label: 'High',
                        count: liveFindingsList.high,
                        sub: 'Priority fix',
                        tone: 'border-orange-500/25 bg-orange-500/[0.07] text-orange-600 dark:text-orange-400',
                      },
                      {
                        id: 'medium' as const,
                        label: 'Medium',
                        count: liveFindingsList.medium,
                        sub: 'Moderate risk',
                        tone: 'border-amber-500/25 bg-amber-500/[0.07] text-amber-700 dark:text-amber-300',
                      },
                      {
                        id: 'low' as const,
                        label: 'Low',
                        count: liveFindingsList.low,
                        sub: 'Hardening',
                        tone: 'border-blue-500/25 bg-blue-500/[0.07] text-blue-600 dark:text-blue-400',
                      },
                    ]
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectSeverityChip?.(item.id);
                        collapseManual();
                      }}
                      className={`rounded-xl border px-3 py-2 text-left transition-all cursor-pointer hover:brightness-110 ${item.tone}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wider opacity-85">
                          {item.label}
                        </span>
                        <span className="text-base font-semibold tabular-nums leading-none">
                          {item.count}
                        </span>
                      </div>
                      <p className="text-[10px] text-zinc-500 dark:text-[#8E98A8] mt-1 truncate">
                        {item.sub}
                      </p>
                    </button>
                  ))}
                </div>

                {/* Four AI Agent Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                  {agentCards.map((card) => {
                    const Icon = card.Icon;
                    const isRunning = card.status === 'Running';
                    const isSelected = selectedAgentId === card.id;

                    return (
                      <motion.button
                        key={card.id}
                        type="button"
                        data-testid={`agent-card-${card.id}`}
                        data-no-drag="true"
                        onClick={() => onSelectAgent(card.id)}
                        animate={
                          isRunning && !prefersReducedMotion
                            ? { y: [0, -1.5, 0] }
                            : { y: 0 }
                        }
                        transition={
                          isRunning && !prefersReducedMotion
                            ? { duration: 2.2, repeat: Infinity, ease: 'easeInOut' }
                            : undefined
                        }
                        className={`group relative overflow-hidden text-left rounded-xl border p-3.5 min-h-[126px] flex flex-col justify-between gap-2.5 transition-colors cursor-pointer bg-zinc-50/80 dark:bg-[#111622] ${
                          isSelected
                            ? 'border-cyan-500/60 ring-1 ring-inset ring-cyan-500/40'
                            : card.accentBorder
                        }`}
                      >
                        {/* Subtle top ambient accent when active */}
                        {isRunning && (
                          <div
                            className={`pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b ${card.accentGlow} opacity-80`}
                          />
                        )}

                        <div className="relative space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${card.accentIconBg}`}
                              >
                                {isRunning ? (
                                  <Loader2 className={`w-4 h-4 animate-spin ${card.accentText}`} />
                                ) : card.status === 'Completed' ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                                ) : card.status === 'Failed' ? (
                                  <AlertTriangle className="w-4 h-4 text-rose-500" />
                                ) : card.status === 'Cancelled' ? (
                                  <Ban className="w-4 h-4 text-amber-500" />
                                ) : (
                                  <Icon className={`w-4 h-4 ${card.accentText}`} />
                                )}
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                                  {card.name}
                                </p>
                                {card.subDetail && (
                                  <p className="text-[10px] text-zinc-500 dark:text-[#8E98A8] truncate capitalize">
                                    {card.subDetail}
                                  </p>
                                )}
                              </div>
                            </div>

                            <span
                              data-testid={`agent-status-${card.id}`}
                              className={`px-1.5 py-0.5 rounded border text-[9.5px] font-semibold uppercase tracking-wide shrink-0 ${statusBadgeTone(card.status)}`}
                            >
                              {card.status}
                            </span>
                          </div>

                          <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0] leading-relaxed line-clamp-2">
                            {card.description}
                          </p>
                        </div>

                        <div className="relative pt-2 border-t border-zinc-200/70 dark:border-[#1E2532] flex items-center justify-between gap-2 text-[11px] tabular-nums">
                          <span className="font-medium text-zinc-800 dark:text-[#E5E9F0]">
                            {card.id === 'coordinator'
                              ? `${card.findingsCount} consolidated`
                              : `${card.findingsCount} ${card.findingsCount === 1 ? 'finding' : 'findings'}`}
                            {card.filesInspectedCount > 0 && card.id !== 'coordinator'
                              ? ` · ${card.filesInspectedCount} files`
                              : ''}
                          </span>
                          <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-[#8E98A8] group-hover:text-cyan-500 transition-colors">
                            {typeof card.durationMs === 'number' && card.durationMs > 0 && (
                              <span>
                                {card.durationMs >= 1000
                                  ? `${(card.durationMs / 1000).toFixed(1)}s`
                                  : `${card.durationMs}ms`}
                              </span>
                            )}
                            <ChevronRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                          </span>
                        </div>
                      </motion.button>
                    );
                  })}
                </div>

                {/* Error or Partial Agent Failure Alert */}
                {(analysisError || failedAgentsList.length > 0) && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-200"
                  >
                    <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                    <span>
                      {analysisError ||
                        `${failedAgentsList.map((a) => a.name).join(', ')} reported execution errors. Partial findings remain inspectable below.`}
                    </span>
                  </div>
                )}

                {/* Genuine Analysis Event Timeline */}
                {((visualSession?.events && visualSession.events.length > 0) || report) && (
                  <div
                    data-testid="analysis-event-timeline"
                    className="rounded-xl border border-zinc-200/80 dark:border-[#1E2532] bg-zinc-50/70 dark:bg-[#0F141F] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-[#9BA4B0]">
                        Analysis Event Timeline
                      </span>
                      <span className="text-[10px] font-mono-dev text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                        {visualSession?.events?.length
                          ? `${visualSession.events.length} event${visualSession.events.length === 1 ? '' : 's'}`
                          : report
                            ? `${(report.durationMs / 1000).toFixed(2)}s elapsed`
                            : ''}
                      </span>
                    </div>
                    <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
                      {(visualSession?.events && visualSession.events.length > 0
                        ? [...visualSession.events].reverse()
                        : [
                            {
                              id: 'rep-complete',
                              timestamp: report?.analyzedAt || new Date().toISOString(),
                              label:
                                failedAgentsList.length > 0
                                  ? 'Analysis finished with partial agent errors'
                                  : 'Multi-agent analysis completed',
                              detail: report
                                ? `${report.filesScanned} files scanned · ${report.findings.length} consolidated findings`
                                : undefined,
                              tone: (failedAgentsList.length > 0 ? 'error' : 'completed') as
                                | 'error'
                                | 'completed',
                            },
                          ]
                      )
                        .slice(0, 8)
                        .map((ev) => (
                          <div
                            key={ev.id}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  ev.tone === 'completed'
                                    ? 'bg-emerald-500'
                                    : ev.tone === 'error'
                                      ? 'bg-rose-500'
                                      : ev.tone === 'cancelled'
                                        ? 'bg-amber-500'
                                        : ev.tone === 'running'
                                          ? 'bg-cyan-500 animate-pulse'
                                          : 'bg-zinc-400'
                                }`}
                              />
                              <span className="font-medium text-zinc-800 dark:text-[#E5E9F0] truncate">
                                {ev.label}
                              </span>
                              {ev.detail && (
                                <span className="text-zinc-500 dark:text-[#8E98A8] truncate">
                                  — {ev.detail}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] font-mono-dev text-zinc-400 dark:text-[#6B7688] tabular-nums shrink-0">
                              {new Date(ev.timestamp).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {/* Drag-up Handle Bar at Bottom of Drawer */}
                <div
                  data-drag-handle="true"
                  data-testid="stage1-drag-handle"
                  className="pt-1 flex items-center justify-center touch-none select-none cursor-grab active:cursor-grabbing"
                >
                  <button
                    type="button"
                    data-drag-handle="true"
                    onKeyDown={handleDragHandleKeyDown}
                    onClick={collapseManual}
                    className="inline-flex items-center gap-2 px-4 py-1 rounded-full border border-zinc-200/80 dark:border-[#242C3A] bg-zinc-100/90 dark:bg-[#131823] text-[10.5px] font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white transition-colors cursor-grab active:cursor-grabbing"
                  >
                    <GripHorizontal className="w-3.5 h-3.5 text-cyan-500" />
                    <span>Drag up or click to return to workspace</span>
                  </button>
                </div>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
