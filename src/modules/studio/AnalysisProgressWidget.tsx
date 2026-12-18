import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import type { AgentLifecycleState, CodeFindingAgent, CodeReviewReport } from '../../types/contracts';
import type { UploadProgressState } from './ImportModals';
import type { EndgameVisualSession } from './uploadMetadata';
import { formatLifecycleLabel } from './AgentIntelligenceBoard';

interface AnalysisProgressWidgetProps {
  visualSession: EndgameVisualSession | null;
  uploadProgress: UploadProgressState | null;
  analyzing: boolean;
  demoLoading?: boolean;
  analysisError: string | null;
  report: CodeReviewReport | null;
  fileCount: number;
  sourceLabel: string;
  onCancel: () => void;
  onDismiss: () => void;
}

const AGENT_ROWS: Array<{
  id: 'security' | 'performance' | 'quality' | 'coordinator';
  label: string;
  accentClass: string;
}> = [
  { id: 'security', label: 'Security Agent', accentClass: 'text-rose-500' },
  { id: 'performance', label: 'Performance Agent', accentClass: 'text-sky-500' },
  { id: 'quality', label: 'Code Quality Agent', accentClass: 'text-emerald-500' },
  { id: 'coordinator', label: 'Coordinator', accentClass: 'text-indigo-500' },
];

