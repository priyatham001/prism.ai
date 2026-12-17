import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Bookmark,
  Brain,
  Check,
  ChevronDown,
  Download,
  FolderKanban,
  History,
  LayoutGrid,
  Loader2,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldCheck,
  SquarePen,
  Sun,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AiConversation,
  AiSpeedMode,
  AiWorkspaceMode,
  AuthUser,
  DashboardSummary,
  ImportedWorkspaceDetail,
  PrismProject,
  ReviewReport,
  SavedItem,
} from '../../types/contracts';
import { useTheme } from '../../contexts/ThemeContext';
import { continueAsGuest } from '../../auth/authClient';
import {
  WorkspaceApiError,
  deleteConversation,
  fetchConversations,
  fetchDashboardSummary,
  fetchProjects,
  fetchSavedItems,
  fetchSettings,
  updateSettings,
} from '../../services/workspaceService';
import { runMultiAgentReview } from '../../services/reviewService';
import { PrismLogoMark } from '../../components/auth/ProviderIcons';
import { DashboardView } from '../dashboard/DashboardView';
import { AiWorkspaceView } from '../workspace/AiWorkspaceView';
import { ProjectsView } from '../projects/ProjectsView';
import { HistoryView } from '../history/HistoryView';
import { SettingsView } from '../settings/SettingsView';

const CodeReviewDashboard = lazy(() =>
  import('../review/CodeReviewDashboard').then((m) => ({ default: m.CodeReviewDashboard })),
);

const PlusImportModal = lazy(() =>
  import('../workspace/PlusImportModal').then((m) => ({ default: m.PlusImportModal })),
);

type ActiveTab = 'home' | 'workspace' | 'review' | 'projects' | 'history' | 'saved' | 'settings';

interface PrismAppShellProps {
  user: AuthUser;
  signingOut: boolean;
  onUserUpdated: (user: AuthUser) => void;
  onSignOut: () => void;
  onSwitchToAccountAuth: () => void;
}

function groupConversationsByRecency(conversations: AiConversation[]): Array<{
  label: string;
  items: AiConversation[];
}> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const today: AiConversation[] = [];
  const yesterday: AiConversation[] = [];
  const week: AiConversation[] = [];
  const older: AiConversation[] = [];

  for (const conv of conversations) {
    const ts = Date.parse(conv.updatedAt || conv.createdAt) || 0;
    if (ts >= startOfToday) today.push(conv);
    else if (ts >= startOfYesterday) yesterday.push(conv);
    else if (ts >= startOfWeek) week.push(conv);
    else older.push(conv);
  }

  return [
    { label: 'Today', items: today },
    { label: 'Yesterday', items: yesterday },
    { label: 'Previous 7 Days', items: week },
    { label: 'Older', items: older },
  ].filter((g) => g.items.length > 0);
}

const SECTION_TITLES: Record<ActiveTab, string> = {
  workspace: 'PRISM AI',
  review: 'Multi-Agent Code Review',
  home: 'Overview',
  projects: 'Projects',
  history: 'History',
  saved: 'Saved Items',
  settings: 'Settings',
};

