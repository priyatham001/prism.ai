import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  ExternalLink,
  FileCode2,
  Filter,
  Flag,
  FolderGit2,
  Gauge,
  GitPullRequest,
  Loader2,
  MessageSquarePlus,
  Play,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type {
  AgentExecutionRunSnapshot,
  HumanDecisionStatus,
  ImportedFileEntry,
  ImportedWorkspaceDetail,
  ImportedWorkspaceSummary,
  ReviewAgentId,
  ReviewFinding,
  ReviewReport,
  ReviewSeverity,
} from '../../types/contracts';
import {
  cancelReviewRun,
  getImportDetail,
  getReviewRunSnapshot,
  listImports,
  listReviews,
  publishGitHubPrComment,
  requestFindingExplanation,
  startAsyncMultiAgentReview,
  subscribeToReviewRunEvents,
  updateFindingDecision,
} from '../../services/reviewService';
import { AgentActivityPanel } from './AgentActivityPanel';
import {
  downloadReportAsMarkdown,
  downloadReportAsPdf,
} from '../../utils/downloadReport';

interface CodeReviewDashboardProps {
  initialImport?: ImportedWorkspaceDetail | null;
  initialReport?: ReviewReport | null;
  onOpenImporter: () => void;
  onAskAiAboutImport: (importDetail: ImportedWorkspaceDetail, prefillPrompt?: string) => void;
}

const SEVERITY_STYLES: Record<ReviewSeverity, string> = {
  critical: 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30',
  high: 'bg-orange-500/15 text-orange-600 dark:text-orange-300 border-orange-500/30',
  medium: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  low: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30',
};

const AGENT_META: Record<
  ReviewAgentId,
  { label: string; Icon: React.FC<{ className?: string }>; accent: string }
> = {
  security: { label: 'Security Agent', Icon: ShieldAlert, accent: 'text-rose-500' },
  performance: { label: 'Performance Agent', Icon: Gauge, accent: 'text-amber-500' },
  quality: { label: 'Code Quality Agent', Icon: Code2, accent: 'text-sky-500' },
};

const DECISION_LABELS: Record<HumanDecisionStatus, string> = {
  pending: 'Pending Review',
  accepted: 'Accepted',
  rejected: 'Rejected',
  reviewed: 'Marked Reviewed',
  false_positive: 'False Positive',
};

