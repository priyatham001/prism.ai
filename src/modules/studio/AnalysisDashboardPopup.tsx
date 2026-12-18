import React, { useMemo } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Cpu,
  Gauge,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { CodeFindingAgent, CodeReviewReport } from '../../types/contracts';
import type { LiveAgentStreamState } from './ProjectUploadVisuals';

interface AnalysisDashboardPopupProps {
  open: boolean;
  minimized: boolean;
  analyzing: boolean;
  fileCount: number;
  sourceLabel: string;
  report: CodeReviewReport | null;
  analysisError: string | null;
  liveStream: LiveAgentStreamState | null;
  onMinimize: () => void;
  onReopen: () => void;
  onClose: () => void;
}

const AGENT_CARDS: Array<{
  id: 'security' | 'performance' | 'quality' | 'coordinator';
  title: string;
  subtitle: string;
  Icon: React.FC<{ className?: string }>;
  accent: string;
}> = [
  {
    id: 'security',
    title: 'Security Agent',
    subtitle: 'Secrets, taint flow, SQLi, XSS & TLS checks',
    Icon: ShieldCheck,
    accent: 'text-cyan-400 border-cyan-500/30 bg-cyan-500/10',
  },
  {
    id: 'performance',
    title: 'Performance Agent',
    subtitle: 'Complexity, loops, blocking I/O & async batching',
    Icon: Gauge,
    accent: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
  },
  {
    id: 'quality',
    title: 'Code Quality Agent',
    subtitle: 'AST hygiene, error handling, types & clones',
    Icon: Wrench,
    accent: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
  },
  {
    id: 'coordinator',
    title: 'Coordinator',
    subtitle: 'Cross-agent grounding, deduplication & scoring',
    Icon: Cpu,
    accent: 'text-sky-400 border-sky-500/30 bg-sky-500/10',
  },
];

export const AnalysisDashboardPopup: React.FC<AnalysisDashboardPopupProps> = ({
  open,
  minimized,
  analyzing,
  fileCount,
  sourceLabel,
  report,
  analysisError,
  liveStream,
  onMinimize,
  onReopen,
  onClose,
}) => {
  const countsByAgent = useMemo(() => {
    const out: Record<CodeFindingAgent, number> = {
      security: 0,
      performance: 0,
      quality: 0,
      dependencies: 0,
    };
    const list = report?.findings || liveStream?.liveFindings || [];
    for (const f of list) {
      if (f.agent in out) {
        out[f.agent] += 1;
      }
    }
    return out;
  }, [liveStream?.liveFindings, report?.findings]);

  const totalFindings = report
    ? report.findings.length
    : liveStream?.liveFindings?.length || 0;

  if (!open) return null;

  return (
    <>
      {/* Expandable Handle to reopen Analysis Dashboard anytime when minimized */}
      {minimized && (
        <div className="fixed top-[60px] left-1/2 -translate-x-1/2 z-40 pointer-events-auto">
          <button
            type="button"
            data-testid="analysis-popup-handle"
            onClick={onReopen}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-cyan-500/35 bg-white/95 dark:bg-[#101622]/95 text-xs font-medium text-zinc-900 dark:text-cyan-100 shadow-lg backdrop-blur-md hover:border-cyan-400/70 transition-all duration-200 cursor-pointer"
          >
            {analyzing ? (
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin" />
            ) : (
              <Activity className="w-3.5 h-3.5 text-emerald-500" />
            )}
            <span>
              {analyzing
                ? `Analysis running · ${totalFindings} finding(s)`
                : `Analysis Dashboard · ${totalFindings} finding(s)`}
            </span>
            <ChevronDown className="w-3.5 h-3.5 opacity-75" />
          </button>
        </div>
      )}

      {/* Full Analysis Popup with smooth slide-up hide transition after 4500ms */}
      <div
        data-testid="analysis-dashboard-popup"
        aria-hidden={minimized}
        className={`fixed top-16 left-1/2 -translate-x-1/2 z-40 w-[min(94vw,680px)] transition-all duration-300 ease-out motion-reduce:transition-none ${
          minimized
            ? '-translate-y-8 opacity-0 pointer-events-none scale-[0.98]'
            : 'translate-y-0 opacity-100 pointer-events-auto scale-100'
        }`}
      >
        <div className="rounded-2xl border border-zinc-200/90 dark:border-cyan-500/25 bg-white/95 dark:bg-[#0D131F]/95 backdrop-blur-xl shadow-2xl p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {analyzing ? (
                  <Loader2 className="w-4 h-4 text-cyan-500 animate-spin shrink-0" />
                ) : (
                  <Sparkles className="w-4 h-4 text-cyan-500 shrink-0" />
                )}
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                  Multi-Agent Analysis Dashboard
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide border ${
                    analysisError
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                      : analyzing
                        ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                        : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {analysisError ? 'Error' : analyzing ? 'Scanning Live' : 'Complete'}
                </span>
              </div>
              <p className="text-[11.5px] text-zinc-500 dark:text-[#9BA4B0] mt-0.5 truncate">
                {sourceLabel} · {fileCount} indexed files · {totalFindings} findings detected
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onMinimize}
                aria-label="Hide analysis popup"
                title="Hide to top handle (analysis continues)"
                className="p-1.5 rounded-lg text-zinc-500 dark:text-[#9BA4B0] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close analysis popup"
                className="p-1.5 rounded-lg text-zinc-500 dark:text-[#9BA4B0] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {AGENT_CARDS.map(({ id, title, subtitle, Icon, accent }) => {
              const reportStatus =
                id === 'coordinator'
                  ? report?.coordinatorStatus
                  : report?.agentStatuses?.find((s) => s.agent === id);
              const streamDone = liveStream?.completedAgents?.[id];
              const isRunning =
                analyzing &&
                !reportStatus &&
                !streamDone &&
                (liveStream?.activeAgents?.includes(id) || id !== 'coordinator');

              const statusLabel = analysisError && !reportStatus
                ? 'Halted'
                : reportStatus
                  ? reportStatus.status === 'completed'
                    ? `${reportStatus.findingsCount} finding(s) · ${reportStatus.durationMs}ms`
                    : reportStatus.status
                  : streamDone
                    ? `${streamDone.findingsCount ?? 0} finding(s)`
                    : isRunning
                      ? 'Analyzing...'
                      : 'Queued';

              return (
                <div
                  key={id}
                  data-agent-card={id}
                  className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/90 dark:bg-[#090D16] p-2.5 flex items-start gap-2.5"
                >
                  <div className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${accent}`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                        {title}
                      </span>
                      <span className="text-[10.5px] font-mono-dev text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                        {id !== 'coordinator'
                          ? `${countsByAgent[id] || 0}`
                          : `${totalFindings} total`}
                      </span>
                    </div>
                    <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8] truncate">
                      {subtitle}
                    </p>
                    <p className="text-[10.5px] font-medium text-cyan-700 dark:text-cyan-300 mt-0.5 truncate">
                      {statusLabel}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {analysisError && (
            <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
              {analysisError}
            </div>
          )}

          {liveStream && liveStream.liveFindings.length > 0 && (
            <div className="rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#090D16] px-3 py-1.5 text-[11px] text-zinc-600 dark:text-[#9BA4B0] flex items-center justify-between gap-2">
              <span className="truncate">
                Latest: <strong className="text-zinc-900 dark:text-white">{liveStream.liveFindings[0]?.title}</strong> ({liveStream.liveFindings[0]?.filePath}:{liveStream.liveFindings[0]?.startLine})
              </span>
              <span className="font-mono-dev shrink-0 tabular-nums">
                {totalFindings} detected
              </span>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