export const PrismAppShell: React.FC<PrismAppShellProps> = ({
  user,
  signingOut,
  onUserUpdated,
  onSignOut,
  onSwitchToAccountAuth,
}) => {
  const { theme, setTheme, toggleTheme } = useTheme();
  // Land straight into the ChatGPT-style AI chat workspace
  const [activeTab, setActiveTab] = useState<ActiveTab>('workspace');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [projects, setProjects] = useState<PrismProject[]>([]);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [savedItems, setSavedItems] = useState<SavedItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeImport, setActiveImport] = useState<ImportedWorkspaceDetail | null>(null);
  const [selectedImportPaths, setSelectedImportPaths] = useState<string[]>([]);
  const [activeReviewReport, setActiveReviewReport] = useState<ReviewReport | null>(null);
  const [reviewImportModalOpen, setReviewImportModalOpen] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectViewFocusId, setProjectViewFocusId] = useState<string | null>(null);
  const [speed, setSpeed] = useState<AiSpeedMode>('fast');
  const [mode, setMode] = useState<AiWorkspaceMode>('general');
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [pendingQuickPrompt, setPendingQuickPrompt] = useState<{
    prompt: string;
    mode: AiWorkspaceMode;
  } | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [restoringSession, setRestoringSession] = useState(false);

  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const guestRecoveryAttemptedRef = useRef(false);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [sum, proj, convs, saved, settings] = await Promise.all([
        fetchDashboardSummary(),
        fetchProjects(),
        fetchConversations(),
        fetchSavedItems(),
        fetchSettings(),
      ]);
      setSessionError(null);
      setSummary(sum);
      setProjects(proj);
      setConversations(convs);
      setSavedItems(saved);
      if (settings.preferences.theme === 'light' || settings.preferences.theme === 'dark') {
        setTheme(settings.preferences.theme);
      }
    } catch (err) {
      if (err instanceof WorkspaceApiError && err.status === 401) {
        if (user.isGuest && !guestRecoveryAttemptedRef.current) {
          guestRecoveryAttemptedRef.current = true;
          const recovered = await continueAsGuest().catch(() => null);
          if (recovered?.ok && recovered.user) {
            onUserUpdated(recovered.user);
            setSessionError(null);
            return;
          }
        }
        setSessionError(
          user.isGuest
            ? 'Your guest session expired or session cookies were cleared.'
            : 'Your session expired. Restore a guest session or sign in again.',
        );
      } else {
        setSessionError(
          err instanceof Error
            ? err.message
            : 'Unable to sync workspace data. Check your connection and retry.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [onUserUpdated, setTheme, user.isGuest]);

  const handleRestoreGuestSession = async () => {
    if (restoringSession) return;
    setRestoringSession(true);
    try {
      const res = await continueAsGuest();
      if (res.ok && res.user) {
        guestRecoveryAttemptedRef.current = false;
        setSessionError(null);
        onUserUpdated(res.user);
        await loadWorkspaceData();
      } else {
        setSessionError(res.error || 'Unable to restore guest session right now.');
      }
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Unable to reach authentication server.',
      );
    } finally {
      setRestoringSession(false);
    }
  };

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [modelMenuOpen]);

  const refreshSummaryAndLists = useCallback(() => {
    void Promise.all([
      fetchDashboardSummary(),
      fetchProjects(),
      fetchConversations(),
      fetchSavedItems(),
    ])
      .then(([sum, proj, convs, saved]) => {
        setSummary(sum);
        setProjects(proj);
        setConversations(convs);
        setSavedItems(saved);
      })
      .catch(() => {
        // Non-fatal background sync
      });
  }, []);

  const handleToggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    toggleTheme();
    void updateSettings({ theme: next }).catch(() => {});
  };

  const handleStartNewChat = () => {
    setActiveConversationId(null);
    setActiveTab('workspace');
    setMobileNavOpen(false);
  };

  const handleOpenVoiceMode = () => {
    setActiveTab('workspace');
    setMobileNavOpen(false);
    setVoiceModalOpen(true);
  };

  const handleQuickPrompt = (prompt: string, nextMode: AiWorkspaceMode) => {
    setActiveConversationId(null);
    setPendingQuickPrompt({ prompt, mode: nextMode });
    setActiveTab('workspace');
  };

  const handleOpenConversation = (conversationId: string) => {
    const target = conversations.find((c) => c.id === conversationId);
    setActiveConversationId(conversationId);
    if (target?.projectId) {
      setSelectedProjectId(target.projectId);
    }
    setActiveTab('workspace');
    setMobileNavOpen(false);
  };

  const handleOpenProjectInWorkspace = (projectId: string) => {
    setSelectedProjectId(projectId);
    setActiveConversationId(null);
    setActiveTab('workspace');
    setMobileNavOpen(false);
  };

  const handleOpenProjectDetails = (projectId: string) => {
    setProjectViewFocusId(projectId);
    setActiveTab('projects');
  };

  const handleConversationUpdated = (updated: AiConversation) => {
    setConversations((prev) => {
      const rest = prev.filter((c) => c.id !== updated.id);
      return [updated, ...rest];
    });
  };

  const handleConversationDeleted = (conversationId: string) => {
    setConversations((prev) => prev.filter((c) => c.id !== conversationId));
    if (activeConversationId === conversationId) {
      setActiveConversationId(null);
    }
  };

  const handleSidebarDeleteChat = async (convId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await deleteConversation(convId);
      handleConversationDeleted(convId);
      refreshSummaryAndLists();
    } catch {
      // ignore transient error
    }
  };

  const handleSavedDeleted = (itemId: string) => {
    setSavedItems((prev) => prev.filter((s) => s.id !== itemId));
  };

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) || null;

  const handleExportActiveConversation = () => {
    if (!activeConversation) return;
    const lines = [
      `# ${activeConversation.title}`,
      '',
      ...activeConversation.messages.flatMap((m) => [
        `## ${m.role === 'user' ? 'You' : 'PRISM AI'}`,
        '',
        m.content,
        '',
      ]),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeFile = activeConversation.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    a.download = `${safeFile || 'prism-chat'}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filteredConversations = useMemo(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, chatSearchQuery]);

  const groupedConversations = useMemo(
    () => groupConversationsByRecency(filteredConversations),
    [filteredConversations],
  );

  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#f9f9f9] dark:bg-[#171717] border-r border-zinc-200/75 dark:border-white/[0.06] select-none">
      {/* Top Row: Brand + Collapse + New Chat (ChatGPT layout) */}
      <div className="h-14 px-3 flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={handleStartNewChat}
          className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-zinc-200/60 dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
        >
          <PrismLogoMark className="w-5 h-5 shrink-0" />
          <span className="font-display text-[13px] font-semibold tracking-[0.14em] text-zinc-950 dark:text-white">
            PRISM AI
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={handleStartNewChat}
            title="New chat"
            aria-label="New chat"
            className="p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <SquarePen className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            title="Close sidebar"
            aria-label="Close sidebar"
            className="hidden lg:flex p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
            className="lg:hidden p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Primary ChatGPT-style Quick Actions */}
      <div className="px-2 pb-2 space-y-0.5 shrink-0">
        <button
          type="button"
          onClick={handleStartNewChat}
          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
            activeTab === 'workspace' && !activeConversationId
              ? 'bg-zinc-200/75 dark:bg-white/[0.09] text-zinc-950 dark:text-white'
              : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/55 dark:hover:bg-white/[0.06]'
          }`}
        >
          <SquarePen className="w-4 h-4 shrink-0" />
          <span>New chat</span>
        </button>

        <button
          type="button"
          onClick={() => setChatSearchOpen((prev) => !prev)}
          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/55 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <Search className="w-4 h-4 shrink-0" />
          <span>Search chats</span>
        </button>

        {chatSearchOpen && (
          <div className="px-1 py-1">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#242424] border border-zinc-200 dark:border-white/[0.1]">
              <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <input
                type="text"
                value={chatSearchQuery}
                onChange={(e) => setChatSearchQuery(e.target.value)}
                placeholder="Filter chats..."
                autoFocus
                className="w-full bg-transparent text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
              />
              {chatSearchQuery && (
                <button
                  type="button"
                  onClick={() => setChatSearchQuery('')}
                  aria-label="Clear filter"
                  className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={handleOpenVoiceMode}
          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/55 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <AudioLines className="w-4 h-4 shrink-0" />
          <span>Voice mode</span>
        </button>

        <div className="pt-1.5 mt-1.5 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-0.5">
          {(
            [
              { id: 'review', label: 'Code Review', Icon: ShieldCheck },
              { id: 'projects', label: 'Projects', Icon: FolderKanban },
              { id: 'home', label: 'Overview', Icon: LayoutGrid },
              { id: 'saved', label: 'Saved', Icon: Bookmark },
              { id: 'history', label: 'History', Icon: History },
              { id: 'settings', label: 'Settings', Icon: Settings },
            ] as Array<{ id: ActiveTab; label: string; Icon: React.FC<{ className?: string }> }>
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveTab(id);
                  setMobileNavOpen(false);
                }}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-zinc-200/75 dark:bg-white/[0.09] text-zinc-950 dark:text-white'
                    : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/55 dark:hover:bg-white/[0.06] hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Recent Chats (ChatGPT chronological sections) */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-4">
        {groupedConversations.length === 0 ? (
          <p className="px-3 py-4 text-xs text-zinc-400 dark:text-zinc-500">
            {chatSearchQuery.trim() ? 'No matching chats' : 'Your chats will appear here'}
          </p>
        ) : (
          groupedConversations.map((group) => (
            <div key={group.label}>
              <p className="px-2.5 pb-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                {group.label}
              </p>
              <div className="space-y-0.5">
                {group.items.map((conv) => {
                  const selected =
                    activeTab === 'workspace' && conv.id === activeConversationId;
                  return (
                    <div
                      key={conv.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleOpenConversation(conv.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleOpenConversation(conv.id);
                        }
                      }}
                      className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-[13px] transition-colors cursor-pointer ${
                        selected
                          ? 'bg-zinc-200/80 dark:bg-white/[0.1] text-zinc-950 dark:text-white font-medium'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/50 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="truncate flex-1">{conv.title}</span>
                      <button
                        type="button"
                        onClick={(e) => handleSidebarDeleteChat(conv.id, e)}
                        aria-label={`Delete ${conv.title}`}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-md text-zinc-400 hover:text-rose-500 transition-opacity cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Bottom Profile Footer */}
      <div className="p-2.5 border-t border-zinc-200/75 dark:border-white/[0.06] space-y-2 shrink-0">
        {user.isGuest && (
          <button
            type="button"
            onClick={onSwitchToAccountAuth}
            className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-white/[0.04] hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer text-center"
          >
            Sign in to save account
          </button>
        )}

        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl hover:bg-zinc-200/50 dark:hover:bg-white/[0.05] transition-colors">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-semibold flex items-center justify-center shrink-0">
              {initials || 'G'}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                {user.name}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                {user.isGuest ? 'Guest session' : user.email}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            title="Sign Out"
            aria-label="Sign Out"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.09] transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-[100dvh] w-full bg-white dark:bg-[#212121] text-zinc-900 dark:text-zinc-100 flex">
      {/* Desktop Collapsible Sidebar */}
      {sidebarOpen && (
        <aside className="hidden lg:block w-[260px] shrink-0 h-[100dvh] sticky top-0">
          {sidebarContent}
        </aside>
      )}

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-[272px] max-w-[84vw] h-full">{sidebarContent}</div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Minimal ChatGPT Top Bar */}
        <header className="h-14 sticky top-0 z-30 px-3 sm:px-5 bg-white/90 dark:bg-[#212121]/90 backdrop-blur-md flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.07] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            {!sidebarOpen && (
              <>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  title="Open sidebar"
                  aria-label="Open sidebar"
                  className="hidden lg:flex p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
                >
                  <PanelLeftOpen className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleStartNewChat}
                  title="New chat"
                  aria-label="New chat"
                  className="hidden lg:flex p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
                >
                  <SquarePen className="w-4 h-4" />
                </button>
              </>
            )}

            {activeTab === 'workspace' ? (
              /* ChatGPT-style Model & Speed Selector */
              <div className="relative" ref={modelMenuRef}>
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.07] text-[15px] font-semibold text-zinc-900 dark:text-zinc-100 transition-colors cursor-pointer"
                >
                  <span>PRISM AI</span>
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    {speed === 'fast' ? 'Fast' : 'Deep'}
                  </span>
                  <ChevronDown className="w-4 h-4 text-zinc-400" />
                </button>

                {modelMenuOpen && (
                  <div className="absolute left-0 top-11 z-40 w-72 rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#2a2a2e] shadow-xl p-1.5 space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSpeed('fast');
                        setModelMenuOpen(false);
                      }}
                      className="w-full flex items-start justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-start gap-2.5">
                        <Zap className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                        <div>
                          <p className="text-xs font-semibold text-zinc-900 dark:text-white">
                            PRISM Fast
                          </p>
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                            Instant streaming Gemini responses for everyday tasks
                          </p>
                        </div>
                      </div>
                      {speed === 'fast' && (
                        <Check className="w-4 h-4 text-zinc-900 dark:text-white shrink-0 mt-0.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSpeed('deep');
                        setModelMenuOpen(false);
                      }}
                      className="w-full flex items-start justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-start gap-2.5">
                        <Brain className="w-4 h-4 text-sky-500 mt-0.5 shrink-0" />
                        <div>
                          <p className="text-xs font-semibold text-zinc-900 dark:text-white">
                            PRISM Deep
                          </p>
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                            Deeper multi-step reasoning with live thinking notes
                          </p>
                        </div>
                      </div>
                      {speed === 'deep' && (
                        <Check className="w-4 h-4 text-zinc-900 dark:text-white shrink-0 mt-0.5" />
                      )}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <span className="px-2 text-[15px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {SECTION_TITLES[activeTab]}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {activeTab === 'workspace' && activeConversation && (
              <button
                type="button"
                onClick={handleExportActiveConversation}
                title="Export chat as Markdown"
                aria-label="Export chat as Markdown"
                className="p-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleOpenVoiceMode}
              title="Open Voice Conversation"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
            >
              <AudioLines className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Voice</span>
            </button>

            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Recoverable session/network banner (never silently redirects away from workspace) */}
        {sessionError && (
          <div
            role="alert"
            className="mx-3 sm:mx-5 mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{sessionError}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleRestoreGuestSession}
                disabled={restoringSession}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {restoringSession ? 'Restoring...' : 'Resume Guest Session'}
              </button>
              <button
                type="button"
                onClick={onSwitchToAccountAuth}
                className="px-3 py-1.5 rounded-lg border border-current/25 font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                Sign In
              </button>
            </div>
          </div>
        )}

        {/* Active View */}
        <main className="flex-1 min-w-0 overflow-x-hidden">
          {activeTab === 'workspace' && (
            <AiWorkspaceView
              user={user}
              conversations={conversations}
              projects={projects}
              activeConversationId={activeConversationId}
              selectedProjectId={selectedProjectId}
              speed={speed}
              mode={mode}
              voiceModalOpen={voiceModalOpen}
              pendingQuickPrompt={pendingQuickPrompt}
              onModeChange={setMode}
              onSpeedChange={setSpeed}
              onVoiceModalChange={setVoiceModalOpen}
              onClearPendingQuickPrompt={() => setPendingQuickPrompt(null)}
              onSelectConversation={setActiveConversationId}
              onSelectProject={setSelectedProjectId}
              onWorkspaceMutated={refreshSummaryAndLists}
              onConversationUpdated={handleConversationUpdated}
              activeImport={activeImport}
              selectedImportPaths={selectedImportPaths}
              onSetImportContext={(detail, paths) => {
                setActiveImport(detail);
                setSelectedImportPaths(paths);
              }}
              onRunCodeReviewForImport={async (detail, paths) => {
                setActiveImport(detail);
                setSelectedImportPaths(paths);
                setActiveTab('review');
                try {
                  const res = await runMultiAgentReview({
                    importId: detail.id,
                    selectedPaths: paths.length ? paths : undefined,
                  });
                  setActiveReviewReport(res.report);
                } catch {
                  // CodeReviewDashboard will display any error or allow manual re-run
                }
              }}
            />
          )}

          {activeTab === 'review' && (
            <Suspense
              fallback={
                <div className="py-16 flex items-center justify-center gap-2 text-xs text-zinc-500">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Loading Code Review Dashboard...</span>
                </div>
              }
            >
              <CodeReviewDashboard
                initialImport={activeImport}
                initialReport={activeReviewReport}
                onOpenImporter={() => setReviewImportModalOpen(true)}
                onAskAiAboutImport={(detail, prefill) => {
                  setActiveImport(detail);
                  setSelectedImportPaths(detail.files.map((f) => f.path));
                  if (prefill) {
                    setPendingQuickPrompt({ prompt: prefill, mode: 'analyze' });
                  }
                  setActiveTab('workspace');
                }}
              />
            </Suspense>
          )}

          {activeTab === 'home' && (
            <DashboardView
              user={user}
              summary={summary}
              loading={loading}
              onStartQuickPrompt={handleQuickPrompt}
              onOpenVoiceMode={handleOpenVoiceMode}
              onOpenConversation={handleOpenConversation}
              onOpenProject={handleOpenProjectDetails}
              onNavigate={(section) => setActiveTab(section)}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsView
              projects={projects}
              initialProjectId={projectViewFocusId}
              onProjectsChange={setProjects}
              onOpenInWorkspace={handleOpenProjectInWorkspace}
              onWorkspaceMutated={refreshSummaryAndLists}
            />
          )}

          {activeTab === 'history' && (
            <HistoryView
              mode="history"
              conversations={conversations}
              savedItems={savedItems}
              onOpenConversation={handleOpenConversation}
              onConversationDeleted={handleConversationDeleted}
              onSavedDeleted={handleSavedDeleted}
              onWorkspaceMutated={refreshSummaryAndLists}
            />
          )}

          {activeTab === 'saved' && (
            <HistoryView
              mode="saved"
              conversations={conversations}
              savedItems={savedItems}
              onOpenConversation={handleOpenConversation}
              onConversationDeleted={handleConversationDeleted}
              onSavedDeleted={handleSavedDeleted}
              onWorkspaceMutated={refreshSummaryAndLists}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              user={user}
              signingOut={signingOut}
              onUserUpdated={onUserUpdated}
              onHistoryCleared={() => {
                setConversations([]);
                setActiveConversationId(null);
                refreshSummaryAndLists();
              }}
              onSignOut={onSignOut}
              onSwitchToAccountAuth={onSwitchToAccountAuth}
            />
          )}
        </main>
      </div>
      {reviewImportModalOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
              <Loader2 className="w-6 h-6 animate-spin text-white" />
            </div>
          }
        >
          <PlusImportModal
            open={reviewImportModalOpen}
            initialTab="github"
            onClose={() => setReviewImportModalOpen(false)}
            onAttachToChat={(detail, paths) => {
              setActiveImport(detail);
              setSelectedImportPaths(paths);
              setActiveTab('workspace');
            }}
            onRunCodeReview={async (detail, paths) => {
              setActiveImport(detail);
              setSelectedImportPaths(paths);
              setActiveTab('review');
              try {
                const res = await runMultiAgentReview({
                  importId: detail.id,
                  selectedPaths: paths.length ? paths : undefined,
                });
                setActiveReviewReport(res.report);
              } catch {
                // CodeReviewDashboard shows clean state & controls
              }
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
