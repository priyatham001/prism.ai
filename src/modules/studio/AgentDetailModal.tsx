import React, { useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  GitMerge,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AgentCollaborationEvent,
  AgentExecutionSummary,
  AgentLifecycleState,
  CodeFinding,
  CodeReviewReport,
} from '../../types/contracts';
import {
  PRIMARY_AGENTS,
  formatLifecycleLabel,
  type PrimaryAgentId,
} from './AgentIntelligenceBoard';
import type { EndgameVisualSession } from './uploadMetadata';

interface AgentDetailModalProps {
  agentId: PrimaryAgentId | null;
  analyzing: boolean;
  report: CodeReviewReport | null;
  visualSession: EndgameVisualSession | null;
  onClose: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onSelectFinding: (finding: CodeFinding) => void;
}

const DEFAULT_TASK_BY_AGENT: Record<PrimaryAgentId, string> = {
  security:
    'Analyze authentication, authorization, input validation, injection sinks, secret exposure, and vulnerable dependencies.',
  performance:
    'Evaluate algorithmic complexity, loops, memory allocations, resource cleanup, repeated I/O, and query bottlenecks.',
  quality:
    'Inspect maintainability, readability, duplication, error handling, type safety, and language best practices.',
  coordinator:
    'Orchestrate project context routing, deduplicate overlapping results, reconcile conflicts, validate evidence, and produce the consolidated report.',
};

const DEFAULT_CATEGORIES_BY_AGENT: Record<PrimaryAgentId, string[]> = {
  security: ['Authentication & Access', 'Injection & XSS', 'Secrets & Config', 'Dependencies'],
  performance: ['Complexity & Loops', 'Database & Network I/O', 'Memory & Leaks'],
  quality: ['Maintainability', 'Error Handling', 'Type Safety', 'Structure'],
  coordinator: ['Context Routing', 'Deduplication', 'Evidence Validation', 'Cross-Agent Synthesis'],
};