export const CodeReviewDashboard: React.FC<CodeReviewDashboardProps> = ({
  initialImport,
  initialReport,
  onOpenImporter,
  onAskAiAboutImport,
}) => {
  const [imports, setImports] = useState<ImportedWorkspaceSummary[]>([]);
  const [reviews, setReviews] = useState<ReviewReport[]>([]);
  const [selectedImportId, setSelectedImportId] = useState<string>(initialImport?.id || '');
  const [activeReport, setActiveReport] = useState<ReviewReport | null>(initialReport || null);
  const [activeImportDetail, setActiveImportDetail] = useState<ImportedWorkspaceDetail | null>(
    initialImport || null,
  );

  const [loading, setLoading] = useState(true);
  const [runningReview, setRunningReview] = useState(false);
  const [activeRunSnapshot, setActiveRunSnapshot] = useState<AgentExecutionRunSnapshot | null>(null);
  const [cancellingRun, setCancellingRun] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters & sorting
  const [agentFilter, setAgentFilter] = useState<'all' | ReviewAgentId>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | ReviewSeverity>('all');
  const [decisionFilter, setDecisionFilter] = useState<'all' | HumanDecisionStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'severity' | 'confidence' | 'file'>('severity');
  const [visibleLimit, setVisibleLimit] = useState(30);

  // Selected finding + source inspector + human controls
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [busyFindingId, setBusyFindingId] = useState<string | null>(null);
  const [previewPatchIds, setPreviewPatchIds] = useState<Set<string>>(new Set());
  const [inspectedLocation, setInspectedLocation] = useState<{
    file: string;
    lineStart: number;
    lineEnd: number;
  } | null>(null);

  // GitHub PR Comment Publish modal (requires explicit confirmation)
  const [prModalOpen, setPrModalOpen] = useState(false);
  const [prCommentDraft, setPrCommentDraft] = useState('');
  const [prConfirmChecked, setPrConfirmChecked] = useState(false);
  const [publishingPr, setPublishingPr] = useState(false);

  const loadWorkspaceData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [impRes, revRes] = await Promise.all([listImports(), listReviews()]);
      setImports(impRes.imports || []);
      setReviews(revRes.reviews || []);

      if (!activeReport && revRes.reviews?.length) {
        const latest = revRes.reviews[0];
        setActiveReport(latest);
        if (!activeImportDetail || activeImportDetail.id !== latest.importId) {
          getImportDetail(latest.importId)
            .then((d) => setActiveImportDetail(d.importDetail))
            .catch(() => null);
        }
      }
      if (!selectedImportId && impRes.imports?.length) {
        setSelectedImportId(impRes.imports[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load code review workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeImportDetail, activeReport, selectedImportId]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (initialImport) {
      setSelectedImportId(initialImport.id);
      setActiveImportDetail(initialImport);
    }
  }, [initialImport]);

  useEffect(() => {
    if (initialReport) {
      setActiveReport(initialReport);
      setSelectedImportId(initialReport.importId);
      if (initialReport.findings[0]) {
        setExpandedIds(new Set([initialReport.findings[0].id]));
        setInspectedLocation({
          file: initialReport.findings[0].file,
          lineStart: initialReport.findings[0].lineStart,
          lineEnd: initialReport.findings[0].lineEnd,
        });
      }
      getImportDetail(initialReport.importId)
        .then((d) => setActiveImportDetail(d.importDetail))
        .catch(() => null);
    }
  }, [initialReport]);

  const handleSelectReport = async (report: ReviewReport) => {
    setActiveReport(report);
    setInspectedLocation(
      report.findings[0]
        ? {
            file: report.findings[0].file,
            lineStart: report.findings[0].lineStart,
            lineEnd: report.findings[0].lineEnd,
          }
        : null,
    );
    try {
      const detailRes = await getImportDetail(report.importId);
      setActiveImportDetail(detailRes.importDetail);
    } catch {
      setActiveImportDetail(null);
    }
  };

  const handleRunAgents = async () => {
    if (!selectedImportId) {
      setError('Select or import a repository/ZIP/diff first.');
      return;
    }
    setRunningReview(true);
    setCancellingRun(false);
    setError(null);
    try {
      const started = await startAsyncMultiAgentReview({ importId: selectedImportId });
      setActiveRunSnapshot(started.snapshot);

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let pollTimer: number | null = null;
        let unsubscribe: (() => void) | null = null;

        const finish = (snap: AgentExecutionRunSnapshot, report: ReviewReport | null) => {
          if (settled) return;
          settled = true;
          unsubscribe?.();
          if (pollTimer !== null) window.clearInterval(pollTimer);
          setActiveRunSnapshot(snap);
          if (report) {
            setActiveReport(report);
            setReviews((prev) => [report, ...prev.filter((r) => r.id !== report.id)]);
            if (report.findings[0]) {
              setExpandedIds(new Set([report.findings[0].id]));
              setInspectedLocation({
                file: report.findings[0].file,
                lineStart: report.findings[0].lineStart,
                lineEnd: report.findings[0].lineEnd,
              });
            }
          }
          if (snap.status === 'failed') {
            reject(new Error(snap.error || 'Multi-agent analysis failed.'));
          } else {
            resolve();
          }
        };

        unsubscribe = subscribeToReviewRunEvents(
          started.runId,
          (snap, report) => {
            setActiveRunSnapshot(snap);
            if (snap.status !== 'running') {
              finish(snap, report);
            }
          },
          () => {
            // Fallback to polling if SSE stream closes early
            if (pollTimer !== null || settled) return;
            pollTimer = window.setInterval(() => {
              void getReviewRunSnapshot(started.runId)
                .then((res) => {
                  setActiveRunSnapshot(res.snapshot);
                  if (res.snapshot.status !== 'running') {
                    finish(res.snapshot, res.report);
                  }
                })
                .catch(() => null);
            }, 900);
          },
        );
      });

      const detail = await getImportDetail(selectedImportId);
      setActiveImportDetail(detail.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Multi-agent review run failed.');
    } finally {
      setRunningReview(false);
      setCancellingRun(false);
    }
  };

  const handleCancelRun = async () => {
    if (!activeRunSnapshot || activeRunSnapshot.status !== 'running') return;
    setCancellingRun(true);
    try {
      const res = await cancelReviewRun(activeRunSnapshot.runId);
      if (res.snapshot) setActiveRunSnapshot(res.snapshot);
    } catch {
      // ignore
    } finally {
      setCancellingRun(false);
      setRunningReview(false);
    }
  };

  const handleDecision = async (findingId: string, decision: HumanDecisionStatus) => {
    if (!activeReport) return;
    setBusyFindingId(findingId);
    try {
      const res = await updateFindingDecision({
        reviewId: activeReport.id,
        findingId,
        humanDecision: decision,
      });
      setActiveReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save decision.');
    } finally {
      setBusyFindingId(null);
    }
  };

  const handleSaveNote = async (findingId: string) => {
    if (!activeReport) return;
    setBusyFindingId(findingId);
    try {
      const res = await updateFindingDecision({
        reviewId: activeReport.id,
        findingId,
        reviewerNotes: noteDrafts[findingId] ?? '',
      });
      setActiveReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save reviewer note.');
    } finally {
      setBusyFindingId(null);
    }
  };

  const handleRequestExplanation = async (finding: ReviewFinding) => {
    if (!activeReport) return;
    setBusyFindingId(finding.id);
    setError(null);
    try {
      const res = await requestFindingExplanation({
        reviewId: activeReport.id,
        findingId: finding.id,
      });
      if (res.report) setActiveReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate AI explanation.');
    } finally {
      setBusyFindingId(null);
    }
  };

  const openPublishPrModal = () => {
    if (!activeReport?.prNumber || !activeReport.repoFullName) return;
    const chosen = activeReport.findings.filter(
      (f) => f.humanDecision === 'accepted' || (f.humanDecision === 'pending' && (f.severity === 'critical' || f.severity === 'high')),
    );
    const lines = [
      `## PRISM AI Multi-Agent Review — ${activeReport.sourceLabel}`,
      `- Summary: **${activeReport.summary.critical} critical**, **${activeReport.summary.high} high**, **${activeReport.summary.medium} medium**, **${activeReport.summary.low} low** (${activeReport.summary.total} total)`,
      '',
      ...chosen.slice(0, 10).map(
        (f) =>
          `- **[${f.severity.toUpperCase()} · ${f.agent}]** \`${f.file}:${f.lineStart}\` — ${f.title}\n  - Fix: ${f.suggestedFix}`,
      ),
    ];
    setPrCommentDraft(lines.join('\n'));
    setPrConfirmChecked(false);
    setPrModalOpen(true);
  };

  const handlePublishPrComment = async () => {
    if (!activeReport?.repoFullName || !activeReport.prNumber || !prConfirmChecked) return;
    setPublishingPr(true);
    setError(null);
    try {
      const res = await publishGitHubPrComment({
        repoFullName: activeReport.repoFullName,
        prNumber: activeReport.prNumber,
        reviewId: activeReport.id,
        body: prCommentDraft,
        confirmed: true,
      });
      if (res.report) setActiveReport(res.report);
      setPrModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish PR comment.');
    } finally {
      setPublishingPr(false);
    }
  };

  const filteredFindings = useMemo(() => {
    if (!activeReport) return [];
    const sevOrder: Record<ReviewSeverity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
    const q = searchQuery.trim().toLowerCase();
    return activeReport.findings
      .filter((f) => {
        if (agentFilter !== 'all' && f.agent !== agentFilter && !f.contributingAgents.includes(agentFilter)) {
          return false;
        }
        if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
        if (decisionFilter !== 'all' && f.humanDecision !== decisionFilter) return false;
        if (
          q &&
          !`${f.title} ${f.file} ${f.category} ${f.evidence}`.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'confidence') return b.confidence - a.confidence;
        if (sortBy === 'file') return a.file.localeCompare(b.file) || a.lineStart - b.lineStart;
        return sevOrder[b.severity] - sevOrder[a.severity] || b.confidence - a.confidence;
      });
  }, [activeReport, agentFilter, severityFilter, decisionFilter, searchQuery, sortBy]);

  const inspectedFileEntry: ImportedFileEntry | null = useMemo(() => {
    if (!activeImportDetail || !inspectedLocation) return null;
    return activeImportDetail.files.find((f) => f.path === inspectedLocation.file) || null;
  }, [activeImportDetail, inspectedLocation]);

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 py-5 space-y-5 overflow-x-hidden">
      {/* Top Runner Controls */}
      <div className="rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#222327] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-sky-500 shrink-0" />
            <h1 className="text-base font-semibold truncate">
              PRISM Multi-Agent Code Review & Coordinator
            </h1>
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Security, Performance, and Code Quality agents orchestrated by the central coordinator with line-level evidence and human sign-off.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={selectedImportId}
            onChange={(e) => setSelectedImportId(e.target.value)}
            aria-label="Select imported codebase to review"
            className="max-w-[230px] rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#191a1d] px-3 py-2 text-xs font-medium"
          >
            <option value="">Select imported workspace...</option>
            {imports.map((imp) => (
              <option key={imp.id} value={imp.id}>
                {imp.label} ({imp.includedFiles} files)
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleRunAgents}
            disabled={runningReview || !selectedImportId}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            {runningReview ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{runningReview ? 'Running Agents...' : 'Run 3-Agent Review'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenImporter}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <FolderGit2 className="w-3.5 h-3.5" />
            <span>Import Code / GitHub</span>
          </button>

          {activeReport && (
            <>
              <button
                type="button"
                onClick={() =>
                  downloadReportAsMarkdown({
                    title: activeReport.sourceLabel,
                    sourceLabel: activeReport.sourceLabel,
                    generatedAt: activeReport.createdAt,
                    findings: activeReport.findings.map((f) => ({
                      agent: f.agent,
                      file: f.file,
                      lineStart: f.lineStart,
                      lineEnd: f.lineEnd,
                      severity: f.severity,
                      confidence: f.confidence,
                      title: f.title,
                      evidence: f.evidence,
                      explanation: f.explanation,
                      suggestedFix: f.suggestedFix,
                    })),
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>.md</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadReportAsPdf({
                    title: activeReport.sourceLabel,
                    sourceLabel: activeReport.sourceLabel,
                    generatedAt: activeReport.createdAt,
                    findings: activeReport.findings.map((f) => ({
                      agent: f.agent,
                      file: f.file,
                      lineStart: f.lineStart,
                      lineEnd: f.lineEnd,
                      severity: f.severity,
                      confidence: f.confidence,
                      title: f.title,
                      evidence: f.evidence,
                      explanation: f.explanation,
                      suggestedFix: f.suggestedFix,
                    })),
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>PDF</span>
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Past Reports Switcher */}
      {reviews.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <span className="text-[11px] font-medium text-zinc-500 shrink-0">Recent reports:</span>
          {reviews.slice(0, 6).map((rev) => (
            <button
              key={rev.id}
              type="button"
              onClick={() => void handleSelectReport(rev)}
              className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap border transition-colors cursor-pointer ${
                activeReport?.id === rev.id
                  ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100'
                  : 'border-zinc-200 dark:border-white/[0.12] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
              }`}
            >
              {rev.sourceLabel} ({rev.summary.total})
            </button>
          ))}
        </div>
      )}

      {activeRunSnapshot && (
        <AgentActivityPanel
          snapshot={activeRunSnapshot}
          onCancel={() => void handleCancelRun()}
          cancelling={cancellingRun}
        />
      )}

      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-zinc-500">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>Loading review reports...</span>
        </div>
      ) : !activeReport ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 dark:border-white/[0.15] p-10 text-center space-y-3">
          <ShieldCheck className="w-10 h-10 mx-auto text-zinc-400" />
          <h2 className="text-sm font-semibold">No Code Review Run Yet</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
            Import a GitHub repository, Pull Request, ZIP archive, source file, or diff — then run the coordinated Security, Performance, and Code Quality agents.
          </p>
          <button
            type="button"
            onClick={onOpenImporter}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold cursor-pointer"
          >
            <FolderGit2 className="w-4 h-4" />
            <span>Import Repository or Code</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Overall Project Assessment */}
          {activeReport.overallAssessment && (
            <div className="rounded-2xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#222327] p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Overall Project Assessment
                </h2>
                {activeReport.detectedLanguages && activeReport.detectedLanguages.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeReport.detectedLanguages.map((lang) => (
                      <span
                        key={lang}
                        className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-white/[0.06] text-[11px] font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        {lang}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                {activeReport.overallAssessment}
              </p>
            </div>
          )}

          {/* Diagnostic Notice when static-only */}
          {activeReport.diagnosticNote && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{activeReport.diagnosticNote}</span>
            </div>
          )}

          {/* KPI Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {(
              [
                { key: 'all', label: 'Total Findings', count: activeReport.summary.total, cls: 'text-zinc-900 dark:text-white' },
                { key: 'critical', label: 'Critical', count: activeReport.summary.critical, cls: 'text-rose-600 dark:text-rose-400' },
                { key: 'high', label: 'High', count: activeReport.summary.high, cls: 'text-orange-600 dark:text-orange-400' },
                { key: 'medium', label: 'Medium', count: activeReport.summary.medium, cls: 'text-amber-600 dark:text-amber-400' },
                { key: 'low', label: 'Low', count: activeReport.summary.low, cls: 'text-sky-600 dark:text-sky-400' },
              ] as const
            ).map((card) => (
              <button
                key={card.key}
                type="button"
                onClick={() => setSeverityFilter(card.key)}
                className={`rounded-2xl border p-3.5 text-left transition-colors cursor-pointer ${
                  severityFilter === card.key
                    ? 'border-zinc-900 dark:border-zinc-200 bg-zinc-50 dark:bg-white/[0.06]'
                    : 'border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#222327]'
                }`}
              >
                <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">{card.label}</p>
                <p className={`text-xl font-bold mt-1 ${card.cls}`}>{card.count}</p>
              </button>
            ))}
          </div>

          {/* Agent Execution Telemetry + PR Comment Action */}
          <div className="rounded-2xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#222327] p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {activeReport.agentStatuses.map((st) => {
                const meta = AGENT_META[st.agent];
                const Icon = meta.Icon;
                return (
                  <div
                    key={st.agent}
                    title={st.message}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-black/20 text-xs"
                  >
                    <Icon className={`w-3.5 h-3.5 ${meta.accent}`} />
                    <span className="font-medium">{meta.label}</span>
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {st.status} · {activeReport.summary.byAgent[st.agent] || 0} findings · {st.durationMs}ms
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {activeImportDetail && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAiAboutImport(
                      activeImportDetail,
                      `Summarize the top risks in ${activeReport.sourceLabel} and propose a clean remediation plan.`,
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-sky-500" />
                  <span>Ask PRISM AI</span>
                </button>
              )}

              {activeReport.prNumber && activeReport.repoFullName && (
                <button
                  type="button"
                  onClick={openPublishPrModal}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 cursor-pointer"
                >
                  <GitPullRequest className="w-3.5 h-3.5" />
                  <span>Publish PR Comment</span>
                </button>
              )}
            </div>
          </div>

          {/* Filters Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-zinc-200 dark:border-white/[0.1] p-0.5 bg-zinc-50 dark:bg-[#1b1c20]">
              {(['all', 'security', 'performance', 'quality'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setAgentFilter(tab)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium capitalize cursor-pointer ${
                    agentFilter === tab
                      ? 'bg-white dark:bg-[#2a2b31] text-zinc-950 dark:text-white shadow-sm'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {tab === 'all' ? 'Consolidated' : tab}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#222327] flex-1 min-w-[180px]">
              <Filter className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by file, title, category..."
                className="w-full bg-transparent text-xs focus:outline-none"
              />
            </div>

            <select
              value={decisionFilter}
              onChange={(e) => setDecisionFilter(e.target.value as 'all' | HumanDecisionStatus)}
              aria-label="Filter by review status"
              className="rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#222327] px-2.5 py-1.5 text-xs"
            >
              <option value="all">All statuses</option>
              <option value="pending">Pending</option>
              <option value="accepted">Accepted</option>
              <option value="rejected">Rejected</option>
              <option value="reviewed">Reviewed</option>
              <option value="false_positive">False Positive</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'severity' | 'confidence' | 'file')}
              aria-label="Sort findings"
              className="rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#222327] px-2.5 py-1.5 text-xs"
            >
              <option value="severity">Sort: Severity</option>
              <option value="confidence">Sort: Confidence</option>
              <option value="file">Sort: File Path</option>
            </select>
          </div>

          {/* Main Findings + Source Code Split View */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Findings List */}
            <div className="lg:col-span-7 space-y-2.5">
              {filteredFindings.length === 0 ? (
                <div className="rounded-2xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#222327] p-8 text-center text-xs text-zinc-500">
                  {activeReport.findings.length === 0
                    ? `No issues flagged across ${activeReport.analyzedFilesCount} analyzed file(s).`
                    : 'No findings match the current filter criteria.'}
                </div>
              ) : (
                filteredFindings.slice(0, visibleLimit).map((f) => {
                  const isExpanded = expandedIds.has(f.id);
                  const AgentIcon = AGENT_META[f.agent].Icon;
                  const showPatch = previewPatchIds.has(f.id);
                  return (
                    <div
                      key={f.id}
                      className="rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#222327] overflow-hidden"
                    >
                      <div className="p-3.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${SEVERITY_STYLES[f.severity]}`}
                            >
                              {f.severity}
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-white/[0.07] text-[10px] font-medium">
                              <AgentIcon className={`w-3 h-3 ${AGENT_META[f.agent].accent}`} />
                              <span>{f.contributingAgents.join(' + ')}</span>
                            </span>
                            <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                              {Math.round(f.confidence * 100)}% conf · {f.source}
                            </span>
                          </div>

                          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border border-zinc-200 dark:border-white/[0.12] text-zinc-600 dark:text-zinc-300">
                            {DECISION_LABELS[f.humanDecision]}
                          </span>
                        </div>

                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(f.id)) next.delete(f.id);
                                else next.add(f.id);
                                return next;
                              });
                              setInspectedLocation({
                                file: f.file,
                                lineStart: f.lineStart,
                                lineEnd: f.lineEnd,
                              });
                            }}
                            className="text-left text-xs font-semibold text-zinc-900 dark:text-zinc-100 hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer flex-1"
                          >
                            {f.title}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(f.id)) next.delete(f.id);
                                else next.add(f.id);
                                return next;
                              })
                            }
                            aria-label="Toggle details"
                            className="p-1 text-zinc-400 hover:text-zinc-700 cursor-pointer shrink-0"
                          >
                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                        </div>

                        {/* Clickable File + Line Reference */}
                        <button
                          type="button"
                          onClick={() =>
                            setInspectedLocation({
                              file: f.file,
                              lineStart: f.lineStart,
                              lineEnd: f.lineEnd,
                            })
                          }
                          className="inline-flex items-center gap-1.5 text-[11px] font-mono text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                        >
                          <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {f.file}:{f.lineStart}
                            {f.lineEnd > f.lineStart ? `-${f.lineEnd}` : ''}
                          </span>
                        </button>

                        {isExpanded && (
                          <div className="pt-2 border-t border-zinc-100 dark:border-white/[0.08] space-y-2.5 text-xs">
                            <pre className="p-2.5 rounded-xl bg-zinc-950 text-zinc-100 font-mono text-[11px] overflow-x-auto">
                              {f.evidence}
                            </pre>

                            <p className="text-zinc-700 dark:text-zinc-300 leading-relaxed">
                              {f.explanation}
                            </p>

                            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-2.5">
                              <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                Suggested Fix
                              </p>
                              <p className="text-xs text-zinc-700 dark:text-zinc-200 mt-0.5">
                                {f.suggestedFix}
                              </p>
                            </div>

                            {showPatch && (
                              <div className="rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-950 p-2.5 font-mono text-[11px] space-y-1 overflow-x-auto">
                                <p className="text-rose-400">- {f.evidence}</p>
                                <p className="text-emerald-400">+ // Fix: {f.suggestedFix}</p>
                              </div>
                            )}

                            {f.aiExplanation && (
                              <div className="rounded-xl border border-sky-500/25 bg-sky-500/10 p-2.5 space-y-1">
                                <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                                  PRISM AI Detailed Explanation
                                </p>
                                <p className="text-xs whitespace-pre-wrap text-zinc-800 dark:text-zinc-100">
                                  {f.aiExplanation}
                                </p>
                              </div>
                            )}

                            {/* Human Review Controls */}
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={busyFindingId === f.id}
                                onClick={() => void handleDecision(f.id, 'accepted')}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer ${
                                  f.humanDecision === 'accepted'
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                                }`}
                              >
                                <ThumbsUp className="w-3 h-3" /> Accept
                              </button>
                              <button
                                type="button"
                                disabled={busyFindingId === f.id}
                                onClick={() => void handleDecision(f.id, 'rejected')}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer ${
                                  f.humanDecision === 'rejected'
                                    ? 'bg-rose-600 text-white border-rose-600'
                                    : 'border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                                }`}
                              >
                                <ThumbsDown className="w-3 h-3" /> Reject
                              </button>
                              <button
                                type="button"
                                disabled={busyFindingId === f.id}
                                onClick={() => void handleDecision(f.id, 'reviewed')}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer ${
                                  f.humanDecision === 'reviewed'
                                    ? 'bg-sky-600 text-white border-sky-600'
                                    : 'border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                                }`}
                              >
                                <CheckCircle2 className="w-3 h-3" /> Mark Reviewed
                              </button>
                              <button
                                type="button"
                                disabled={busyFindingId === f.id}
                                onClick={() => void handleDecision(f.id, 'false_positive')}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer ${
                                  f.humanDecision === 'false_positive'
                                    ? 'bg-zinc-700 text-white border-zinc-700'
                                    : 'border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                                }`}
                              >
                                <Flag className="w-3 h-3" /> False Positive
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewPatchIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(f.id)) next.delete(f.id);
                                    else next.add(f.id);
                                    return next;
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                              >
                                {showPatch ? 'Hide Preview' : 'Preview Fix'}
                              </button>
                              <button
                                type="button"
                                disabled={busyFindingId === f.id}
                                onClick={() => void handleRequestExplanation(f)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-sky-500/30 text-sky-600 dark:text-sky-300 hover:bg-sky-500/10 cursor-pointer"
                              >
                                <Sparkles className="w-3 h-3" /> Explain with AI
                              </button>
                            </div>

                            {/* Reviewer Notes */}
                            <div className="flex items-center gap-2 pt-1">
                              <input
                                type="text"
                                value={noteDrafts[f.id] ?? f.reviewerNotes ?? ''}
                                onChange={(e) =>
                                  setNoteDrafts((prev) => ({ ...prev, [f.id]: e.target.value }))
                                }
                                placeholder="Add reviewer note..."
                                className="flex-1 min-w-0 rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#191a1d] px-2.5 py-1.5 text-xs focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={busyFindingId === f.id}
                                onClick={() => void handleSaveNote(f.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-[11px] font-medium cursor-pointer shrink-0"
                              >
                                <MessageSquarePlus className="w-3 h-3" /> Save
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {filteredFindings.length > visibleLimit && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 30)}
                  className="w-full py-2.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.05] cursor-pointer"
                >
                  Show more findings ({filteredFindings.length - visibleLimit} remaining)
                </button>
              )}
            </div>

            {/* Source Code Inspector with Line Highlighting */}
            <div className="lg:col-span-5 lg:sticky lg:top-20 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-950 text-zinc-100 overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-mono font-semibold truncate">
                    {inspectedLocation?.file || 'Source Inspector'}
                  </p>
                  {inspectedLocation && (
                    <p className="text-[11px] text-amber-300">
                      Highlighting lines {inspectedLocation.lineStart}–{inspectedLocation.lineEnd}
                    </p>
                  )}
                </div>
                {inspectedFileEntry && (
                  <span className="text-[10px] px-2 py-0.5 rounded-md bg-white/[0.08] text-zinc-300 shrink-0">
                    {inspectedFileEntry.language}
                  </span>
                )}
              </div>

              <div className="max-h-[540px] overflow-auto p-2 font-mono text-[11px] leading-relaxed">
                {!inspectedFileEntry ? (
                  <p className="p-4 text-zinc-400">
                    Click any file reference on a finding to view its source code and highlighted lines.
                  </p>
                ) : (
                  inspectedFileEntry.content.split('\n').map((line, idx) => {
                    const lineNum = idx + 1;
                    const highlighted =
                      inspectedLocation &&
                      lineNum >= inspectedLocation.lineStart &&
                      lineNum <= inspectedLocation.lineEnd;
                    return (
                      <div
                        key={lineNum}
                        className={`flex gap-3 px-2 rounded ${
                          highlighted
                            ? 'bg-amber-500/22 border-l-2 border-amber-400 text-white'
                            : 'text-zinc-300'
                        }`}
                      >
                        <span className="w-9 text-right select-none text-zinc-500 shrink-0">
                          {lineNum}
                        </span>
                        <span className="whitespace-pre">{line || ' '}</span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Published PR Comments Log */}
          {activeReport.publishedComments && activeReport.publishedComments.length > 0 && (
            <div className="rounded-2xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#222327] p-3.5 space-y-2">
              <p className="text-xs font-semibold">Published GitHub PR Review Comments</p>
              {activeReport.publishedComments.map((pc) => (
                <div key={pc.id} className="flex items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                  <span className="truncate">{pc.repoFullName} #{pc.prNumber} — {pc.bodyPreview}</span>
                  <a
                    href={pc.commentUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline shrink-0"
                  >
                    <span>Open</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Explicit Confirmation Modal for Publishing GitHub PR Comment */}
      {prModalOpen && activeReport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Pull Request Comment Publication"
        >
          <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#191a1d] p-4 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                Publish Review Comment to {activeReport.repoFullName} PR #{activeReport.prNumber}
              </h3>
              <button
                type="button"
                onClick={() => setPrModalOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <textarea
              rows={9}
              value={prCommentDraft}
              onChange={(e) => setPrCommentDraft(e.target.value)}
              className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-950 text-zinc-100 p-3 font-mono text-xs focus:outline-none"
            />

            <label className="flex items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={prConfirmChecked}
                onChange={(e) => setPrConfirmChecked(e.target.checked)}
                className="mt-0.5 cursor-pointer"
              />
              <span>
                I have reviewed the findings above and confirm posting this comment publicly to GitHub Pull Request #{activeReport.prNumber} (PRISM AI will never auto-merge, approve, or close PRs).
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPrModalOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!prConfirmChecked || publishingPr || !prCommentDraft.trim()}
                onClick={handlePublishPrComment}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold disabled:opacity-45 cursor-pointer"
              >
                {publishingPr ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>Publish Comment</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
