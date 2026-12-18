import React, { useState } from 'react';
import {
  Activity,
  AlertCircle,
  BrainCircuit,
  CheckCircle2,
  ChevronRight,
  Code2,
  FileCode2,
  Gauge,
  Loader2,
  ShieldAlert,
  SkipForward,
  Sparkles,
  StopCircle,
  X,
} from 'lucide-react';
import type {
  AgentExecutionPhaseState,
  AgentExecutionRunSnapshot,
  AgentTaskDetails,
  ReviewNodeId,
} from '../../types/contracts';

interface AgentActivityPanelProps {
  snapshot: AgentExecutionRunSnapshot;
  onCancel?: () => void;
  cancelling?: boolean;
}

const NODE_ORDER: ReviewNodeId[] = ['security', 'performance', 'quality', 'coordinator'];

const NODE_VISUALS: Record<
  ReviewNodeId,
  {
    Icon: React.FC<{ className?: string }>;
    accentText: string;
    accentBorder: string;
    accentBg: string;
  }
> = {
  security: {
    Icon: ShieldAlert,
    accentText: 'text-rose-500',
    accentBorder: 'border-rose-500/30',
    accentBg: 'bg-rose-500/10',
  },
  performance: {
    Icon: Gauge,
    accentText: 'text-amber-500',
    accentBorder: 'border-amber-500/30',
    accentBg: 'bg-amber-500/10',
  },
  quality: {
    Icon: Code2,
    accentText: 'text-sky-500',
    accentBorder: 'border-sky-500/30',
    accentBg: 'bg-sky-500/10',
  },
  coordinator: {
    Icon: BrainCircuit,
    accentText: 'text-emerald-500',
    accentBorder: 'border-emerald-500/30',
    accentBg: 'bg-emerald-500/10',
  },
};

const STATE_META: Record<
  AgentExecutionPhaseState,
  { label: string; badgeClass: string; active: boolean }
> = {
  idle: {
    label: 'Idle',
    badgeClass: 'bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300',
    active: false,
  },
  initializing: {
    label: 'Initializing',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
    active: true,
  },
  analyzing: {
    label: 'Analyzing',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
    active: true,
  },
  investigating_context: {
    label: 'Investigating context',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    active: true,
  },
  validating_findings: {
    label: 'Validating findings',
    badgeClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
    active: true,
  },
  completed: {
    label: 'Completed',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    active: false,
  },
  failed: {
    label: 'Failed',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    active: false,
  },
  skipped: {
    label: 'Skipped',
    badgeClass: 'bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-500 dark:text-zinc-400',
    active: false,
  },
};

