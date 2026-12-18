import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Code2,
  Cpu,
  Gauge,
  Loader2,
  Network,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  AgentExecutionSummary,
  AgentLifecycleState,
  CodeReviewReport,
  ReviewAgentRole,
} from '../../types/contracts';
import type { EndgameVisualSession } from './uploadMetadata';

export type PrimaryAgentId = ReviewAgentRole | 'coordinator';

interface AgentCardDefinition {
  id: PrimaryAgentId;
  title: string;
  subtitle: string;
  accentText: string;
  accentDot: string;
  Icon: React.FC<{ className?: string }>;
}

export const PRIMARY_AGENTS: AgentCardDefinition[] = [
  {
    id: 'security',
    title: 'Security Agent',
    subtitle: 'Investigating security risks',
    accentText: 'text-rose-600 dark:text-rose-400',
    accentDot: 'bg-rose-500',
    Icon: ShieldAlert,
  },
  {
    id: 'performance',
    title: 'Performance Agent',
    subtitle: 'Analyzing performance',
    accentText: 'text-sky-600 dark:text-sky-400',
    accentDot: 'bg-sky-500',
    Icon: Gauge,
  },
  {
    id: 'quality',
    title: 'Code Quality Agent',
    subtitle: 'Reviewing code structure',
    accentText: 'text-emerald-600 dark:text-emerald-400',
    accentDot: 'bg-emerald-500',
    Icon: Code2,
  },
  {
    id: 'coordinator',
    title: 'Coordinator',
    subtitle: 'Coordinating intelligence',
    accentText: 'text-indigo-600 dark:text-indigo-400',
    accentDot: 'bg-indigo-500',
    Icon: Network,
  },
];

export function formatLifecycleLabel(state: AgentLifecycleState): string {
  switch (state) {
    case 'initializing':
      return 'Initializing';
    case 'analyzing':
      return 'Analyzing';
    case 'investigating_context':
      return 'Investigating Context';
    case 'validating_findings':
      return 'Validating Findings';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Idle';
  }
}

function lifecycleBadgeTone(state: AgentLifecycleState): string {
  switch (state) {
    case 'completed':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'failed':
      return 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300';
    case 'skipped':
      return 'border-zinc-300 dark:border-[#2E3540] bg-zinc-100 dark:bg-[#1A1F27] text-zinc-600 dark:text-[#9BA4B0]';
    case 'initializing':
    case 'analyzing':
    case 'investigating_context':
    case 'validating_findings':
      return 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300';
    default:
      return 'border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#141821] text-zinc-600 dark:text-[#9BA4B0]';
  }
}

function isRunningLifecycle(state: AgentLifecycleState): boolean {
  return (
    state === 'initializing' ||
    state === 'analyzing' ||
    state === 'investigating_context' ||
    state === 'validating_findings'
  );
}

interface AgentIntelligenceBoardProps {
  analyzing: boolean;
  report: CodeReviewReport | null;
  visualSession: EndgameVisualSession | null;
  analysisError: string | null;
  selectedAgentId: PrimaryAgentId | null;
  onSelectAgent: (agentId: PrimaryAgentId) => void;
  onCancelAnalysis?: () => void;
}

