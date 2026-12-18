import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  AudioLines,
  Bookmark,
  Code2,
  FolderGit2,
  FolderKanban,
  GitBranch,
  MessageSquare,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type {
  AiWorkspaceMode,
  AuthUser,
  CodeProjectFile,
  CodeReviewReport,
  DashboardSummary,
  GitHubImportMetadata,
} from '../../types/contracts';
import { formatRelativeDate } from '../../services/workspaceService';

interface DashboardViewProps {
  user: AuthUser;
  summary: DashboardSummary | null;
  loading: boolean;
  sourceLabel?: string;
  githubMeta?: GitHubImportMetadata | null;
  codeFiles?: CodeProjectFile[];
  codeReport?: CodeReviewReport | null;
  onStartQuickPrompt: (prompt: string, mode: AiWorkspaceMode) => void;
  onOpenVoiceMode: () => void;
  onOpenConversation: (conversationId: string) => void;
  onOpenProject: (projectId: string) => void;
  onNavigate: (section: 'workspace' | 'projects' | 'history' | 'saved' | 'settings') => void;
}

const QUICK_MODES: Array<{ id: AiWorkspaceMode; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'code', label: 'Code' },
  { id: 'writing', label: 'Writing' },
  { id: 'analyze', label: 'Analyze' },
];

const STARTER_SUGGESTIONS: Array<{ label: string; prompt: string; mode: AiWorkspaceMode }> = [
  {
    label: 'Draft a product spec',
    prompt: 'Draft a concise one-page product specification for a collaborative task app with core user flows and success metrics.',
    mode: 'writing',
  },
  {
    label: 'Review a TypeScript pattern',
    prompt: 'Write a clean, reusable TypeScript retry helper with exponential backoff, cancellation via AbortSignal, and clear types.',
    mode: 'code',
  },
  {
    label: 'Compare technical options',
    prompt: 'Compare Postgres, Redis, and Firestore for storing real-time collaborative notes, focusing on latency, cost, and data modeling.',
    mode: 'analyze',
  },
];

