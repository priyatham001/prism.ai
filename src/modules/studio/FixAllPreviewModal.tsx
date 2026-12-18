import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CodeFinding,
  CodeFixItemState,
  CodeFixSuggestion,
  CodeProjectFile,
  RepairBatchProgress,
} from '../../types/contracts';
import { LineDiffViewer } from './codeSyntax';
import {
  classifyFindingForRepair,
  detectPatchConflicts,
  formatRepairOutcomeLabel,
  validatePatchBeforeApply,
} from './repairUtils';

interface FixAllPreviewModalProps {
  open: boolean;
  files: CodeProjectFile[];
  dirtyPaths: string[];
  findings: CodeFinding[];
  fixLedger: Record<string, CodeFixItemState>;
  batchProgress: RepairBatchProgress | null;
  onClose: () => void;
  onApplyApprovedFixes: (approvedFixes: CodeFixSuggestion[]) => Promise<void> | void;
  onToggleApprove?: (findingId: string, approved: boolean) => void;
}

export const FixAllPreviewModal: React.FC<FixAllPreviewModalProps> = ({
  open,
  files,
  dirtyPaths,
  findings,
  fixLedger,
  batchProgress,
  onClose,
  onApplyApprovedFixes,
  onToggleApprove,
}) => {
  const [selectedMap, setSelectedMap] = useState<Record<string, boolean>>({});
  const [expandAllDiffs, setExpandAllDiffs] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const readyItems = useMemo(() => {
    const out: Array<{ finding: CodeFinding; fix: CodeFixSuggestion; entry: CodeFixItemState }> = [];
    for (const f of findings) {
      const entry = fixLedger[f.id];
      if (entry?.status === 'ready' && entry.fix) {
        out.push({ finding: f, fix: entry.fix, entry });
      }
    }
    return out;
  }, [findings, fixLedger]);

  const manualItems = useMemo(() => {
    const out: Array<{ finding: CodeFinding; reason: string }> = [];
    for (const f of findings) {
      const entry = fixLedger[f.id];
      const cls = entry?.eligibility
        ? { eligibility: entry.eligibility, reason: entry.eligibilityReason || 'Manual review required.' }
        : classifyFindingForRepair(f, files);
      if (cls.eligibility === 'manual_review' || entry?.status === 'manual_review') {
        out.push({ finding: f, reason: cls.reason });
      }
    }
    return out;
  }, [files, findings, fixLedger]);

  const failedItems = useMemo(() => {
    const out: Array<{ finding: CodeFinding; error: string }> = [];
    for (const f of findings) {
      const entry = fixLedger[f.id];
      if (entry?.status === 'error') {
        out.push({
          finding: f,
          error: entry.error || 'Patch generation failed.',
        });
      }
    }
    return out;
  }, [findings, fixLedger]);

  useEffect(() => {
    if (!open) return;
    const next: Record<string, boolean> = {};
    for (const item of readyItems) {
      next[item.finding.id] =
        item.entry.approved !== false && item.fix.validation?.valid !== false;
    }
    setSelectedMap(next);
  }, [open, readyItems]);

  const isItemSelected = (it: { finding: CodeFinding; fix: CodeFixSuggestion; entry: CodeFixItemState }) => {
    const explicit = selectedMap[it.finding.id];
    if (explicit !== undefined) return explicit;
    return it.entry.approved !== false && it.fix.validation?.valid !== false;
  };

  const selectedFixes = useMemo(
    () =>
      readyItems
        .filter((it) => {
          const explicit = selectedMap[it.finding.id];
          if (explicit !== undefined) return explicit;
          return it.entry.approved !== false && it.fix.validation?.valid !== false;
        })
        .map((it) => it.fix),
    [readyItems, selectedMap],
  );

  const conflictInfo = useMemo(
    () => detectPatchConflicts(selectedFixes, files, dirtyPaths, fixLedger),
    [dirtyPaths, files, fixLedger, selectedFixes],
  );

  const validationMap = useMemo(() => {
    const map: Record<string, { valid: boolean; errors: string[] }> = {};
    for (const item of readyItems) {
      map[item.finding.id] = validatePatchBeforeApply({
        fix: item.fix,
        finding: item.finding,
        currentFiles: files,
        dirtyPaths,
        baseContentSha: item.entry.baseContentSha,
      });
    }
    return map;
  }, [dirtyPaths, files, readyItems]);

  const validationFailedCount = useMemo(
    () =>
      readyItems.filter((it) => validationMap[it.finding.id]?.valid === false).length +
      failedItems.filter((it) => /syntax|brace|delimiter|validation|stale/i.test(it.error)).length,
    [failedItems, readyItems, validationMap],
  );

  const applicableFixes = useMemo(
    () =>
      selectedFixes.filter(
        (f) =>
          !conflictInfo.conflictingIds.has(f.findingId) &&
          validationMap[f.findingId]?.valid !== false &&
          f.validation?.valid !== false,
      ),
    [conflictInfo.conflictingIds, selectedFixes, validationMap],
  );

  const filesToModify = useMemo(() => {
    const s = new Set<string>();
    for (const f of applicableFixes) s.add(f.filePath);
    return Array.from(s).sort();
  }, [applicableFixes]);

  if (!open) return null;

  const isExecuting = Boolean(
    batchProgress?.active &&
      (batchProgress.phase === 'applying' || batchProgress.phase === 'verifying'),
  );

  const toggleExpandAll = () => {
    const nextVal = !expandAllDiffs;
    setExpandAllDiffs(nextVal);
    const nextMap: Record<string, boolean> = {};
    for (const it of readyItems) {
      nextMap[it.finding.id] = nextVal;
    }
    setExpandedIds(nextMap);
  };

  return (
    <div
      data-testid="fix-all-preview-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-[#242A34] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-sky-500 shrink-0" />
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                Batch Repair Preview &amp; Verification Plan
              </h2>
            </div>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
              Review proposed line changes, conflict checks, and manual-review exclusions before updating workspace files.
            </p>
          </div>
          <button
            type="button"
            disabled={isExecuting}
            onClick={onClose}
            aria-label="Close batch repair preview"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F4F6F8] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="px-5 py-3 border-b border-zinc-200/80 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] grid grid-cols-2 sm:grid-cols-5 gap-2 shrink-0 text-xs">
          <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Approved Patches
            </p>
            <p className="text-sm font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {applicableFixes.length} / {readyItems.length}
            </p>
          </div>
          <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Files Modified
            </p>
            <p className="text-sm font-semibold text-zinc-900 dark:text-[#F4F6F8] tabular-nums">
              {filesToModify.length}
            </p>
          </div>
          <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Conflicts Detected
            </p>
            <p className="text-sm font-semibold text-orange-600 dark:text-orange-400 tabular-nums">
              {conflictInfo.conflictingIds.size}
            </p>
          </div>
          <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Manual Review
            </p>
            <p className="text-sm font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
              {manualItems.length}
            </p>
          </div>
          <div className="rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
              Generation Failed
            </p>
            <p className="text-sm font-semibold text-rose-600 dark:text-rose-400 tabular-nums">
              {failedItems.length}
            </p>
          </div>
        </div>

        {/* Applying / Verifying Progress Banner */}
        {isExecuting && batchProgress && (
          <div className="px-5 py-2.5 border-b border-sky-500/25 bg-sky-500/[0.08] flex items-center justify-between gap-3 text-xs text-sky-800 dark:text-sky-200 shrink-0">
            <span className="inline-flex items-center gap-2 font-medium">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>
                {batchProgress.phase === 'applying'
                  ? 'Step 4/5 · Applying non-conflicting approved patches...'
                  : 'Step 5/5 · Re-scanning repaired files to verify fixes...'}
              </span>
            </span>
            <span className="font-mono-dev text-[11px] tabular-nums">
              {batchProgress.completed}/{batchProgress.total}
            </span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Files Summary */}
          {filesToModify.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                Target Files ({filesToModify.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {filesToModify.map((fp) => (
                  <span
                    key={fp}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] font-mono-dev text-[11px] text-zinc-800 dark:text-[#E5E9F0]"
                  >
                    <FileCode2 className="w-3 h-3 text-sky-500" />
                    <span>{fp}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Eligible Generated Patches */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#8E98A8]">
                Proposed Automated Patches ({readyItems.length})
              </p>
              {readyItems.length > 0 && (
                <button
                  type="button"
                  onClick={toggleExpandAll}
                  className="text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  {expandAllDiffs ? 'Collapse All Diffs' : 'Review All Changes'}
                </button>
              )}
            </div>

            {readyItems.length === 0 ? (
              <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] p-4 text-zinc-500 dark:text-[#9BA4B0]">
                No generated patches are queued for batch application. Check generation failures or manual-review findings below.
              </div>
            ) : (
              <div className="divide-y divide-zinc-200 dark:divide-[#242A34] rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] overflow-hidden">
                {readyItems.map((item) => {
                  const { finding, fix } = item;
                  const checked = isItemSelected(item);
                  const conflictReason = conflictInfo.byFindingId[finding.id];
                  const itemPreCheck = validationMap[finding.id];
                  const syntaxInvalid = fix.validation?.valid === false || itemPreCheck?.valid === false;
                  const isExpanded = Boolean(expandedIds[finding.id]);

                  return (
                    <div key={finding.id} className="p-3 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isExecuting || syntaxInvalid}
                            onChange={(e) => {
                              const next = e.target.checked;
                              setSelectedMap((prev) => ({ ...prev, [finding.id]: next }));
                              onToggleApprove?.(finding.id, next);
                            }}
                            className="mt-0.5 rounded border-zinc-300 cursor-pointer"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                                {finding.title}
                              </span>
                              <span className="font-mono-dev text-[11px] text-zinc-500 dark:text-[#8E98A8]">
                                {fix.filePath}:{fix.startLine}–{fix.endLine}
                              </span>
                              {syntaxInvalid ? (
                                <span className="px-1.5 py-0.5 rounded border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                                  SYNTAX INVALID
                                </span>
                              ) : conflictReason ? (
                                <span className="px-1.5 py-0.5 rounded border border-orange-500/35 bg-orange-500/10 text-orange-700 dark:text-orange-300 text-[10px] font-semibold">
                                  CONFLICT
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                                  READY
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-600 dark:text-[#9BA4B0]">
                              {fix.explanation}
                            </p>
                            {syntaxInvalid && (
                              <p className="text-[11px] text-rose-600 dark:text-rose-300 font-medium">
                                Validation Failed: {(itemPreCheck?.errors?.length ? itemPreCheck.errors : fix.validation?.errors || ['Patch failed syntax/range validation.']).join(' · ')}
                              </p>
                            )}
                            {conflictReason && (
                              <p className="text-[11px] text-orange-600 dark:text-orange-300 font-medium">
                                Conflict: {conflictReason}
                              </p>
                            )}
                          </div>
                        </label>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedIds((prev) => ({
                              ...prev,
                              [finding.id]: !prev[finding.id],
                            }))
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-[#242A34] text-[11px] text-zinc-700 dark:text-[#D5DCE6] hover:bg-zinc-100 dark:hover:bg-[#171C26] shrink-0 cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                          <span>{isExpanded ? 'Hide Diff' : 'Diff'}</span>
                        </button>
                      </div>

                      {isExpanded && (
                        <LineDiffViewer
                          originalSnippet={fix.originalSnippet}
                          fixedSnippet={fix.fixedSnippet}
                          startLine={fix.startLine}
                          endLine={fix.endLine}
                          language={fix.validation?.language || 'typescript'}
                          mode="split"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Failed Generations */}
          {failedItems.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                Patch Generation Failed ({failedItems.length})
              </p>
              <div className="divide-y divide-rose-500/20 rounded-xl border border-rose-500/30 bg-rose-500/[0.06]">
                {failedItems.map(({ finding, error }) => (
                  <div key={finding.id} className="px-3 py-2 flex items-start gap-2 text-[11px]">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-500 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-900 dark:text-[#F4F6F8]">
                        {finding.title}{' '}
                        <span className="font-mono-dev text-zinc-500">
                          ({finding.filePath}:{finding.startLine})
                        </span>
                      </p>
                      <p className="text-rose-700 dark:text-rose-200">{error}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Manual Review Excluded Findings */}
          {manualItems.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                Excluded — Manual Intervention Required ({manualItems.length})
              </p>
              <div className="divide-y divide-zinc-200 dark:divide-[#242A34] rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14]">
                {manualItems.map(({ finding, reason }) => (
                  <div key={finding.id} className="px-3 py-2 flex items-start gap-2 text-[11px]">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-500 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-900 dark:text-[#F4F6F8]">
                        {finding.title}{' '}
                        <span className="font-mono-dev text-zinc-500">
                          ({finding.filePath}:{finding.startLine})
                        </span>
                      </p>
                      <p className="text-zinc-600 dark:text-[#9BA4B0]">
                        {formatRepairOutcomeLabel('manual_review_required')}: {reason}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span>
              Originals stay preserved in snapshot. Every applied fix is re-scanned for verification.
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isExecuting}
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#242A34] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171C26] disabled:opacity-45 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={toggleExpandAll}
              disabled={readyItems.length === 0}
              className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#242A34] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171C26] disabled:opacity-45 cursor-pointer"
            >
              {expandAllDiffs ? 'Collapse All' : 'Review All Changes'}
            </button>
            <button
              type="button"
              data-testid="apply-approved-fixes-button"
              disabled={isExecuting || applicableFixes.length === 0}
              onClick={() => void onApplyApprovedFixes(applicableFixes)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-45 cursor-pointer"
            >
              {isExecuting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>
                {isExecuting
                  ? 'Applying & Verifying...'
                  : `Apply All Approved Fixes (${applicableFixes.length})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