export const AgentIntelligenceBoard: React.FC<AgentIntelligenceBoardProps> = ({
  analyzing,
  report,
  visualSession,
  analysisError,
  selectedAgentId,
  onSelectAgent,
  onCancelAnalysis,
}) => {
  const [collapsed, setCollapsed] = useState(false);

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

  const contextSummary = visualSession?.contextSummary || report?.contextSummary;

  const cards = useMemo(() => {
    return PRIMARY_AGENTS.map((def) => {
      const liveDetail = visualSession?.agentDetails?.[def.id];
      const liveCompleted = visualSession?.completedAgents?.[def.id];
      const liveActive = visualSession?.activeAgents?.includes(def.id);
      const reportSummary = summaryMap.get(def.id);

      let lifecycleState: AgentLifecycleState = 'idle';
      if (analyzing) {
        if (liveDetail?.lifecycleState) {
          lifecycleState = liveDetail.lifecycleState;
        } else if (liveCompleted) {
          lifecycleState = liveCompleted.status === 'failed' ? 'failed' : 'completed';
        } else if (liveActive) {
          lifecycleState = 'analyzing';
        } else if (visualSession?.stagePhase === 'analyzing') {
          lifecycleState = 'initializing';
        }
      } else if (reportSummary) {
        if (reportSummary.lifecycleState) {
          lifecycleState = reportSummary.lifecycleState;
        } else if (reportSummary.status === 'failed') {
          lifecycleState = 'failed';
        } else if (reportSummary.status === 'skipped') {
          lifecycleState = 'skipped';
        } else {
          lifecycleState = 'completed';
        }
      } else if (liveDetail?.lifecycleState) {
        lifecycleState = liveDetail.lifecycleState;
      } else if (analysisError) {
        lifecycleState = 'failed';
      }

      const liveAgentFindingsCount = (visualSession?.liveFindings || []).filter((f) => {
        if (def.id === 'coordinator') return false;
        if (def.id === 'security') return f.agent === 'security' || f.agent === 'dependencies';
        return f.agent === def.id;
      }).length;

      const reportFindingsCount =
        def.id === 'coordinator'
          ? report?.findings.length ?? 0
          : def.id === 'security'
            ? (report?.byAgent.security || 0) + (report?.byAgent.dependencies || 0)
            : report?.byAgent[def.id] || 0;

      const findingsCount = analyzing
        ? liveCompleted?.findingsCount ?? liveDetail?.findingsCount ?? liveAgentFindingsCount
        : report
          ? reportFindingsCount
          : liveDetail?.findingsCount ?? 0;

      const filesInspectedCount = analyzing
        ? liveDetail?.filesInspected?.length ?? 0
        : reportSummary?.filesInspected?.length ?? liveDetail?.filesInspected?.length ?? 0;

      const durationMs = analyzing
        ? liveDetail?.durationMs ?? liveCompleted?.durationMs
        : reportSummary?.durationMs ?? liveDetail?.durationMs;

      const collaborationsCount = analyzing
        ? liveDetail?.collaborations?.length ?? 0
        : def.id === 'coordinator'
          ? report?.collaborations?.length ?? reportSummary?.collaborations?.length ?? 0
          : reportSummary?.collaborations?.length ?? liveDetail?.collaborations?.length ?? 0;

      const liveMessage = analyzing
        ? liveDetail?.message || def.subtitle
        : reportSummary?.completionSummary || liveDetail?.completionSummary || def.subtitle;

      return {
        ...def,
        lifecycleState,
        findingsCount,
        filesInspectedCount,
        durationMs,
        collaborationsCount,
        liveMessage,
      };
    });
  }, [analysisError, analyzing, report, summaryMap, visualSession]);

  if (!analyzing && !report && !visualSession && !analysisError) {
    return null;
  }

  const showExpanded = analyzing || !collapsed;

  return (
    <section
      data-testid="agent-intelligence-board"
      aria-label="PRISM Intelligent Agents"
      className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#0D1118] shrink-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <div
            className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
              analyzing
                ? 'border-sky-500/35 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                : analysisError && !report
                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                  : 'border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#141922] text-indigo-600 dark:text-indigo-300'
            }`}
          >
            {analyzing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Cpu className="w-3.5 h-3.5" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-zinc-950 dark:text-[#F4F6F8] leading-snug">
              {analyzing ? 'Your agents are working' : 'PRISM Agent Intelligence'}
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] truncate">
              {analyzing
                ? 'PRISM AI is examining your code, understanding project dependencies, and validating potential issues.'
                : contextSummary
                  ? `${report?.filesScanned ?? visualSession?.files.length ?? 0} files analyzed · ${contextSummary.dependencyEdgesCount} dependency links · ${contextSummary.symbolsIndexedCount} symbols indexed`
                  : 'Click any agent below to inspect analyzed files, categories, collaborations, and evidence.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {analyzing && onCancelAnalysis && (
            <button
              type="button"
              onClick={onCancelAnalysis}
              data-testid="cancel-agent-analysis-btn"
              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] font-medium text-rose-700 dark:text-rose-300 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          )}
          {!analyzing && (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              aria-expanded={showExpanded}
              className="inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#141821] hover:bg-zinc-100 dark:hover:bg-[#1A202B] text-[11px] font-medium text-zinc-700 dark:text-[#D5DCE6] cursor-pointer"
            >
              <span>{showExpanded ? 'Hide Agents' : 'Show Agents'}</span>
              {showExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {showExpanded && (
        <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
          {cards.map((card) => {
            const Icon = card.Icon;
            const running = isRunningLifecycle(card.lifecycleState);
            const selected = selectedAgentId === card.id;

            return (
              <button
                key={card.id}
                type="button"
                data-testid={`agent-card-${card.id}`}
                onClick={() => onSelectAgent(card.id)}
                className={`group text-left rounded-xl border p-2.5 min-h-[82px] flex flex-col justify-between gap-2 transition-colors cursor-pointer ${
                  selected
                    ? 'border-indigo-500/60 bg-indigo-500/[0.06] dark:bg-indigo-500/[0.10]'
                    : 'border-zinc-200/85 dark:border-[#242A34] bg-zinc-50/75 dark:bg-[#11151C] hover:border-zinc-300 dark:hover:border-[#323B49] hover:bg-white dark:hover:bg-[#151A23]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-7 h-7 rounded-lg border border-zinc-200/80 dark:border-[#272D36] bg-white dark:bg-[#171B22] flex items-center justify-center shrink-0">
                      {running ? (
                        <Loader2 className={`w-3.5 h-3.5 animate-spin ${card.accentText}`} />
                      ) : card.lifecycleState === 'failed' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
                      ) : card.lifecycleState === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      ) : card.lifecycleState === 'skipped' ? (
                        <Circle className="w-3.5 h-3.5 text-zinc-400" />
                      ) : (
                        <Icon className={`w-3.5 h-3.5 ${card.accentText}`} />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                        {card.title}
                      </p>
                      <p className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0] truncate">
                        {card.subtitle}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9.5px] font-medium shrink-0 ${lifecycleBadgeTone(card.lifecycleState)}`}
                  >
                    {formatLifecycleLabel(card.lifecycleState)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-600 dark:text-[#9BA4B0] tabular-nums">
                  <span className="truncate">
                    {card.id === 'coordinator'
                      ? `${card.findingsCount} consolidated${card.collaborationsCount > 0 ? ` · ${card.collaborationsCount} cross-check` : ''}`
                      : `${card.findingsCount} ${card.findingsCount === 1 ? 'finding' : 'findings'}${card.filesInspectedCount > 0 ? ` · ${card.filesInspectedCount} files` : ''}`}
                    {typeof card.durationMs === 'number' && card.durationMs > 0
                      ? ` · ${card.durationMs >= 1000 ? `${(card.durationMs / 1000).toFixed(1)}s` : `${card.durationMs}ms`}`
                      : ''}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 shrink-0 transition-transform group-hover:translate-x-0.5" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
