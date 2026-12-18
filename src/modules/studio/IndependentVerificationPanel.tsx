import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Lock, ShieldAlert, X } from 'lucide-react';
import type { IndependentVerificationReportUi } from '../../types/contracts';
import type { BatchRepairSummaryCounts } from './repairUtils';

interface IndependentVerificationPanelProps {
  report: IndependentVerificationReportUi;
  repairCounts?: BatchRepairSummaryCounts | null;
  onDismiss?: () => void;
}

const VERDICT_META: Record<
  IndependentVerificationReportUi['overallVerdict'],
  { label: string; badgeClass: string; borderClass: string }
> = {
  verified: {
    label: 'VERIFIED',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
    borderClass: 'border-emerald-500/35 bg-emerald-500/[0.04]',
  },
  partially_verified: {
    label: 'PARTIALLY VERIFIED',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
    borderClass: 'border-amber-500/35 bg-amber-500/[0.04]',
  },
  inconclusive: {
    label: 'INCONCLUSIVE',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
    borderClass: 'border-amber-500/35 bg-amber-500/[0.04]',
  },
  failed: {
    label: 'FAILED',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
    borderClass: 'border-rose-500/35 bg-rose-500/[0.04]',
  },
  blocked: {
    label: 'BLOCKED',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
    borderClass: 'border-rose-500/35 bg-rose-500/[0.04]',
  },
};

export function IndependentVerificationPanel({
  report,
  repairCounts = null,
  onDismiss,
}: IndependentVerificationPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const meta = VERDICT_META[report.overallVerdict] || VERDICT_META.inconclusive;
  const syntaxPassed = report.syntaxResults.filter((s) => s.valid).length;
  const syntaxTotal = report.syntaxResults.length;
  const unexpectedCount =
    report.snapshotComparison.unexpectedModifiedFiles.length +
    report.snapshotComparison.unexpectedAddedFiles.length +
    report.snapshotComparison.unexpectedDeletedFiles.length;
  const partialCount = report.repairVerifications.reduce(
    (sum, r) =>
      sum + r.findingComparisons.filter((c) => c.resolution === 'partially_resolved').length,
    0,
  );

  return (
    <div
      className={`mt-2 rounded-xl border px-3 py-2 text-xs transition-colors ${meta.borderClass}`}
      role="region"
      aria-label="Independent Verification Report"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-[#F4F6F8] cursor-pointer"
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
            )}
            {report.overallVerdict === 'verified' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <span>Phase 8 Independent Verification</span>
          </button>

          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-semibold tracking-wide ${meta.badgeClass}`}
          >
            {meta.label}
          </span>

          <span className="inline-flex items-center gap-1 text-[10.5px] text-zinc-600 dark:text-[#9BA4B0]">
            <Lock className="w-3 h-3 shrink-0" />
            <span>
              {report.readOnlyVerified ? 'Read-Only Verified' : 'Integrity Warning'} · Deterministic (no external LLM)
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
          {repairCounts && (
            <span>
              Batch:{' '}
              <strong className="text-zinc-900 dark:text-[#F4F6F8]">
                {repairCounts.planned} Planned · {repairCounts.approved} Approved · {repairCounts.applied} Applied
              </strong>
              {repairCounts.rejected > 0 ? ` · ${repairCounts.rejected} Rejected` : ''}
              {repairCounts.conflicts > 0 ? ` · ${repairCounts.conflicts} Conflict` : ''}
              {repairCounts.failed > 0 ? ` · ${repairCounts.failed} Failed` : ''}
            </span>
          )}
          <span>
            Verified: <strong className="text-zinc-900 dark:text-[#F4F6F8]">{report.verifiedRepairs}/{report.totalRepairsExamined}</strong>
          </span>
          <span>
            Resolved: <strong className="text-zinc-900 dark:text-[#F4F6F8]">{report.findingsResolved}</strong> · Remaining:{' '}
            <strong className="text-zinc-900 dark:text-[#F4F6F8]">{report.findingsRemaining}</strong>
            {partialCount > 0 ? ` · Partial: ${partialCount}` : ''}
          </span>
          <span>
            Regressions:{' '}
            <strong
              className={
                report.regressionsDetected > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-zinc-900 dark:text-[#F4F6F8]'
              }
            >
              {report.regressionsDetected}
            </strong>
          </span>
          <span>
            Syntax: <strong className="text-zinc-900 dark:text-[#F4F6F8]">{syntaxPassed}/{syntaxTotal}</strong>
          </span>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss verification report"
              className="p-0.5 rounded hover:bg-zinc-200/70 dark:hover:bg-[#1C222C] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-2.5 pt-2.5 border-t border-zinc-200/70 dark:border-[#242A34] space-y-2 text-[11px]">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <div className="rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white/70 dark:bg-[#11151C] px-2.5 py-1.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">Patch Integrity</p>
              <p className="font-medium text-zinc-900 dark:text-[#F4F6F8] mt-0.5">
                {report.patchIntegrity.passed ? 'Passed' : `${report.patchIntegrity.issues.length} Issue(s)`} · Owner:{' '}
                {report.patchIntegrity.ownershipValid ? 'Valid' : 'Blocked'}
              </p>
            </div>
            <div className="rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white/70 dark:bg-[#11151C] px-2.5 py-1.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">Workspace Diff</p>
              <p className="font-medium text-zinc-900 dark:text-[#F4F6F8] mt-0.5">
                {report.snapshotComparison.modifiedFiles.length} modified · {unexpectedCount} unexpected
              </p>
            </div>
            <div className="rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white/70 dark:bg-[#11151C] px-2.5 py-1.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">Syntax & Tests</p>
              <p className="font-medium text-zinc-900 dark:text-[#F4F6F8] mt-0.5 truncate" title={report.testResults.summary}>
                {syntaxPassed}/{syntaxTotal} valid · {report.testResults.summary}
              </p>
            </div>
            <div className="rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-white/70 dark:bg-[#11151C] px-2.5 py-1.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">Zero-Trust Policy</p>
              <p className="font-medium text-zinc-900 dark:text-[#F4F6F8] mt-0.5">
                Phase 7 flags untrusted · {report.durationMs}ms
              </p>
            </div>
          </div>

          {report.repairVerifications.length > 0 && (
            <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
              {report.repairVerifications.map((item) => {
                const itemMeta = VERDICT_META[item.verdict] || VERDICT_META.inconclusive;
                return (
                  <div
                    key={item.repairId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200/70 dark:border-[#242A34] bg-white/60 dark:bg-[#11151C]/70 px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-mono text-[10.5px] font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                        {item.filePath}
                      </span>{' '}
                      <span className="text-zinc-500 dark:text-[#8E98A8]">({item.repairStrategyId})</span>
                      <p className="text-zinc-600 dark:text-[#9BA4B0] truncate">{item.explanation}</p>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${itemMeta.badgeClass}`}
                    >
                      {itemMeta.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {report.limitations.length > 0 && (
            <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
              Scope & Limitations: {report.limitations.join(' ')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