export const AgentActivityPanel: React.FC<AgentActivityPanelProps> = ({
  snapshot,
  onCancel,
  cancelling = false,
}) => {
  const [selectedAgent, setSelectedAgent] = useState<ReviewNodeId | null>(null);
  const selectedDetails: AgentTaskDetails | null = selectedAgent
    ? snapshot.agents[selectedAgent]
    : null;

  const isRunning = snapshot.status === 'running';
  const heading =
    snapshot.status === 'running'
      ? 'Your agents are working'
      : snapshot.status === 'completed'
        ? 'Agent analysis completed'
        : snapshot.status === 'cancelled'
          ? 'Agent analysis cancelled'
          : 'Agent analysis interrupted';

  return (
    <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {isRunning ? (
              <Loader2 className="w-4 h-4 text-sky-500 animate-spin shrink-0" />
            ) : snapshot.status === 'completed' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
            )}
            <h2 className="text-base font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              {heading}
            </h2>
          </div>
          <p className="text-xs text-zinc-600 dark:text-[#9BA4B0] max-w-2xl">
            PRISM AI is examining your code, understanding project dependencies, and validating potential issues.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {snapshot.contextSummary.detectedLanguages.length > 0 && (
            <span className="px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-[#1A1D23] text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
              {snapshot.contextSummary.detectedLanguages.slice(0, 3).join(' · ')}
            </span>
          )}
          {isRunning && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium hover:bg-rose-500/15 transition-colors cursor-pointer disabled:opacity-50"
            >
              <StopCircle className="w-3.5 h-3.5" />
              <span>{cancelling ? 'Cancelling...' : 'Cancel Analysis'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Four Agent Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {NODE_ORDER.map((nodeId) => {
          const agent = snapshot.agents[nodeId];
          const visual = NODE_VISUALS[nodeId];
          const stateMeta = STATE_META[agent.status];
          const Icon = visual.Icon;

          return (
            <button
              key={nodeId}
              type="button"
              onClick={() => setSelectedAgent(nodeId)}
              className={`group text-left rounded-xl border p-4 transition-all cursor-pointer ${
                stateMeta.active
                  ? `${visual.accentBorder} bg-zinc-50/90 dark:bg-[#161B22] shadow-sm`
                  : 'border-zinc-200/85 dark:border-[#272D36] bg-zinc-50/50 dark:bg-[#14181F] hover:border-zinc-300 dark:hover:border-zinc-600'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className={`w-9 h-9 rounded-xl ${visual.accentBg} flex items-center justify-center shrink-0`}>
                  <Icon className={`w-4.5 h-4.5 ${visual.accentText}`} />
                </div>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium ${stateMeta.badgeClass}`}
                >
                  {stateMeta.active && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                  {agent.status === 'completed' && <CheckCircle2 className="w-2.5 h-2.5" />}
                  {agent.status === 'skipped' && <SkipForward className="w-2.5 h-2.5" />}
                  <span>{stateMeta.label}</span>
                </span>
              </div>

              <div className="mt-3 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                    {agent.displayName}
                  </h3>
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
                </div>
                <p className="text-xs text-zinc-500 dark:text-[#9BA4B0]">
                  {agent.subtitle}
                </p>
              </div>

              <div className="mt-3 pt-2.5 border-t border-zinc-200/70 dark:border-[#272D36] flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <span>{agent.filesInspected.length} files</span>
                <span>{agent.findingsCount} findings</span>
                <span>{agent.durationMs > 0 ? `${agent.durationMs}ms` : stateMeta.active ? 'Live' : '—'}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Live Execution Feed */}
      {snapshot.events.length > 0 && (
        <div className="rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#0D1015] p-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-sky-500" />
              <span>Real-Time Agent Activity</span>
            </span>
            <span className="tabular-nums">
              {snapshot.contextSummary.selectedFiles} files · {snapshot.contextSummary.dependencyEdges} dependency edges
            </span>
          </div>
          <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
            {snapshot.events.slice(-6).reverse().map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-2 text-[11px] text-zinc-700 dark:text-zinc-300">
                <span className="truncate">{ev.message}</span>
                <span className="shrink-0 text-[10px] text-zinc-400 tabular-nums">
                  {new Date(ev.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Agent Details Modal */}
      {selectedDetails && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedDetails.displayName} Details`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-2xl max-h-[85dvh] flex flex-col rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#14181F] text-zinc-900 dark:text-zinc-100 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-[#272D36] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4 text-sky-500" />
                <div>
                  <h3 className="text-sm font-semibold">{selectedDetails.displayName}</h3>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{selectedDetails.subtitle}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${STATE_META[selectedDetails.status].badgeClass}`}>
                  {STATE_META[selectedDetails.status].label}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedAgent(null)}
                  aria-label="Close agent details"
                  className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div>
                <p className="font-semibold text-zinc-800 dark:text-zinc-200 mb-1">Assigned Task</p>
                <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">{selectedDetails.assignedTask}</p>
              </div>

              {selectedDetails.analysisCategories.length > 0 && (
                <div>
                  <p className="font-semibold text-zinc-800 dark:text-zinc-200 mb-1.5">Analysis Categories</p>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedDetails.analysisCategories.map((cat) => (
                      <span key={cat} className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-white/[0.06] text-zinc-700 dark:text-zinc-300 text-[11px]">
                        {cat}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="font-semibold text-zinc-800 dark:text-zinc-200 mb-1.5">
                  Files Inspected ({selectedDetails.filesInspected.length})
                </p>
                {selectedDetails.filesInspected.length === 0 ? (
                  <p className="text-zinc-500">No files assigned.</p>
                ) : (
                  <div className="max-h-32 overflow-y-auto rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1015] p-2.5 space-y-1">
                    {selectedDetails.filesInspected.map((f) => (
                      <div key={f} className="flex items-center gap-1.5 font-mono-dev text-[11px] text-zinc-700 dark:text-zinc-300">
                        <FileCode2 className="w-3 h-3 text-zinc-400 shrink-0" />
                        <span className="truncate">{f}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50 dark:bg-[#1A1D23] p-2.5">
                  <p className="text-[10.5px] text-zinc-500">Findings Discovered</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums">{selectedDetails.findingsCount}</p>
                </div>
                <div className="rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50 dark:bg-[#1A1D23] p-2.5">
                  <p className="text-[10.5px] text-zinc-500">Static / Deep</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums">
                    {selectedDetails.staticFindingsCount} / {selectedDetails.aiFindingsCount}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50 dark:bg-[#1A1D23] p-2.5">
                  <p className="text-[10.5px] text-zinc-500">Duration</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums">{selectedDetails.durationMs}ms</p>
                </div>
              </div>

              {selectedDetails.evidenceCollected.length > 0 && (
                <div>
                  <p className="font-semibold text-zinc-800 dark:text-zinc-200 mb-1.5">Evidence Collected</p>
                  <div className="space-y-1.5">
                    {selectedDetails.evidenceCollected.map((ev, i) => (
                      <div key={i} className="rounded-lg border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1015] px-3 py-2 font-mono-dev text-[11px] text-zinc-700 dark:text-zinc-300 break-all">
                        {ev}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedDetails.collaborationNotes && selectedDetails.collaborationNotes.length > 0 && (
                <div>
                  <p className="font-semibold text-zinc-800 dark:text-zinc-200 mb-1.5">Cross-Agent Collaboration</p>
                  <div className="space-y-1">
                    {selectedDetails.collaborationNotes.map((note, idx) => (
                      <p key={idx} className="rounded-lg bg-sky-500/10 border border-sky-500/20 px-3 py-2 text-sky-800 dark:text-sky-200">
                        {note}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="font-semibold text-zinc-800 dark:text-zinc-200 mb-1">Completion Summary</p>
                <p className="text-zinc-600 dark:text-zinc-300">
                  {selectedDetails.completionSummary || 'Execution in progress...'}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