export const AnalysisProgressWidget: React.FC<AnalysisProgressWidgetProps> = ({
  visualSession,
  uploadProgress,
  analyzing,
  demoLoading = false,
  analysisError,
  report,
  fileCount,
  sourceLabel,
  onCancel,
  onDismiss,
}) => {
  const [minimized, setMinimized] = useState(false);
  const [dismissedOpId, setDismissedOpId] = useState<string | null>(null);

  const currentOpId = visualSession?.operationId || (analyzing ? 'active-scan' : null);

  // Automatically un-dismiss when a brand-new operation starts
  useEffect(() => {
    if (visualSession?.operationId && visualSession.operationId !== dismissedOpId) {
      setMinimized(false);
    }
  }, [visualSession?.operationId, dismissedOpId]);

  // Auto-collapse smoothly 4.5s after completion when no errors occurred
  useEffect(() => {
    if (visualSession?.stagePhase !== 'completed' || analyzing || uploadProgress?.active) {
      return;
    }
    const t = window.setTimeout(() => {
      onDismiss();
    }, 4500);
    return () => window.clearTimeout(t);
  }, [visualSession?.stagePhase, analyzing, uploadProgress?.active, onDismiss]);

  const isUploading = Boolean(uploadProgress?.active);
  const isRunning = isUploading || analyzing || demoLoading;
  const hasVisibleSession = Boolean(
    visualSession?.active || isRunning || (analysisError && visualSession),
  );

  if (!hasVisibleSession) return null;
  if (currentOpId && dismissedOpId === currentOpId && !isRunning) return null;

  const phase = analysisError
    ? 'error'
    : visualSession?.stagePhase ||
      (isUploading ? 'preparing' : analyzing ? 'analyzing' : report ? 'completed' : 'idle');

  const isFailed = phase === 'error' || Boolean(analysisError);
  const isCompleted = phase === 'completed' && !isRunning && !isFailed;

  const activeAgents = visualSession?.activeAgents || [];
  const completedAgents = visualSession?.completedAgents || {};
  const liveCount =
    isCompleted && report
      ? report.findings.length
      : visualSession?.liveFindings.length || 0;

  const doneAgentCount = AGENT_ROWS.filter((a) => Boolean(completedAgents[a.id])).length;

  const title = isFailed
    ? 'Analysis stopped'
    : isCompleted
      ? 'Review complete'
      : isUploading
        ? uploadProgress?.label || 'Preparing files...'
        : demoLoading
          ? 'Loading demo project...'
          : 'Analyzing workspace...';

  const subtitle = isFailed
    ? analysisError || visualSession?.errorMessage || 'Unable to complete analysis.'
    : isCompleted
      ? `${liveCount} finding${liveCount === 1 ? '' : 's'} across ${fileCount} file${fileCount === 1 ? '' : 's'}`
      : isUploading && uploadProgress && uploadProgress.total > 0
        ? `${uploadProgress.processed} of ${uploadProgress.total} files (${uploadProgress.percent}%)`
        : `${fileCount} file${fileCount === 1 ? '' : 's'} · ${doneAgentCount}/${AGENT_ROWS.length} stages${liveCount > 0 ? ` · ${liveCount} found` : ''}`;

  const handleClose = () => {
    if (isRunning) {
      onCancel();
      return;
    }
    if (currentOpId) {
      setDismissedOpId(currentOpId);
    }
    onDismiss();
  };

  return (
    <div
      data-testid="analysis-progress-widget"
      className="pointer-events-none fixed bottom-[72px] right-4 lg:bottom-5 lg:right-20 z-40 max-w-[calc(100vw-2rem)]"
    >
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-auto w-80 sm:w-[340px] rounded-xl border shadow-2xl backdrop-blur-md transition-all ${
          isFailed
            ? 'border-rose-500/35 bg-white/95 dark:bg-[#11151C]/95'
            : isCompleted
              ? 'border-emerald-500/35 bg-white/95 dark:bg-[#11151C]/95'
              : 'border-sky-500/30 bg-white/95 dark:bg-[#11151C]/95'
        }`}
      >
        {/* Header Bar */}
        <div className="px-3 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isFailed ? (
              <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
            ) : isCompleted ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : (
              <Loader2 className="w-4 h-4 text-sky-500 animate-spin shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                {title}
              </p>
              <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8] truncate">
                {subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setMinimized((m) => !m)}
              aria-label={minimized ? 'Expand progress details' : 'Minimize progress panel'}
              title={minimized ? 'Expand' : 'Minimize'}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              {minimized ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label={isRunning ? 'Cancel active scan' : 'Dismiss status'}
              title={isRunning ? 'Cancel scan' : 'Dismiss'}
              className="p-1 rounded-md text-zinc-400 hover:text-rose-500 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Real Progress Bar during Upload */}
        {!minimized && isUploading && uploadProgress && uploadProgress.total > 0 && (
          <div className="px-3 pb-2">
            <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-[#1E242E] overflow-hidden">
              <div
                className="h-full rounded-full bg-sky-500 transition-all duration-200"
                style={{ width: `${Math.min(100, Math.max(4, uploadProgress.percent))}%` }}
              />
            </div>
          </div>
        )}

        {/* Expanded Agent Telemetry & Actions */}
        {!minimized && (
          <div className="px-3 pb-2.5 pt-1 border-t border-zinc-200/75 dark:border-[#242A34] space-y-2 text-[11px]">
            <div className="flex items-center justify-between text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
              <span className="inline-flex items-center gap-1 truncate max-w-[200px]">
                <Sparkles className="w-3 h-3 text-sky-500 shrink-0" />
                <span className="truncate font-medium text-zinc-700 dark:text-[#C8D0DC]">
                  {visualSession?.objectTitle || sourceLabel || 'Workspace'}
                </span>
              </span>
              {liveCount > 0 && (
                <span className="font-mono-dev text-zinc-700 dark:text-[#E5E9F0] tabular-nums shrink-0">
                  {liveCount} issue{liveCount === 1 ? '' : 's'}
                </span>
              )}
            </div>

            <ul className="space-y-1">
              {AGENT_ROWS.map((agent) => {
                const done = completedAgents[agent.id];
                const detail = visualSession?.agentDetails?.[agent.id];
                const active = activeAgents.includes(agent.id);
                const lifecycle: AgentLifecycleState = detail?.lifecycleState
                  ? detail.lifecycleState
                  : done
                    ? done.status === 'failed'
                      ? 'failed'
                      : 'completed'
                    : active
                      ? 'analyzing'
                      : isCompleted
                        ? 'completed'
                        : 'idle';

                const isDoneState =
                  lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'skipped';
                const isRunningState =
                  lifecycle === 'initializing' ||
                  lifecycle === 'analyzing' ||
                  lifecycle === 'investigating_context' ||
                  lifecycle === 'validating_findings';

                const statusLabel =
                  lifecycle === 'completed' &&
                  typeof (done?.findingsCount ?? detail?.findingsCount) === 'number' &&
                  (done?.findingsCount ?? detail?.findingsCount ?? 0) > 0
                    ? `${done?.findingsCount ?? detail?.findingsCount} found`
                    : lifecycle === 'idle'
                      ? 'Idle'
                      : formatLifecycleLabel(lifecycle);

                return (
                  <li
                    key={agent.id}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="inline-flex items-center gap-1.5 text-zinc-700 dark:text-[#D5DCE6]">
                      {isDoneState ? (
                        lifecycle === 'failed' ? (
                          <AlertTriangle className="w-3 h-3 text-rose-500 shrink-0" />
                        ) : lifecycle === 'skipped' ? (
                          <Circle className="w-3 h-3 text-zinc-400 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                        )
                      ) : isRunningState ? (
                        <Loader2 className={`w-3 h-3 animate-spin shrink-0 ${agent.accentClass}`} />
                      ) : (
                        <Circle className="w-3 h-3 text-zinc-300 dark:text-zinc-700 shrink-0" />
                      )}
                      <span>{agent.label}</span>
                    </span>
                    <span
                      className={`text-[10px] font-mono-dev ${
                        lifecycle === 'failed'
                          ? 'text-rose-500'
                          : lifecycle === 'completed'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isRunningState
                              ? 'text-sky-600 dark:text-sky-400'
                              : 'text-zinc-400 dark:text-zinc-600'
                      }`}
                    >
                      {statusLabel}
                    </span>
                  </li>
                );
              })}
            </ul>

            {isRunning && (
              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] text-[10.5px] font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-zinc-100 dark:hover:bg-white/[0.04] cursor-pointer"
                >
                  Cancel analysis
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
