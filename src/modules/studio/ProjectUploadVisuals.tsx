import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Circle,
  FileCode2,
  FolderGit2,
  GitBranch,
  Loader2,
  ShieldAlert,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  AgentExecutionSummary,
  CodeAnalyzeStreamAgent,
  CodeFinding,
  CodeProjectFile,
  CodeReviewReport,
} from '../../types/contracts';
import type { EndgameVisualSession, ProjectDependencyEdge } from './uploadMetadata';
import {
  collectDroppedFilesFromDataTransfer,
  type UploadProgressState,
  type UploadedFileEntry,
} from './ImportModals';

interface DropRipple {
  id: number;
  x: number;
  y: number;
}

interface CodeUploadDropzoneProps {
  onDropFiles: (files: FileList | File[] | UploadedFileEntry[]) => void;
  onBrowseFiles: () => void;
  onBrowseZip?: () => void;
  uploading?: boolean;
}

export const CodeUploadDropzone: React.FC<CodeUploadDropzoneProps> = ({
  onDropFiles,
  onBrowseFiles,
  onBrowseZip,
  uploading = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [ripples, setRipples] = useState<DropRipple[]>([]);

  const spawnRipple = (clientX: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(24, Math.min(rect.width - 24, clientX - rect.left));
    const y = Math.max(16, Math.min(rect.height - 16, clientY - rect.top));
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev.slice(-2), { id, x, y }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 760);
  };

  return (
    <div
      ref={containerRef}
      data-testid="code-upload-dropzone"
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        spawnRipple(e.clientX, e.clientY);
        void collectDroppedFilesFromDataTransfer(e.dataTransfer).then((entries) => {
          if (entries.length > 0) {
            onDropFiles(entries);
          }
        });
      }}
      className={`relative rounded-2xl p-[1.5px] transition-all duration-200 ${
        dragOver
          ? 'prism-dropzone-rainbow-border shadow-[0_0_32px_-8px_rgba(99,102,241,0.5)] scale-[1.005]'
          : 'bg-gradient-to-r from-zinc-200 via-zinc-300/80 to-zinc-200 dark:from-[#272D36] dark:via-indigo-500/25 dark:to-[#272D36] hover:via-indigo-500/40'
      }`}
    >
      <div
        className={`relative overflow-hidden rounded-[14.5px] px-4 py-3.5 backdrop-blur-md transition-colors ${
          dragOver
            ? 'bg-sky-50/95 dark:bg-[#131824]/95'
            : 'bg-white/85 dark:bg-[#111419]/88'
        }`}
      >
        {ripples.map((r) => (
          <span
            key={r.id}
            aria-hidden="true"
            className="prism-drop-ripple"
            style={{ left: `${r.x}px`, top: `${r.y}px` }}
          />
        ))}

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 transition-all duration-200 ${
                dragOver
                  ? 'border-sky-400/60 bg-sky-500/15 text-sky-600 dark:text-sky-300 scale-110'
                  : 'border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] text-indigo-500 dark:text-indigo-300'
              }`}
            >
              {uploading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className={`w-4 h-4 transition-transform duration-200 ${dragOver ? '-translate-y-0.5' : ''}`} />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                {dragOver
                  ? 'Release to map project into PRISM AI'
                  : 'Drop source files, project folders, or ZIP archives'}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] truncate">
                Supports C/C++, Java, Python, JavaScript/TypeScript, HTML/CSS, Go, Rust &amp; manifests
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onBrowseFiles}
              className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-300" />
              <span>Choose Files</span>
            </button>
            {onBrowseZip && (
              <button
                type="button"
                onClick={onBrowseZip}
                className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5 text-sky-500 dark:text-sky-300" />
                <span>Select ZIP</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
   Real-File Constellation Visualization
   ============================================================================ */

interface FileTypeVisual {
  badge: string;
  accentHex: string;
  pillClass: string;
}

function getFileTypeVisual(fileName: string): FileTypeVisual {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.hpp') || lower.endsWith('.c') || lower.endsWith('.h')) {
    return {
      badge: lower.endsWith('.c') || lower.endsWith('.h') ? 'C' : 'CPP',
      accentHex: '#38bdf8',
      pillClass: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
    };
  }
  if (lower.endsWith('.java')) {
    return {
      badge: 'JAVA',
      accentHex: '#fb923c',
      pillClass: 'border-orange-500/35 bg-orange-500/12 text-orange-700 dark:text-orange-300',
    };
  }
  if (lower.endsWith('.py')) {
    return {
      badge: 'PY',
      accentHex: '#34d399',
      pillClass: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    };
  }
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    return {
      badge: lower.endsWith('.tsx') ? 'TSX' : 'TS',
      accentHex: '#818cf8',
      pillClass: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
    };
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs')) {
    return {
      badge: 'JS',
      accentHex: '#c084fc',
      pillClass: 'border-purple-500/35 bg-purple-500/12 text-purple-700 dark:text-purple-300',
    };
  }
  if (lower.endsWith('.html') || lower.endsWith('.css') || lower.endsWith('.scss')) {
    return {
      badge: lower.endsWith('.html') ? 'HTML' : 'CSS',
      accentHex: '#f472b6',
      pillClass: 'border-pink-500/35 bg-pink-500/12 text-pink-700 dark:text-pink-300',
    };
  }
  if (lower.endsWith('.json') || lower.endsWith('.yaml') || lower.endsWith('.yml') || lower.endsWith('.toml')) {
    return {
      badge: 'CFG',
      accentHex: '#2dd4bf',
      pillClass: 'border-teal-500/35 bg-teal-500/12 text-teal-700 dark:text-teal-300',
    };
  }
  return {
    badge: 'SRC',
    accentHex: '#94a3b8',
    pillClass: 'border-zinc-400/35 bg-zinc-500/10 text-zinc-700 dark:text-zinc-300',
  };
}

interface FileConstellationPanelProps {
  sourceLabel: string;
  files: CodeProjectFile[];
  edges?: ProjectDependencyEdge[];
  activeFilePath: string | null;
  analyzing: boolean;
  report: CodeReviewReport | null;
  onSelectFile: (path: string) => void;
}

export const FileConstellationPanel: React.FC<FileConstellationPanelProps> = ({
  sourceLabel,
  files,
  edges = [],
  activeFilePath,
  analyzing,
  report,
  onSelectFile,
}) => {
  const { folderGroups, findingCountsByFile, activeFileLinks } = useMemo(() => {
    const counts = new Map<string, { total: number; hasSecurityOrCritical: boolean }>();
    for (const finding of report?.findings || []) {
      const current = counts.get(finding.filePath) || { total: 0, hasSecurityOrCritical: false };
      current.total += 1;
      if (
        finding.agent === 'security' ||
        finding.severity === 'critical' ||
        finding.severity === 'high'
      ) {
        current.hasSecurityOrCritical = true;
      }
      counts.set(finding.filePath, current);
    }

    const byDir = new Map<string, CodeProjectFile[]>();
    for (const file of files) {
      const slash = file.path.lastIndexOf('/');
      const dir = slash > 0 ? file.path.slice(0, slash) : 'root';
      const arr = byDir.get(dir) || [];
      arr.push(file);
      byDir.set(dir, arr);
    }

    const sortedGroups = Array.from(byDir.entries())
      .sort(([a], [b]) => {
        if (a === 'root') return -1;
        if (b === 'root') return 1;
        return a.localeCompare(b);
      })
      .slice(0, 6);

    const inbound = activeFilePath
      ? edges.filter((e) => e.toPath === activeFilePath).map((e) => e.fromPath)
      : [];
    const outbound = activeFilePath
      ? edges.filter((e) => e.fromPath === activeFilePath).map((e) => e.toPath)
      : [];

    return {
      folderGroups: sortedGroups,
      findingCountsByFile: counts,
      activeFileLinks: {
        inbound: Array.from(new Set(inbound)),
        outbound: Array.from(new Set(outbound)),
      },
    };
  }, [activeFilePath, edges, files, report]);

  if (files.length === 0) return null;

  const displayedTotal = folderGroups.reduce((acc, [, list]) => acc + Math.min(list.length, 4), 0);
  const hiddenCount = Math.max(0, files.length - displayedTotal);

  return (
    <div
      data-testid="file-constellation-panel"
      className="relative overflow-hidden rounded-xl border border-zinc-200/85 dark:border-[#272D36] bg-white/90 dark:bg-[#0F131C]/92 p-3.5"
    >
      {analyzing && <div className="prism-scan-sweep" aria-hidden="true" />}

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <FolderGit2 className="w-4 h-4 text-indigo-500 dark:text-indigo-300 shrink-0" />
          <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8] truncate">
            Project File Constellation — {sourceLabel || 'Workspace'}
          </span>
        </div>
        <span className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
          {files.length} {files.length === 1 ? 'file' : 'files'} across {folderGroups.length}{' '}
          {folderGroups.length === 1 ? 'directory' : 'directories'}
        </span>
      </div>

      {/* Connected SVG constellation lattice of real directories & uploaded files */}
      <div className="relative z-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {folderGroups.map(([dir, dirFiles], groupIdx) => {
          const visibleFiles = dirFiles.slice(0, 4);
          const overflowFiles = dirFiles.length - visibleFiles.length;

          return (
            <div
              key={dir}
              className="relative rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/75 dark:bg-[#141923]/80 p-2.5"
            >
              {/* Subtle SVG structural link lines connecting folder node to real files */}
              <svg
                aria-hidden="true"
                viewBox="0 0 220 20"
                className="w-full h-3.5 mb-1 overflow-visible pointer-events-none"
                preserveAspectRatio="none"
              >
                <defs>
                  <linearGradient id={`prism-link-${groupIdx}`} x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.65" />
                    <stop offset="50%" stopColor="#8b5cf6" stopOpacity="0.7" />
                    <stop offset="100%" stopColor="#ec4899" stopOpacity="0.45" />
                  </linearGradient>
                </defs>
                <path
                  d="M 8 4 C 68 4, 148 15, 212 15"
                  fill="none"
                  stroke={`url(#prism-link-${groupIdx})`}
                  strokeWidth="1.4"
                />
                <circle cx="8" cy="4" r="2.8" fill="#38bdf8" />
                {analyzing && (
                  <circle cx="110" cy="9.5" r="2.4" fill="#c084fc">
                    <animate
                      attributeName="cx"
                      values="8;212;8"
                      dur="2.4s"
                      repeatCount="indefinite"
                    />
                  </circle>
                )}
              </svg>

              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-mono-dev text-[11px] font-medium text-zinc-700 dark:text-zinc-200 truncate">
                  {dir === 'root' ? '/ (root)' : `/${dir}`}
                </span>
                <span className="text-[10px] text-zinc-500 dark:text-[#9BA4B0] tabular-nums shrink-0">
                  {dirFiles.length}
                </span>
              </div>

              <div className="space-y-1.5">
                {visibleFiles.map((file) => {
                  const visual = getFileTypeVisual(file.name);
                  const findingInfo = findingCountsByFile.get(file.path);
                  const isActive = file.path === activeFilePath;
                  const hasWarning = Boolean(findingInfo?.hasSecurityOrCritical);

                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => onSelectFile(file.path)}
                      className={`prism-workspace-btn w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-left text-[11px] cursor-pointer ${
                        hasWarning
                          ? 'border-rose-500/45 bg-rose-500/[0.08] text-rose-900 dark:text-rose-100'
                          : isActive
                            ? 'border-indigo-500/45 bg-indigo-500/12 text-zinc-950 dark:text-white'
                            : 'border-zinc-200/80 dark:border-[#272D36] bg-white/85 dark:bg-[#171B22] text-zinc-800 dark:text-zinc-200 hover:border-indigo-400/45'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-mono-dev font-semibold border shrink-0 ${visual.pillClass}`}
                        >
                          {visual.badge}
                        </span>
                        <span className="truncate font-mono-dev">{file.name}</span>
                      </span>

                      {findingInfo && findingInfo.total > 0 ? (
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 tabular-nums ${
                            hasWarning
                              ? 'bg-rose-500/20 text-rose-700 dark:text-rose-200'
                              : 'bg-amber-500/20 text-amber-700 dark:text-amber-200'
                          }`}
                        >
                          <ShieldAlert className="w-3 h-3" />
                          <span>{findingInfo.total}</span>
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: visual.accentHex }}
                        />
                      )}
                    </button>
                  );
                })}
                {overflowFiles > 0 && (
                  <p className="text-[10px] text-zinc-500 dark:text-[#9BA4B0] pl-1">
                    +{overflowFiles} more {overflowFiles === 1 ? 'file' : 'files'} in folder
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <p className="relative z-10 mt-2 text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]">
          Showing primary directories ({hiddenCount} additional workspace files remain accessible in File Explorer).
        </p>
      )}

      {/* Real Indexed Import/Dependency Graph Edges */}
      <div className="relative z-10 mt-3 pt-3 border-t border-zinc-200/80 dark:border-[#242A34] space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-700 dark:text-[#D5DCE6]">
            <GitBranch className="w-3.5 h-3.5 text-cyan-500" />
            <span>Repository Dependency Graph ({edges.length} indexed edges)</span>
          </span>
          {activeFilePath && (
            <span className="text-[10.5px] font-mono-dev text-zinc-500 dark:text-[#8E98A8] truncate">
              Focus: {activeFilePath} ({activeFileLinks.outbound.length} imports · {activeFileLinks.inbound.length} dependents)
            </span>
          )}
        </div>
        {edges.length === 0 ? (
          <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8]">
            No local cross-file import edges detected among the imported source files.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-32 overflow-y-auto">
            {edges.slice(0, 18).map((edge, i) => (
              <div
                key={`${edge.fromPath}->${edge.toPath}-${i}`}
                className="flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200/80 dark:border-[#242A34] bg-zinc-50/75 dark:bg-[#141923]/80 text-[10.5px] font-mono-dev min-w-0"
              >
                <button
                  type="button"
                  onClick={() => onSelectFile(edge.fromPath)}
                  title={`Open ${edge.fromPath}`}
                  className="truncate text-cyan-700 dark:text-cyan-300 hover:underline cursor-pointer"
                >
                  {edge.fromPath.split('/').pop()}
                </button>
                <span className="text-zinc-400 shrink-0">→</span>
                <button
                  type="button"
                  onClick={() => onSelectFile(edge.toPath)}
                  title={`Open ${edge.toPath}`}
                  className="truncate text-indigo-700 dark:text-indigo-300 hover:underline cursor-pointer"
                >
                  {edge.toPath.split('/').pop()}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

/* ============================================================================
   Real-State 7-Stage Project Analysis Pipeline
   ============================================================================ */

type StageStatus = 'pending' | 'active' | 'completed' | 'error';

interface PipelineStageItem {
  id: string;
  label: string;
  detail: string;
  status: StageStatus;
}

export interface LiveAgentStreamState {
  activeAgents: CodeAnalyzeStreamAgent[];
  completedAgents: EndgameVisualSession['completedAgents'];
  liveFindings: CodeFinding[];
}

function mapAgentStatusToStage(
  agentKey: 'dependencies' | 'security' | 'performance' | 'quality',
  agentSummary: AgentExecutionSummary | undefined,
  analyzing: boolean,
  hasReport: boolean,
  analysisError: string | null,
  liveStream: LiveAgentStreamState | null | undefined,
  fallbackActiveLabel: string,
  fallbackDoneLabel: string,
): { status: StageStatus; detail: string } {
  if (analysisError && !hasReport) {
    return { status: 'error', detail: 'Halted due to analysis error' };
  }
  if (analyzing) {
    const streamCompleted = liveStream?.completedAgents?.[agentKey];
    if (streamCompleted) {
      if (streamCompleted.status === 'failed') {
        return {
          status: 'error',
          detail: streamCompleted.error || 'Agent execution returned an error',
        };
      }
      const count = streamCompleted.findingsCount ?? 0;
      const ms = streamCompleted.durationMs ? ` · ${streamCompleted.durationMs}ms` : '';
      return {
        status: 'completed',
        detail: `${count} real ${count === 1 ? 'finding' : 'findings'}${ms}`,
      };
    }
    if (liveStream?.activeAgents?.includes(agentKey)) {
      return { status: 'active', detail: fallbackActiveLabel };
    }
    if (agentKey !== 'dependencies') {
      const staticDone = liveStream?.completedAgents?.static;
      if (staticDone && liveStream?.activeAgents?.includes('coordinator')) {
        const count =
          liveStream.liveFindings.filter((f) => f.agent === agentKey).length;
        return {
          status: 'completed',
          detail: `${count} real ${count === 1 ? 'finding' : 'findings'} · Consolidating`,
        };
      }
      if (liveStream?.activeAgents?.includes('static')) {
        return { status: 'active', detail: fallbackActiveLabel };
      }
    }
    return { status: 'active', detail: fallbackActiveLabel };
  }
  if (agentSummary) {
    if (agentSummary.status === 'failed') {
      return {
        status: 'error',
        detail: agentSummary.error || 'Agent execution returned an error',
      };
    }
    return {
      status: 'completed',
      detail:
        agentSummary.note ||
        `${agentSummary.findingsCount ?? 0} findings · ${agentSummary.durationMs}ms`,
    };
  }
  if (hasReport) {
    return { status: 'completed', detail: fallbackDoneLabel };
  }
  return { status: 'pending', detail: 'Waiting for code review run' };
}

interface ProjectAnalysisPipelineProps {
  uploadProgress: UploadProgressState | null;
  fileCount: number;
  analyzing: boolean;
  demoLoading?: boolean;
  report: CodeReviewReport | null;
  analysisError: string | null;
  liveStream?: LiveAgentStreamState | null;
}

export const ProjectAnalysisPipeline: React.FC<ProjectAnalysisPipelineProps> = ({
  uploadProgress,
  fileCount,
  analyzing,
  demoLoading = false,
  report,
  analysisError,
  liveStream = null,
}) => {
  const uploadingActive = Boolean(uploadProgress?.active);
  const uploadPct = uploadProgress?.percent ?? 0;
  const hasReport = Boolean(report);

  const findingsByAgent = useMemo(() => {
    const sourceFindings = report?.findings || liveStream?.liveFindings || [];
    const counts = {
      security: 0,
      performance: 0,
      quality: 0,
      dependencies: 0,
    };
    for (const f of sourceFindings) {
      if (f.agent in counts) {
        counts[f.agent as keyof typeof counts] += 1;
      }
    }
    return counts;
  }, [liveStream?.liveFindings, report?.findings]);

  const stages: PipelineStageItem[] = useMemo(() => {
    const depAgent = report?.agentStatuses?.find((a) => a.agent === 'dependencies');
    const secAgent = report?.agentStatuses?.find((a) => a.agent === 'security');
    const perfAgent = report?.agentStatuses?.find((a) => a.agent === 'performance');
    const qualAgent = report?.agentStatuses?.find((a) => a.agent === 'quality');

    const readingStatus: StageStatus = uploadingActive
      ? uploadPct < 60
        ? 'active'
        : 'completed'
      : fileCount > 0 || demoLoading
        ? 'completed'
        : 'pending';

    const structureStatus: StageStatus = uploadingActive
      ? uploadPct >= 60
        ? 'active'
        : 'pending'
      : demoLoading
        ? 'active'
        : fileCount > 0
          ? 'completed'
          : 'pending';

    const depMapped = mapAgentStatusToStage(
      'dependencies',
      depAgent,
      analyzing,
      hasReport,
      analysisError,
      liveStream,
      'Checking package manifests & dependency advisories...',
      'Dependency graph & advisories inspected',
    );
    const secMapped = mapAgentStatusToStage(
      'security',
      secAgent,
      analyzing,
      hasReport,
      analysisError,
      liveStream,
      'Scanning vulnerabilities, secrets & injection sinks...',
      'Security audit completed',
    );
    const perfMapped = mapAgentStatusToStage(
      'performance',
      perfAgent,
      analyzing,
      hasReport,
      analysisError,
      liveStream,
      'Evaluating complexity, I/O loops & memory paths...',
      'Performance review completed',
    );
    const qualMapped = mapAgentStatusToStage(
      'quality',
      qualAgent,
      analyzing,
      hasReport,
      analysisError,
      liveStream,
      'Checking maintainability, types & edge cases...',
      'Quality verification completed',
    );

    const workspaceReady: { status: StageStatus; detail: string } = analysisError && !hasReport
      ? { status: 'error', detail: analysisError }
      : analyzing
        ? {
            status: 'pending',
            detail:
              (liveStream?.liveFindings?.length || 0) > 0
                ? `${liveStream!.liveFindings.length} real findings streaming...`
                : 'Pending agent consolidation',
          }
        : hasReport && fileCount > 0
          ? {
              status: 'completed',
              detail: `${report!.findings.length} prioritized findings ready in workspace`,
            }
          : fileCount > 0
            ? { status: 'completed', detail: 'Files loaded — ready to edit or run review' }
            : { status: 'pending', detail: 'Awaiting project files' };

    return [
      {
        id: 'reading',
        label: 'Reading project files',
        detail: uploadingActive ? uploadProgress?.label || 'Reading source buffers...' : `${fileCount} source files loaded`,
        status: readingStatus,
      },
      {
        id: 'structure',
        label: 'Understanding project structure',
        detail: demoLoading
          ? 'Loading sample multi-file architecture...'
          : fileCount > 0
            ? 'Folder tree and language grammar mapped'
            : 'Waiting for files',
        status: structureStatus,
      },
      {
        id: 'dependencies',
        label: 'Identifying dependencies',
        ...depMapped,
      },
      {
        id: 'security',
        label: 'Security analysis',
        ...secMapped,
      },
      {
        id: 'performance',
        label: 'Performance analysis',
        ...perfMapped,
      },
      {
        id: 'quality',
        label: 'Code quality analysis',
        ...qualMapped,
      },
      {
        id: 'workspace',
        label: 'Preparing the coding workspace',
        ...workspaceReady,
      },
    ];
  }, [
    analysisError,
    analyzing,
    demoLoading,
    fileCount,
    hasReport,
    liveStream,
    report,
    uploadPct,
    uploadProgress?.label,
    uploadingActive,
  ]);

  const completedCount = stages.filter((s) => s.status === 'completed').length;
  const anyError = stages.some((s) => s.status === 'error');
  const allComplete = hasReport && !analyzing && !anyError;
  const coordinatorRunning = analyzing || Boolean(liveStream?.activeAgents?.includes('coordinator'));
  const totalLiveOrFinal = report ? report.findings.length : liveStream?.liveFindings?.length || 0;

  return (
    <div
      data-testid="project-analysis-pipeline"
      role="status"
      aria-live="polite"
      className={`relative overflow-hidden rounded-xl border p-3.5 transition-colors ${
        anyError
          ? 'border-rose-500/35 bg-rose-500/[0.06]'
          : allComplete
            ? 'border-emerald-500/35 bg-emerald-500/[0.05]'
            : 'border-indigo-500/30 bg-indigo-500/[0.04]'
      }`}
    >
      {(uploadingActive || analyzing || demoLoading) && (
        <div className="prism-scan-sweep" aria-hidden="true" />
      )}

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          {anyError ? (
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
          ) : allComplete ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 prism-confirm-pop" />
          ) : (
            <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
          )}
          <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
            {anyError
              ? 'Analysis encountered an issue'
              : allComplete
                ? 'Workspace analysis complete'
                : analyzing
                  ? 'Multi-agent analysis in progress'
                  : uploadingActive
                    ? 'Importing project files'
                    : 'Project pipeline'}
          </span>
        </div>

        <span className="text-[11px] font-medium text-zinc-600 dark:text-[#9BA4B0] tabular-nums">
          {completedCount} / {stages.length} stages
        </span>
      </div>

      {/* Subtle Coordinator Connection Strip linking active specialist agents */}
      {(analyzing || hasReport) && (
        <div className="relative z-10 mb-2.5 rounded-lg border border-zinc-200/75 dark:border-[#272D36] bg-white/70 dark:bg-[#10141C]/80 px-2.5 py-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-300 shrink-0">
              Coordinator
            </span>
            <svg
              aria-hidden="true"
              viewBox="0 0 120 12"
              className="w-16 sm:w-24 h-3 shrink-0 overflow-visible"
              preserveAspectRatio="none"
            >
              <line
                x1="0"
                y1="6"
                x2="120"
                y2="6"
                stroke={allComplete ? '#34d399' : '#38bdf8'}
                strokeOpacity={coordinatorRunning ? '0.85' : '0.45'}
                strokeWidth="1.5"
                className={coordinatorRunning ? 'prism-coordinator-flow-line' : undefined}
              />
              <circle cx="4" cy="6" r="2.2" fill="#f43f5e" />
              <circle cx="44" cy="6" r="2.2" fill="#38bdf8" />
              <circle cx="84" cy="6" r="2.2" fill="#34d399" />
              <circle cx="116" cy="6" r="2.5" fill="#818cf8" />
            </svg>
            <span className="text-[10.5px] text-zinc-600 dark:text-[#9BA4B0] truncate">
              {allComplete
                ? `Consolidated ${totalLiveOrFinal} real ${totalLiveOrFinal === 1 ? 'finding' : 'findings'}`
                : totalLiveOrFinal > 0
                  ? `Correlating ${totalLiveOrFinal} streamed ${totalLiveOrFinal === 1 ? 'finding' : 'findings'}...`
                  : 'Synchronizing specialist agent pipelines...'}
            </span>
          </div>
          <div className="hidden sm:flex items-center gap-1.5 text-[10px] shrink-0 tabular-nums">
            <span className="px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300">
              Sec {findingsByAgent.security}
            </span>
            <span className="px-1.5 py-0.5 rounded border border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300">
              Perf {findingsByAgent.performance}
            </span>
            <span className="px-1.5 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
              Qual {findingsByAgent.quality}
            </span>
          </div>
        </div>
      )}

      <ol className="relative z-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        {stages.map((stage) => {
          const agentCount =
            stage.id === 'security'
              ? findingsByAgent.security
              : stage.id === 'performance'
                ? findingsByAgent.performance
                : stage.id === 'quality'
                  ? findingsByAgent.quality
                  : stage.id === 'dependencies'
                    ? findingsByAgent.dependencies
                    : 0;

          let agentMotionClass = '';
          let cardTone =
            stage.status === 'error'
              ? 'border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200'
              : stage.status === 'completed'
                ? 'border-emerald-500/30 bg-white/80 dark:bg-[#141A20]/85 text-zinc-900 dark:text-[#F4F6F8]'
                : stage.status === 'active'
                  ? 'border-sky-500/45 bg-sky-500/10 text-sky-900 dark:text-sky-100'
                  : 'border-zinc-200/75 dark:border-[#272D36] bg-white/50 dark:bg-[#111419]/65 text-zinc-500 dark:text-[#9BA4B0]';

          if (stage.id === 'security') {
            if (stage.status === 'active') {
              agentMotionClass = 'prism-agent-security-scan';
              cardTone =
                'border-rose-500/45 bg-gradient-to-r from-rose-500/12 via-cyan-500/10 to-sky-500/12 text-rose-900 dark:text-rose-100';
            } else if (agentCount > 0) {
              agentMotionClass = 'prism-agent-security-alert';
              cardTone =
                'border-rose-500/45 bg-rose-500/[0.08] text-rose-950 dark:text-rose-100';
            }
          } else if (stage.id === 'performance') {
            if (stage.status === 'active') {
              agentMotionClass = 'prism-agent-performance-wave';
              cardTone =
                'border-sky-500/50 bg-sky-500/12 text-sky-950 dark:text-sky-100';
            } else if (agentCount > 0) {
              agentMotionClass = 'prism-agent-performance-alert';
              cardTone =
                'border-sky-500/45 bg-sky-500/[0.08] text-sky-950 dark:text-sky-100';
            }
          } else if (stage.id === 'quality') {
            if (stage.status === 'active') {
              agentMotionClass = 'prism-agent-quality-scan';
              cardTone =
                'border-emerald-500/45 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100';
            } else if (stage.status === 'completed' && agentCount === 0) {
              agentMotionClass = 'prism-agent-quality-clean';
            }
          }

          return (
            <li
              key={stage.id}
              data-stage-id={stage.id}
              data-stage-status={stage.status}
              className={`rounded-lg border px-2.5 py-2 flex items-start gap-2 transition-colors ${cardTone} ${agentMotionClass}`}
            >
              <span className="mt-0.5 shrink-0">
                {stage.status === 'completed' ? (
                  agentCount > 0 && stage.id === 'security' ? (
                    <ShieldAlert className="w-3.5 h-3.5 text-rose-500 prism-confirm-pop" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 prism-confirm-pop" />
                  )
                ) : stage.status === 'active' ? (
                  <Loader2
                    className={`w-3.5 h-3.5 animate-spin ${
                      stage.id === 'security'
                        ? 'text-rose-500'
                        : stage.id === 'quality'
                          ? 'text-emerald-500'
                          : 'text-sky-500'
                    }`}
                  />
                ) : stage.status === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
                ) : (
                  <Circle className="w-3.5 h-3.5 opacity-45" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium leading-tight truncate">
                    {stage.label}
                  </span>
                  {agentCount > 0 && (
                    <span
                      className={`text-[9.5px] font-semibold px-1 rounded tabular-nums shrink-0 ${
                        stage.id === 'security'
                          ? 'bg-rose-500/20 text-rose-700 dark:text-rose-200'
                          : stage.id === 'performance'
                            ? 'bg-sky-500/20 text-sky-700 dark:text-sky-200'
                            : 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-200'
                      }`}
                    >
                      {agentCount}
                    </span>
                  )}
                </span>
                <span className="block text-[10px] opacity-80 mt-0.5 truncate" title={stage.detail}>
                  {stage.detail}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