export const AgentDetailModal: React.FC<AgentDetailModalProps> = ({
  agentId,
  analyzing,
  report,
  visualSession,
  onClose,
  onOpenFile,
  onSelectFinding,
}) => {
  useEffect(() => {
    if (!agentId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [agentId, onClose]);

  const details = useMemo(() => {
    if (!agentId) return null;
    const def = PRIMARY_AGENTS.find((a) => a.id === agentId)!;
    const liveDetail = visualSession?.agentDetails?.[agentId];
    const liveCompleted = visualSession?.completedAgents?.[agentId];
    const reportSummary: AgentExecutionSummary | undefined =
      agentId === 'coordinator'
        ? report?.coordinatorStatus
        : report?.agentStatuses?.find((st) => st.agent === agentId);

    const lifecycleState: AgentLifecycleState = analyzing
      ? liveDetail?.lifecycleState ||
        (liveCompleted
          ? liveCompleted.status === 'failed'
            ? 'failed'
            : 'completed'
          : visualSession?.activeAgents?.includes(agentId)
            ? 'analyzing'
            : 'idle')
      : reportSummary?.lifecycleState ||
        (reportSummary?.status === 'failed'
          ? 'failed'
          : reportSummary?.status === 'skipped'
            ? 'skipped'
            : reportSummary
              ? 'completed'
              : liveDetail?.lifecycleState || 'idle');

    const assignedTask =
      reportSummary?.assignedTask || liveDetail?.assignedTask || DEFAULT_TASK_BY_AGENT[agentId];

    const filesInspected =
      reportSummary?.filesInspected ||
      liveDetail?.filesInspected ||
      (agentId === 'coordinator'
        ? (report?.findings ? Array.from(new Set(report.findings.map((f) => f.filePath))) : [])
        : []);

    const analysisCategories =
      reportSummary?.analysisCategories ||
      liveDetail?.analysisCategories ||
      DEFAULT_CATEGORIES_BY_AGENT[agentId];

    const sourceFindings = report?.findings || visualSession?.liveFindings || [];
    const agentFindings =
      agentId === 'coordinator'
        ? sourceFindings
        : sourceFindings.filter((f) =>
            agentId === 'security'
              ? f.agent === 'security' || f.agent === 'dependencies'
              : f.agent === agentId,
          );

    const collaborations: AgentCollaborationEvent[] =
      agentId === 'coordinator'
        ? report?.collaborations ||
          reportSummary?.collaborations ||
          liveDetail?.collaborations ||
          []
        : reportSummary?.collaborations ||
          liveDetail?.collaborations ||
          (report?.collaborations || []).filter(
            (c) => c.fromAgent === agentId || c.toAgent === agentId,
          );

    const evidenceCount =
      reportSummary?.evidenceCount ??
      liveDetail?.evidenceCount ??
      agentFindings.filter((f) => Boolean(f.evidence || f.snippet)).length;

    const completionSummary =
      reportSummary?.completionSummary ||
      liveDetail?.completionSummary ||
      (agentId === 'coordinator' ? report?.coordinatorAssessment?.summary : undefined) ||
      reportSummary?.note ||
      (analyzing
        ? liveDetail?.message || `${def.title} is actively executing.`
        : `${def.title} recorded ${agentFindings.length} verified finding(s).`);

    const durationMs = reportSummary?.durationMs ?? liveDetail?.durationMs ?? liveCompleted?.durationMs;

    return {
      def,
      lifecycleState,
      assignedTask,
      filesInspected,
      analysisCategories,
      agentFindings,
      collaborations,
      evidenceCount,
      completionSummary,
      durationMs,
      error: reportSummary?.error || liveDetail?.error || liveCompleted?.error,
    };
  }, [agentId, analyzing, report, visualSession]);

  if (!agentId || !details) return null;

  const { def, lifecycleState } = details;
  const Icon = def.Icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-black/55 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-detail-title"
        data-testid={`agent-detail-modal-${agentId}`}
        className="w-full max-w-lg h-full bg-white dark:bg-[#0D1016] border-l border-zinc-200 dark:border-[#242A34] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/90 dark:bg-[#11151C] flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] flex items-center justify-center shrink-0">
              <Icon className={`w-4.5 h-4.5 ${def.accentText}`} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="agent-detail-title"
                  className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]"
                >
                  {def.title}
                </h2>
                <span className="px-2 py-0.5 rounded border border-zinc-200 dark:border-[#2A313D] bg-white dark:bg-[#161B24] text-[10.5px] font-medium text-zinc-700 dark:text-[#D5DCE6]">
                  {formatLifecycleLabel(lifecycleState)}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
                {def.subtitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close agent details"
            className="w-10 h-10 -mr-2 -mt-1 rounded-xl flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Assigned Task */}
          <div className="rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#11151C] p-3.5 space-y-1">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Assigned Task
            </p>
            <p className="text-xs text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
              {details.assignedTask}
            </p>
          </div>

          {/* Metrics Row */}
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#11151C] p-2.5">
              <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
                {agentId === 'coordinator' ? 'Retained' : 'Findings'}
              </p>
              <p className="text-base font-semibold text-zinc-950 dark:text-[#F4F6F8] tabular-nums mt-0.5">
                {details.agentFindings.length}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#11151C] p-2.5">
              <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">Evidence</p>
              <p className="text-base font-semibold text-zinc-950 dark:text-[#F4F6F8] tabular-nums mt-0.5">
                {details.evidenceCount}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#11151C] p-2.5">
              <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">Duration</p>
              <p className="text-base font-semibold text-zinc-950 dark:text-[#F4F6F8] tabular-nums mt-0.5">
                {typeof details.durationMs === 'number' && details.durationMs > 0
                  ? details.durationMs >= 1000
                    ? `${(details.durationMs / 1000).toFixed(2)}s`
                    : `${details.durationMs}ms`
                  : analyzing
                    ? 'Active'
                    : '—'}
              </p>
            </div>
          </div>

          {agentId === 'coordinator' && report && (
            <div
              data-testid="coordinator-consolidation-breakdown"
              className="rounded-xl border border-violet-500/25 bg-violet-500/[0.05] p-3.5 space-y-2"
            >
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-violet-700 dark:text-violet-300">
                Coordinator Consolidation Breakdown
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                <div className="rounded-lg border border-zinc-200/75 dark:border-[#242A34] bg-white/80 dark:bg-[#11151C] px-2.5 py-1.5">
                  <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px]">Duplicates Removed</span>
                  <strong className="text-zinc-950 dark:text-[#F4F6F8] tabular-nums">
                    {report.duplicatesRemoved ?? 0}
                  </strong>
                </div>
                <div className="rounded-lg border border-zinc-200/75 dark:border-[#242A34] bg-white/80 dark:bg-[#11151C] px-2.5 py-1.5">
                  <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px]">Dismissed Low-Signal</span>
                  <strong className="text-zinc-950 dark:text-[#F4F6F8] tabular-nums">
                    {report.dismissedFindingsCount ?? 0}
                  </strong>
                </div>
                <div className="rounded-lg border border-zinc-200/75 dark:border-[#242A34] bg-white/80 dark:bg-[#11151C] px-2.5 py-1.5">
                  <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px]">Root-Cause Groups</span>
                  <strong className="text-zinc-950 dark:text-[#F4F6F8] tabular-nums">
                    {report.rootCauseGroups?.length ?? 0}
                  </strong>
                </div>
                <div className="rounded-lg border border-zinc-200/75 dark:border-[#242A34] bg-white/80 dark:bg-[#11151C] px-2.5 py-1.5">
                  <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px]">Languages Scanned</span>
                  <strong className="text-zinc-950 dark:text-[#F4F6F8] tabular-nums">
                    {report.languageReport?.detectedLanguages.length ?? report.filesScanned}
                  </strong>
                </div>
                <div className="rounded-lg border border-zinc-200/75 dark:border-[#242A34] bg-white/80 dark:bg-[#11151C] px-2.5 py-1.5 col-span-2">
                  <span className="text-zinc-500 dark:text-[#8E98A8] block text-[10px]">Execution Engine</span>
                  <strong className="text-zinc-950 dark:text-[#F4F6F8]">
                    {report.executionMetadata?.executionSource === 'n8n'
                      ? 'n8n Multi-Agent Workflow'
                      : report.executionMetadata?.executionSource === 'local-fallback'
                        ? 'PRISM Local Pipeline (n8n fallback)'
                        : report.providerBadge || 'PRISM AI Pipeline'}
                  </strong>
                </div>
              </div>
              {report.executionMetadata?.fallbackReason && (
                <p className="text-[10.5px] text-amber-700 dark:text-amber-300">
                  Fallback Note: {report.executionMetadata.fallbackReason}
                </p>
              )}
            </div>
          )}

          {details.error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-rose-700 dark:text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{details.error}</span>
            </div>
          )}

          {/* Analysis Categories */}
          <div className="space-y-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Analysis Categories
            </p>
            <div className="flex flex-wrap gap-1.5">
              {details.analysisCategories.map((cat) => (
                <span
                  key={cat}
                  className="px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#141821] text-[11px] text-zinc-700 dark:text-[#D5DCE6]"
                >
                  {cat}
                </span>
              ))}
            </div>
          </div>

          {/* Files Inspected */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                Files Inspected
              </p>
              <span className="text-[11px] text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                {details.filesInspected.length}
              </span>
            </div>
            {details.filesInspected.length === 0 ? (
              <p className="text-[11.5px] text-zinc-500 dark:text-[#8E98A8]">
                {analyzing ? 'Collecting target file paths...' : 'No file targets recorded for this run.'}
              </p>
            ) : (
              <div className="max-h-40 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-[#202631] rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/50 dark:bg-[#11151C]">
                {details.filesInspected.map((filePath) => (
                  <button
                    key={filePath}
                    type="button"
                    onClick={() => {
                      onOpenFile(filePath);
                      onClose();
                    }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-left hover:bg-zinc-100 dark:hover:bg-[#181E29] cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                    <span className="font-mono-dev text-[11px] text-zinc-800 dark:text-[#E5E9F0] truncate">
                      {filePath}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Cross-Agent Collaborations */}
          {details.collaborations.length > 0 && (
            <div className="space-y-2">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                Cross-Agent Collaborations
              </p>
              <div className="space-y-2">
                {details.collaborations.map((col) => (
                  <div
                    key={col.id}
                    className="rounded-xl border border-indigo-500/25 bg-indigo-500/[0.05] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                      <span className="inline-flex items-center gap-1.5 capitalize">
                        <GitMerge className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {col.fromAgent} → {col.toAgent}
                        </span>
                      </span>
                      <span className="tabular-nums text-[10.5px] opacity-80">
                        {col.durationMs}ms
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-700 dark:text-[#D5DCE6] leading-relaxed">
                      {col.reason}
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
                      Outcome: {col.outcome}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Findings Discovered */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                {agentId === 'coordinator' ? 'Validated Findings' : 'Findings Discovered'}
              </p>
              <span className="text-[11px] text-zinc-500 dark:text-[#8E98A8] tabular-nums">
                {details.agentFindings.length}
              </span>
            </div>
            {details.agentFindings.length === 0 ? (
              <div className="rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/60 dark:bg-[#11151C] px-3.5 py-3 flex items-center gap-2 text-zinc-600 dark:text-[#9BA4B0]">
                {analyzing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500 shrink-0" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                )}
                <span>
                  {analyzing
                    ? 'Inspection still in progress...'
                    : 'No issues attributed to this agent.'}
                </span>
              </div>
            ) : (
              <div className="divide-y divide-zinc-200/75 dark:divide-[#202631] rounded-xl border border-zinc-200/80 dark:border-[#242A34] bg-white dark:bg-[#11151C] max-h-56 overflow-y-auto">
                {details.agentFindings.slice(0, 25).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      onSelectFinding(f);
                      onClose();
                    }}
                    className="w-full px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-[#171C26] cursor-pointer space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-zinc-900 dark:text-[#F4F6F8] truncate">
                        {f.title}
                      </span>
                      <span className="uppercase text-[10px] font-semibold text-zinc-500 dark:text-[#9BA4B0] shrink-0">
                        {f.severity}
                      </span>
                    </div>
                    <p className="font-mono-dev text-[10.5px] text-zinc-500 dark:text-[#8E98A8] truncate">
                      {f.filePath}:{f.startLine}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Completion Summary */}
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.05] p-3.5 space-y-1">
            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Completion Summary</span>
            </div>
            <p className="text-xs text-zinc-800 dark:text-[#E5E9F0] leading-relaxed">
              {details.completionSummary}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