export const DashboardView: React.FC<DashboardViewProps> = ({
  user,
  summary,
  loading,
  sourceLabel = '',
  githubMeta = null,
  codeFiles = [],
  codeReport = null,
  onStartQuickPrompt,
  onOpenVoiceMode,
  onOpenConversation,
  onOpenProject,
  onNavigate,
}) => {
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickMode, setQuickMode] = useState<AiWorkspaceMode>('general');

  const codebaseTelemetry = useMemo(() => {
    const folders = new Set<string>();
    const langMap = new Map<string, number>();
    for (const file of codeFiles) {
      if (file.path.includes('/')) {
        folders.add(file.path.slice(0, file.path.lastIndexOf('/')));
      }
      const lang = (file.language || 'text').trim() || 'text';
      langMap.set(lang, (langMap.get(lang) || 0) + 1);
    }
    const languages = Array.from(langMap.entries())
      .map(([language, count]) => ({ language, count }))
      .sort((a, b) => b.count - a.count);
    return {
      fileCount: codeFiles.length,
      folderCount: folders.size,
      languages,
    };
  }, [codeFiles]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickPrompt.trim();
    if (!trimmed) return;
    onStartQuickPrompt(trimmed, quickMode);
    setQuickPrompt('');
  };

  const firstName = user.name.trim().split(/\s+/)[0] || 'there';
  const counts = summary?.counts || {
    projects: 0,
    conversations: 0,
    messages: 0,
    savedItems: 0,
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-8">
      {/* Header + Quick Prompt Bar */}
      <section className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl sm:text-[1.75rem] font-semibold tracking-tight text-zinc-950 dark:text-white">
              {user.isGuest ? 'Welcome to PRISM AI' : `Welcome back, ${firstName}`}
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Ask a question, start a voice chat, or pick up where you left off.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={onOpenVoiceMode}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-full bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
            >
              <AudioLines className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Voice Chat</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('projects')}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-full border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#2a2a2a] hover:bg-zinc-100 dark:hover:bg-white/[0.1] text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New Project</span>
            </button>
          </div>
        </div>

        {/* Direct Prompt Composer */}
        <form
          onSubmit={handleSubmit}
          className="rounded-3xl border border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-[#2a2a2a] p-4 shadow-sm"
        >
          <div className="flex items-center gap-1 mb-2.5 overflow-x-auto">
            {QUICK_MODES.map((m) => {
              const active = quickMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setQuickMode(m.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-end gap-2.5">
            <textarea
              rows={2}
              value={quickPrompt}
              onChange={(e) => setQuickPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              placeholder="Ask PRISM AI anything — write code, analyze notes, draft ideas..."
              className="w-full resize-none bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none py-1.5"
            />
            <button
              type="submit"
              disabled={!quickPrompt.trim()}
              aria-label="Send prompt"
              className="shrink-0 inline-flex items-center justify-center gap-1.5 px-4 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Ask</span>
            </button>
          </div>

          <div className="mt-3 pt-3 border-t border-zinc-100 dark:border-white/[0.06] flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mr-1">
              Try:
            </span>
            {STARTER_SUGGESTIONS.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onStartQuickPrompt(item.prompt, item.mode)}
                className="text-xs px-2.5 py-1 rounded-md border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.02] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </div>
        </form>
      </section>

      {/* Workspace Summary Metrics */}
      <section aria-label="Workspace overview">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <MetricCard
            label="Conversations"
            value={counts.conversations}
            loading={loading}
            onClick={() => onNavigate('history')}
          />
          <MetricCard
            label="Messages"
            value={counts.messages}
            loading={loading}
            onClick={() => onNavigate('workspace')}
          />
          <MetricCard
            label="Projects"
            value={counts.projects}
            loading={loading}
            onClick={() => onNavigate('projects')}
          />
          <MetricCard
            label="Saved Items"
            value={counts.savedItems}
            loading={loading}
            onClick={() => onNavigate('saved')}
          />
        </div>
      </section>

      {/* Active Repository & Codebase Overview */}
      <section
        aria-label="Active repository and codebase overview"
        data-testid="dashboard-repository-overview"
        className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl border border-sky-500/25 bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400 shrink-0">
              {githubMeta ? (
                <FolderGit2 className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Code2 className="w-4 h-4" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {codebaseTelemetry.fileCount > 0
                    ? sourceLabel || (githubMeta ? `${githubMeta.owner}/${githubMeta.repo}` : 'Active Codebase')
                    : 'No Active Repository Loaded'}
                </h2>
                {githubMeta?.branch && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-white/[0.04] text-[11px] font-mono-dev text-zinc-700 dark:text-zinc-300">
                    <GitBranch className="w-3 h-3 text-sky-500" aria-hidden="true" />
                    <span>{githubMeta.branch}</span>
                    {githubMeta.pullNumber ? ` · PR #${githubMeta.pullNumber}` : ''}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                {codebaseTelemetry.fileCount > 0
                  ? `${codebaseTelemetry.fileCount} source ${codebaseTelemetry.fileCount === 1 ? 'file' : 'files'} across ${codebaseTelemetry.folderCount} ${codebaseTelemetry.folderCount === 1 ? 'folder' : 'folders'}${
                      codeReport?.analyzedAt
                        ? ` · Last review ${formatRelativeDate(codeReport.analyzedAt)}`
                        : ' · Ready for multi-agent review'
                    }`
                  : 'Import a GitHub repository, upload a ZIP/folder, or load the vulnerable demo project in Workspace.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('workspace')}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold transition-colors cursor-pointer shrink-0 self-start sm:self-auto"
          >
            <span>{codebaseTelemetry.fileCount > 0 ? 'Open Code Workspace' : 'Go to Workspace'}</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        {codebaseTelemetry.fileCount > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-zinc-100 dark:border-white/[0.06]">
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
                Detected Languages
              </p>
              <div className="flex flex-wrap gap-1.5">
                {codebaseTelemetry.languages.slice(0, 6).map((item) => (
                  <span
                    key={item.language}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03] text-xs text-zinc-800 dark:text-zinc-200 tabular-nums"
                  >
                    <span className="capitalize font-medium">{item.language}</span>
                    <span className="text-zinc-400 dark:text-zinc-500">·</span>
                    <span className="font-mono-dev text-[11px]">{item.count}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
                Latest Multi-Agent Findings
              </p>
              {codeReport ? (
                <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                  <span className="inline-flex items-center gap-1 font-semibold text-zinc-900 dark:text-zinc-100">
                    <ShieldAlert className="w-3.5 h-3.5 text-sky-500" aria-hidden="true" />
                    <span>
                      {codeReport.summaryCounts.critical +
                        codeReport.summaryCounts.high +
                        codeReport.summaryCounts.medium +
                        codeReport.summaryCounts.low}{' '}
                      Total
                    </span>
                  </span>
                  <span className="px-2 py-0.5 rounded border border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300 font-medium">
                    {codeReport.summaryCounts.critical} Critical
                  </span>
                  <span className="px-2 py-0.5 rounded border border-orange-500/25 bg-orange-500/10 text-orange-700 dark:text-orange-300 font-medium">
                    {codeReport.summaryCounts.high} High
                  </span>
                  <span className="px-2 py-0.5 rounded border border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium">
                    {codeReport.summaryCounts.medium} Medium
                  </span>
                  <span className="px-2 py-0.5 rounded border border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300 font-medium">
                    {codeReport.summaryCounts.low} Low
                  </span>
                </div>
              ) : (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  No scan completed yet for this file set. Open Workspace and click Run Review.
                </p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Recent Conversations & Projects */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Recent Conversations */}
        <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-white/[0.06] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Recent Conversations
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer"
            >
              View all
            </button>
          </div>

          {loading ? (
            <div className="p-5 space-y-3">
              <div className="h-10 rounded-lg bg-zinc-100 dark:bg-white/[0.04] animate-pulse" />
              <div className="h-10 rounded-lg bg-zinc-100 dark:bg-white/[0.04] animate-pulse" />
            </div>
          ) : summary && summary.recentConversations.length > 0 ? (
            <div className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
              {summary.recentConversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => onOpenConversation(conv.id)}
                  className="w-full px-5 py-3.5 text-left hover:bg-zinc-50 dark:hover:bg-white/[0.03] transition-colors flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {conv.title}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                      {conv.messages.length} {conv.messages.length === 1 ? 'message' : 'messages'} ·{' '}
                      {formatRelativeDate(conv.updatedAt)}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : (
            <div className="px-5 py-8 text-center">
              <Sparkles className="w-5 h-5 text-zinc-400 mx-auto mb-2" aria-hidden="true" />
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                No conversations yet
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Send your first prompt above to start a thread.
              </p>
            </div>
          )}
        </div>

        {/* Projects & Saved Items */}
        <div className="space-y-5">
          <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-white/[0.06] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderKanban className="w-4 h-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Projects
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('projects')}
                className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer"
              >
                Manage
              </button>
            </div>

            {loading ? (
              <div className="p-5">
                <div className="h-10 rounded-lg bg-zinc-100 dark:bg-white/[0.04] animate-pulse" />
              </div>
            ) : summary && summary.recentProjects.length > 0 ? (
              <div className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {summary.recentProjects.map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => onOpenProject(project.id)}
                    className="w-full px-5 py-3.5 text-left hover:bg-zinc-50 dark:hover:bg-white/[0.03] transition-colors flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {project.name}
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                        {project.description || 'Workspace context & notes'}
                      </p>
                    </div>
                    <span className="text-[11px] text-zinc-400 shrink-0 tabular-nums">
                      {formatRelativeDate(project.updatedAt)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-5 py-6 text-center">
                <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  Create a project for shared context
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Attach project notes to your AI chats for more relevant answers.
                </p>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-100 dark:border-white/[0.06] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bookmark className="w-4 h-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Saved Responses
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('saved')}
                className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer"
              >
                Open library
              </button>
            </div>

            {summary && summary.recentSaved.length > 0 ? (
              <div className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {summary.recentSaved.slice(0, 3).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate('saved')}
                    className="w-full px-5 py-3 text-left hover:bg-zinc-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                  >
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      {item.content.slice(0, 96)}
                    </p>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-5 py-5 text-center">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Bookmark any AI reply inside the workspace to keep it here.
                </p>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};

const MetricCard: React.FC<{
  label: string;
  value: number;
  loading: boolean;
  onClick: () => void;
}> = ({ label, value, loading, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="text-left rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] hover:border-zinc-300 dark:hover:border-white/[0.16] px-4 py-4 transition-colors cursor-pointer"
  >
    <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</p>
    <p className="mt-1.5 text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white tabular-nums">
      {loading ? '—' : value}
    </p>
  </button>
);
