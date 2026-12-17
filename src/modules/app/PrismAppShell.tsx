import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Archive,
  AudioLines,
  BarChart3,
  Bookmark,
  Brain,
  Bug,
  Check,
  CheckSquare,
  ChevronDown,
  Code2,
  Cpu,
  Download,
  FileCode2,
  FileText,
  FolderGit2,
  FolderKanban,
  FolderTree,
  GitBranch,
  GitPullRequest,
  HelpCircle,
  History,
  LayoutGrid,
  Loader2,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type {
  AiConversation,
  AiProviderDescriptor,
  AiSpeedMode,
  AiWorkspaceMode,
  AuthUser,
  CodeFinding,
  CodeFindingAgent,
  CodeFixItemState,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewHistoryEntry,
  CodeReviewReport,
  DashboardSummary,
  ImportedWorkspaceDetail,
  GitHubConnectionStatus,
  GitHubImportMetadata,
  GroqSettingsPublic,
  ManagedAiProviderId,
  ManagedProviderPublic,
  MultiFilePatchItem,
  PrismProject,
  ProviderExecutionMode,
  RepairBatchProgress,
  ReviewReport,
  SavedItem,
  TeamAuditLogRecord,
  TeamMemberIdentity,
  TeamTaskRecord,
} from '../../types/contracts';
import { useTheme } from '../../contexts/ThemeContext';
import { continueAsGuest } from '../../auth/authClient';
import {
  WorkspaceApiError,
  deleteCodeReview,
  deleteConversation,
  fetchAdminProviders,
  fetchAiProviders,
  fetchCodeReviews,
  fetchConversations,
  fetchDashboardSummary,
  fetchDemoCodeFiles,
  fetchGroqSettings,
  fetchProjects,
  fetchSavedItems,
  fetchSettings,
  fetchTeamAuditLogs,
  fetchTeamMe,
  fetchTeamTasks,
  importGitHubRepository,
  parseCodeDiff,
  publishGitHubPrReview,
  requestCodeFix,
  runCodeAnalysis,
  testAdminProvider,
  updateAdminProvider,
  updateSettings,
} from '../../services/workspaceService';
import {
  getGitHubStatus,
  runMultiAgentReview,
  saveWorkspaceFiles,
} from '../../services/reviewService';
import { FileExplorerTree } from '../studio/FileExplorerTree';
import { GitSyncDrawer } from '../studio/GitSyncDrawer';
import { PrismLogoMark } from '../../components/auth/ProviderIcons';
import { DashboardView } from '../dashboard/DashboardView';
import { AiWorkspaceView, StudioSharedContext } from '../workspace/AiWorkspaceView';
import { ProjectsView } from '../projects/ProjectsView';
import { HistoryView } from '../history/HistoryView';
import { SettingsView } from '../settings/SettingsView';
import { TeamDocsView } from '../team/TeamDocsView';
import { PromptArchiveView } from '../team/PromptArchiveView';
import { CodeEditorPane, ImportMenuAction } from '../studio/CodeEditorPane';
import {
  AnalysisHistoryView,
  HelpModal,
  RepositoryHubView,
} from '../studio/WorkspaceSubViews';
import {
  ImportDiffModal,
  ImportGitHubModal,
  MAX_IMPORT_FILES,
  MAX_TOTAL_IMPORT_BYTES,
  OpenProjectModal,
  PasteCodeModal,
  type UploadNoticeState,
  type UploadProgressState,
  type UploadSkipReason,
  type UploadedFileEntry,
  downloadProjectArchiveZip,
  downloadSingleCodeFile,
  extractFilesFromZipDetailed,
  readUploadedSourceFilesDetailed,
} from '../studio/ImportModals';

const CodeReviewDashboard = lazy(() =>
  import('../review/CodeReviewDashboard').then((m) => ({ default: m.CodeReviewDashboard })),
);

const PlusImportModal = lazy(() =>
  import('../workspace/PlusImportModal').then((m) => ({ default: m.PlusImportModal })),
);

type ActiveTab =
  | 'workspace'
  | 'review'
  | 'home'
  | 'projects'
  | 'repository'
  | 'analysis_history'
  | 'pull_requests'
  | 'github_integration'
  | 'history'
  | 'saved'
  | 'settings'
  | 'team_docs'
  | 'team_prompts'
  | 'team_tasks'
  | 'team_reports'
  | 'admin_team_docs'
  | 'admin_prompt_archive';
type FloatingAssistantView = 'closed' | 'open' | 'minimized';

interface PrismAppShellProps {
  user: AuthUser;
  signingOut: boolean;
  autoRunDemo?: boolean;
  onUserUpdated: (user: AuthUser) => void;
  onSignOut: () => void;
  onSwitchToAccountAuth: () => void;
  onReplayIntro?: () => void;
  onDemoTriggered?: () => void;
  onRecoverGuestSession?: () => Promise<{ ok: boolean; error?: string }>;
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
  workspace: 'PRISM AI Studio',
  review: 'Multi-Agent Code Review',
  home: 'Overview',
  projects: 'Projects',
  repository: 'Repository',
  analysis_history: 'Analysis History',
  pull_requests: 'Pull Requests',
  github_integration: 'GitHub Integration',
  history: 'Prompt & Chat History',
  saved: 'Saved Reports & Items',
  settings: 'Settings',
  team_docs: 'Documentation',
  team_prompts: 'Prompt History',
  team_tasks: 'Tasks',
  team_reports: 'Team Activity & Reports',
  admin_team_docs: 'Team Documentation',
  admin_prompt_archive: 'Team Activity & Prompt Archive',
};

function inferPastedFileName(code: string): string {
  const t = code.trim();
  if (/^\s*#include\s*</m.test(t) && /std::|iostream|vector|class\s+\w+/.test(t)) return 'src/snippet.cpp';
  if (/^\s*#include\s*</m.test(t)) return 'src/snippet.c';
  if (/\bpublic\s+class\s+\w+|System\.out\.print/.test(t)) return 'src/Snippet.java';
  if (/\bdef\s+\w+\(|\bimport\s+\w+|print\(/.test(t) && !/[;{}]/.test(t)) return 'src/snippet.py';
  if (/\bSELECT\b.+\bFROM\b/i.test(t)) return 'src/query.sql';
  if (/\bfn\s+\w+\(|\blet\s+mut\b/.test(t)) return 'src/main.rs';
  if (/\bpackage\s+main\b|\bfunc\s+\w+\(/.test(t)) return 'src/main.go';
  if (/<html|<div|<section/i.test(t)) return 'src/index.html';
  return 'src/snippet.ts';
}

export const PrismAppShell: React.FC<PrismAppShellProps> = ({
  user,
  signingOut,
  autoRunDemo = false,
  onUserUpdated,
  onSignOut,
  onSwitchToAccountAuth,
  onReplayIntro,
  onDemoTriggered,
  onRecoverGuestSession,
}) => {
  const { theme, setTheme, toggleTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<ActiveTab>('workspace');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(272);
  const [assistantView, setAssistantView] = useState<FloatingAssistantView>('closed');
  const [assistantStreaming, setAssistantStreaming] = useState(false);
  const [preferredAgentFilter, setPreferredAgentFilter] = useState<'all' | CodeFindingAgent>('all');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [adminDrawerOpen, setAdminDrawerOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [adminTab, setAdminTab] = useState<'providers' | 'audit'>('providers');

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [projects, setProjects] = useState<PrismProject[]>([]);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [savedItems, setSavedItems] = useState<SavedItem[]>([]);
  const [reviewHistory, setReviewHistory] = useState<CodeReviewHistoryEntry[]>([]);
  const [adminProviders, setAdminProviders] = useState<AiProviderDescriptor[]>([]);
  const [managedProviders, setManagedProviders] = useState<ManagedProviderPublic[]>([]);
  const [providerKeyInputs, setProviderKeyInputs] = useState<Record<string, string>>({});
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<TeamAuditLogRecord[]>([]);
  const [promptAuditDecisions, setPromptAuditDecisions] = useState<
    Record<string, 'pending' | 'approved' | 'reverted'>
  >({});
  const [teamIdentity, setTeamIdentity] = useState<TeamMemberIdentity | null>(null);
  const [teamTasks, setTeamTasks] = useState<TeamTaskRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [groqSettings, setGroqSettings] = useState<GroqSettingsPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [recoveringWorkspace, setRecoveringWorkspace] = useState(false);

  // Embedded Right-Side AI Panel State
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeImport, setActiveImport] = useState<ImportedWorkspaceDetail | null>(null);
  const [selectedImportPaths, setSelectedImportPaths] = useState<string[]>([]);
  const [activeReviewReport, setActiveReviewReport] = useState<ReviewReport | null>(null);
  const [reviewImportModalOpen, setReviewImportModalOpen] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectViewFocusId, setProjectViewFocusId] = useState<string | null>(null);
  const [speed, setSpeed] = useState<AiSpeedMode>('fast');
  const [mode, setMode] = useState<AiWorkspaceMode>('general');
  const [providerMode, setProviderMode] = useState<ProviderExecutionMode>('auto');
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [pendingQuickPrompt, setPendingQuickPrompt] = useState<{
    prompt: string;
    mode: AiWorkspaceMode;
    id?: number;
  } | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [restoringSession, setRestoringSession] = useState(false);

  // Central Code Studio State
  const [sourceLabel, setSourceLabel] = useState('Active Workspace');
  const [githubMeta, setGithubMeta] = useState<GitHubImportMetadata | null>(null);
  const [originalCodeFiles, setOriginalCodeFiles] = useState<CodeProjectFile[]>([]);
  const [codeFiles, setCodeFiles] = useState<CodeProjectFile[]>([]);
  const [workspaceViewMode, setWorkspaceViewMode] = useState<'repaired' | 'original'>('repaired');
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);
  const [selectedFinding, setSelectedFinding] = useState<CodeFinding | null>(null);
  const [codeReport, setCodeReport] = useState<CodeReviewReport | null>(null);
  const [analyzingCode, setAnalyzingCode] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [fixPreview, setFixPreview] = useState<CodeFixSuggestion | null>(null);
  const [generatingFixId, setGeneratingFixId] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [unsavedPaths, setUnsavedPaths] = useState<Set<string>>(() => new Set());
  const [autoSaveEnabled, setAutoSaveEnabled] = useState(true);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [gitSyncOpen, setGitSyncOpen] = useState(false);
  const [ghStatus, setGhStatus] = useState<GitHubConnectionStatus | null>(null);
  const [fixLedger, setFixLedger] = useState<Record<string, CodeFixItemState>>({});
  const [repairBatchProgress, setRepairBatchProgress] = useState<RepairBatchProgress | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadNotice, setUploadNotice] = useState<UploadNoticeState | null>(null);

  // Import Modals & File Inputs
  const [githubModalOpen, setGithubModalOpen] = useState(false);
  const [githubModalPrMode, setGithubModalPrMode] = useState(false);
  const [githubImporting, setGithubImporting] = useState(false);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [openProjectModalOpen, setOpenProjectModalOpen] = useState(false);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const guestRecoveryAttemptedRef = useRef(false);
  const repairBatchAbortRef = useRef<AbortController | null>(null);

  const loadWorkspaceData = useCallback(async () => {
    setWorkspaceError(null);
    try {
      const [sum, proj, convs, saved, settings, reviews, provs, teamMeRes, groqRes] =
        await Promise.all([
          fetchDashboardSummary(),
          fetchProjects(),
          fetchConversations(),
          fetchSavedItems(),
          fetchSettings(),
          fetchCodeReviews().catch(() => []),
          fetchAiProviders(false).catch(() => []),
          fetchTeamMe().catch(() => null),
          fetchGroqSettings().catch(() => null),
        ]);
      guestRecoveryAttemptedRef.current = false;
      setSummary(sum);
      setProjects(proj);
      setConversations(convs);
      setSavedItems(saved);
      setReviewHistory(reviews);
      if (provs.length > 0) setAdminProviders(provs);
      void getGitHubStatus()
        .then((s) => setGhStatus(s))
        .catch(() => {});
      if (groqRes) setGroqSettings(groqRes);
      if (teamMeRes?.identity) {
        setTeamIdentity(teamMeRes.identity);
        if (teamMeRes.identity.isTeamMember && teamMeRes.identity.memberKey) {
          fetchTeamTasks(teamMeRes.identity.memberKey)
            .then((tasks) => setTeamTasks(tasks))
            .catch(() => {});
        } else {
          setTeamTasks([]);
        }
      }
      if (settings.preferences.theme === 'light' || settings.preferences.theme === 'dark') {
        setTheme(settings.preferences.theme);
      }
    } catch (err) {
      if (err instanceof WorkspaceApiError && err.status === 401) {
        if (user.isGuest && onRecoverGuestSession && !guestRecoveryAttemptedRef.current) {
          guestRecoveryAttemptedRef.current = true;
          setRecoveringWorkspace(true);
          try {
            const recovered = await onRecoverGuestSession();
            if (recovered.ok) {
              await loadWorkspaceData();
              return;
            }
            setWorkspaceError(
              recovered.error || 'Guest session could not be restored. Please retry.',
            );
          } finally {
            setRecoveringWorkspace(false);
          }
          return;
        }
        setWorkspaceError(
          user.isGuest
            ? 'Guest session expired or cookies were blocked. Click Retry to start a fresh guest session.'
            : 'Your session has expired. Please retry, continue as a guest, or sign in again.',
        );
        return;
      }
      setWorkspaceError(
        err instanceof Error
          ? err.message
          : 'Unable to load workspace data right now. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, [onRecoverGuestSession, setTheme, user.isGuest]);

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
      fetchCodeReviews().catch(() => []),
    ])
      .then(([sum, proj, convs, saved, reviews]) => {
        setSummary(sum);
        setProjects(proj);
        setConversations(convs);
        setSavedItems(saved);
        setReviewHistory(reviews);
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

  // Code Studio Operations
  const openFileTab = useCallback((path: string, line?: number) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveFilePath(path);
    setHighlightLine(typeof line === 'number' ? line : null);
    setActiveTab('workspace');
  }, []);

  const closeFileTab = useCallback(
    (path: string) => {
      setOpenTabs((prev) => {
        const next = prev.filter((p) => p !== path);
        if (activeFilePath === path) {
          setActiveFilePath(next[next.length - 1] ?? null);
          setHighlightLine(null);
        }
        return next;
      });
    },
    [activeFilePath],
  );

  const loadCodeSetIntoWorkspace = useCallback(
    async (
      nextFiles: CodeProjectFile[],
      label: string,
      ghMeta: GitHubImportMetadata | null,
      autoScan = true,
      nextOriginals?: CodeProjectFile[],
    ) => {
      const snapshotOriginals = (nextOriginals ?? nextFiles).map((f) => ({ ...f, changed: false }));
      setOriginalCodeFiles(snapshotOriginals);
      setCodeFiles(nextFiles);
      setWorkspaceViewMode('repaired');
      setSourceLabel(label);
      setGithubMeta(ghMeta);
      const initialTabs = nextFiles.slice(0, 4).map((f) => f.path);
      setOpenTabs(initialTabs);
      setActiveFilePath(nextFiles[0]?.path ?? null);
      setHighlightLine(null);
      setSelectedFinding(null);
      setFixPreview(null);
      setFixError(null);
      if (!nextOriginals) {
        setActiveConversationId(null);
      }
      setFixLedger({});
      setRepairBatchProgress(null);
      setAnalysisError(null);
      setCodeReport(null);
      setActiveTab('workspace');
      setMobileNavOpen(false);

      if (autoScan && nextFiles.length > 0) {
        setAnalyzingCode(true);
        try {
          const rep = await runCodeAnalysis({
            files: nextFiles.map((f) => ({
              path: f.path,
              content: f.content,
              changed: f.changed,
              ...(f.changedLines ? { changedLines: f.changedLines } : {}),
            })),
            sourceLabel: label,
            includeAiSummary: true,
          });
          setCodeReport(rep);
          if (rep.findings[0]) {
            setSelectedFinding(rep.findings[0]);
            openFileTab(rep.findings[0].filePath, rep.findings[0].startLine);
          }
          refreshSummaryAndLists();
        } catch (err) {
          setAnalysisError(err instanceof Error ? err.message : 'Unable to scan workspace files.');
        } finally {
          setAnalyzingCode(false);
        }
      }
    },
    [openFileTab, refreshSummaryAndLists],
  );

  const syncImportToStudioWorkspace = useCallback(
    (detail: ImportedWorkspaceDetail | null, paths: string[]) => {
      if (!detail || detail.files.length === 0) return;
      const filtered = paths.length
        ? detail.files.filter((f) => paths.includes(f.path))
        : detail.files;
      const filesToLoad = (filtered.length > 0 ? filtered : detail.files).map((f) => ({
        path: f.path,
        name: f.path.split('/').pop() || f.path,
        content: f.content,
        language: f.language,
        size: f.size,
        changed: f.status === 'added' || f.status === 'modified',
      }));
      let ghMeta: GitHubImportMetadata | null = null;
      if (detail.repoFullName && detail.repoFullName.includes('/')) {
        const [owner, repo] = detail.repoFullName.split('/');
        ghMeta = {
          owner,
          repo,
          branch: detail.branch || 'main',
          ...(detail.commitSha ? { commitSha: detail.commitSha } : {}),
          ...(detail.prNumber ? { pullNumber: detail.prNumber } : {}),
          sourceUrl: `https://github.com/${detail.repoFullName}`,
          totalFilesFound: detail.totalFiles,
          importedFilesCount: filesToLoad.length,
          changedFilesCount: filesToLoad.filter((f) => f.changed).length,
          truncated: detail.skippedFiles > 0,
        };
      }
      setUnsavedPaths(new Set());
      setSaveError(null);
      void loadCodeSetIntoWorkspace(filesToLoad, detail.label, ghMeta, false);
    },
    [loadCodeSetIntoWorkspace],
  );

  const handleRunCodeReview = useCallback(
    async (overrideFiles?: CodeProjectFile[]) => {
      const targetFiles = overrideFiles || codeFiles;
      if (targetFiles.length === 0 || analyzingCode) return;
      setAnalyzingCode(true);
      setAnalysisError(null);
      try {
        const rep = await runCodeAnalysis({
          files: targetFiles.map((f) => ({
            path: f.path,
            content: f.content,
            changed: f.changed,
            ...(f.changedLines ? { changedLines: f.changedLines } : {}),
          })),
          sourceLabel,
          includeAiSummary: true,
        });
        setCodeReport(rep);
        if (rep.findings[0]) {
          setSelectedFinding(rep.findings[0]);
        }
        refreshSummaryAndLists();
      } catch (err) {
        setAnalysisError(err instanceof Error ? err.message : 'Code review scan failed.');
      } finally {
        setAnalyzingCode(false);
      }
    },
    [analyzingCode, codeFiles, refreshSummaryAndLists, sourceLabel],
  );

  const handleRunDemoReview = useCallback(
    async (focus: 'all' | 'security' = 'all') => {
      if (demoLoading || analyzingCode) return;
      setPreferredAgentFilter(focus);
      setActiveTab('workspace');
      setDemoLoading(true);
      setAnalysisError(null);
      try {
        const demo = await fetchDemoCodeFiles();
        await loadCodeSetIntoWorkspace(demo.files, demo.sourceLabel, null, true);
      } catch (err) {
        setAnalysisError(err instanceof Error ? err.message : 'Unable to load demo code sample.');
      } finally {
        setDemoLoading(false);
      }
    },
    [analyzingCode, demoLoading, loadCodeSetIntoWorkspace],
  );

  useEffect(() => {
    if (!autoRunDemo || loading) return;
    onDemoTriggered?.();
    void handleRunDemoReview('all');
  }, [autoRunDemo, handleRunDemoReview, loading, onDemoTriggered]);

  const handleTriggerImport = useCallback((action: ImportMenuAction) => {
    setActiveTab('workspace');
    setMobileNavOpen(false);
    if (action === 'github') {
      setGithubError(null);
      setGithubModalPrMode(false);
      setGithubModalOpen(true);
    } else if (action === 'zip') {
      zipInputRef.current?.click();
    } else if (action === 'files') {
      filesInputRef.current?.click();
    } else if (action === 'paste') {
      setPasteModalOpen(true);
    } else if (action === 'diff') {
      setDiffError(null);
      setDiffModalOpen(true);
    } else if (action === 'project') {
      setOpenProjectModalOpen(true);
    }
  }, []);

  const handleRemoveCodeFile = useCallback(
    (targetPath: string) => {
      const nextFiles = codeFiles.filter((f) => f.path !== targetPath);
      if (nextFiles.length === codeFiles.length) return;
      setOriginalCodeFiles((prev) => prev.filter((f) => f.path !== targetPath));
      setCodeFiles(nextFiles);
      setFixLedger((prev) => {
        const next: Record<string, CodeFixItemState> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (v.filePath !== targetPath) next[k] = v;
        }
        return next;
      });
      setOpenTabs((prev) => {
        const nextTabs = prev.filter((p) => p !== targetPath);
        if (activeFilePath === targetPath) {
          setActiveFilePath(nextTabs[nextTabs.length - 1] ?? nextFiles[0]?.path ?? null);
          setHighlightLine(null);
        }
        return nextTabs;
      });
      if (selectedFinding?.filePath === targetPath) {
        setSelectedFinding(null);
      }
      if (fixPreview?.filePath === targetPath) {
        setFixPreview(null);
      }
      if (codeReport) {
        const filteredFindings = codeReport.findings.filter((f) => f.filePath !== targetPath);
        const summaryCounts = { critical: 0, high: 0, medium: 0, low: 0 };
        const byAgent = { security: 0, performance: 0, quality: 0, dependencies: 0 };
        for (const f of filteredFindings) {
          summaryCounts[f.severity] += 1;
          byAgent[f.agent] += 1;
        }
        setCodeReport(
          nextFiles.length === 0
            ? null
            : {
                ...codeReport,
                filesScanned: nextFiles.length,
                findings: filteredFindings,
                summaryCounts,
                byAgent,
              },
        );
      }
      const shortName = targetPath.split('/').pop() || targetPath;
      if (nextFiles.length === 0) {
        setSourceLabel('Active Workspace');
        setGithubMeta(null);
      }
      setUploadNotice({
        tone: 'success',
        title: `Removed ${shortName}`,
        detail: nextFiles.length > 0 ? `${nextFiles.length} file(s) remaining in workspace.` : 'Workspace is now empty.',
      });
    },
    [activeFilePath, codeFiles, codeReport, fixPreview?.filePath, selectedFinding?.filePath],
  );

  const handleUploadFileList = useCallback(
    async (inputFiles: FileList | File[] | UploadedFileEntry[]) => {
      const rawEntries: UploadedFileEntry[] = Array.from(
        inputFiles as ArrayLike<File | UploadedFileEntry>,
      ).map((item) => (item instanceof File ? { file: item } : item));
      if (rawEntries.length === 0) return;

      setAnalysisError(null);
      setUploadNotice(null);

      const zipEntries = rawEntries.filter((e) => e.file.name.toLowerCase().endsWith('.zip'));
      const sourceEntries = rawEntries.filter((e) => !e.file.name.toLowerCase().endsWith('.zip'));

      const aggregatedFiles: CodeProjectFile[] = [];
      const aggregatedSkipped: Array<{ path: string; reason: UploadSkipReason }> = [];
      let totalInputFiles = 0;

      try {
        for (let z = 0; z < zipEntries.length; z += 1) {
          const zFile = zipEntries[z].file;
          const report = await extractFilesFromZipDetailed(zFile, (processed, total, curPath) => {
            const pct = Math.round((processed / Math.max(1, total)) * 85);
            setUploadProgress({
              active: true,
              phase: 'extracting',
              label: `Extracting ${zFile.name}${curPath ? ` (${curPath.split('/').pop()})` : ''}...`,
              processed,
              total,
              percent: pct,
            });
          });
          totalInputFiles += report.totalInputCount;
          aggregatedSkipped.push(...report.skipped);
          for (const f of report.files) {
            const idx = aggregatedFiles.findIndex((m) => m.path === f.path);
            if (idx >= 0) aggregatedFiles[idx] = f;
            else aggregatedFiles.push(f);
          }
        }

        if (sourceEntries.length > 0) {
          const report = await readUploadedSourceFilesDetailed(sourceEntries, (processed, total, curPath) => {
            const pct = Math.round((processed / Math.max(1, total)) * 85);
            setUploadProgress({
              active: true,
              phase: 'validating',
              label: `Validating ${curPath ? curPath.split('/').pop() : `file ${processed}`} (${processed}/${total})...`,
              processed,
              total,
              percent: pct,
            });
          });
          totalInputFiles += report.totalInputCount;
          aggregatedSkipped.push(...report.skipped);
          for (const f of report.files) {
            const idx = aggregatedFiles.findIndex((m) => m.path === f.path);
            if (idx >= 0) aggregatedFiles[idx] = f;
            else aggregatedFiles.push(f);
          }
        }

        // Replace workspace on clean ZIP-only import into empty or new archive; merge when adding individual files
        const baseList = zipEntries.length > 0 && sourceEntries.length === 0 ? [] : [...codeFiles];
        let totalMergedBytes = baseList.reduce((sum, f) => sum + f.size, 0);
        let addedCount = 0;

        for (const f of aggregatedFiles) {
          const idx = baseList.findIndex((m) => m.path === f.path);
          if (idx >= 0) {
            baseList[idx] = f;
            addedCount += 1;
          } else if (baseList.length < MAX_IMPORT_FILES && totalMergedBytes + f.size <= MAX_TOTAL_IMPORT_BYTES) {
            baseList.push(f);
            totalMergedBytes += f.size;
            addedCount += 1;
          } else {
            aggregatedSkipped.push({ path: f.path, reason: 'limit_reached' });
          }
        }

        const meaningfulSkips = aggregatedSkipped.filter((s) => s.reason !== 'ignored_folder');
        const nextLabel =
          zipEntries.length === 1 && sourceEntries.length === 0
            ? zipEntries[0].file.name.replace(/\.zip$/i, '')
            : codeFiles.length > 0 && !(zipEntries.length > 0 && sourceEntries.length === 0)
              ? sourceLabel
              : baseList.length === 1
                ? baseList[0].name
                : `${baseList.length} Uploaded Files`;

        setUploadProgress({
          active: true,
          phase: 'analyzing',
          label: `Uploaded ${addedCount} file(s). Running multi-agent code review...`,
          processed: baseList.length,
          total: baseList.length,
          percent: 95,
        });

        setUploadNotice(
          meaningfulSkips.length > 0
            ? {
                tone: 'warning',
                title: `Loaded ${addedCount} file(s) · Skipped ${meaningfulSkips.length} file(s)`,
                detail: `Skipped (${meaningfulSkips
                  .slice(0, 3)
                  .map((s) => `${s.path.split('/').pop()}: ${s.reason.replace('_', ' ')}`)
                  .join(', ')}${meaningfulSkips.length > 3 ? ', ...' : ''}).`,
              }
            : {
                tone: 'success',
                title: `Loaded ${addedCount} file(s) into Code Workspace`,
                detail:
                  totalInputFiles > addedCount
                    ? `Total workspace files: ${baseList.length} (ignored build/lock assets).`:
                    `Ready in workspace (${baseList.length} total).`,
              },
        );

        const replaceWorkspace = zipEntries.length > 0 && sourceEntries.length === 0;
        const mergedOriginals = replaceWorkspace
          ? baseList.map((f) => ({ ...f, changed: false }))
          : (() => {
              const origMap = new Map(originalCodeFiles.map((f) => [f.path, f]));
              for (const f of aggregatedFiles) {
                origMap.set(f.path, { ...f, changed: false });
              }
              return baseList.map((f) => origMap.get(f.path) || { ...f, changed: false });
            })();
        await loadCodeSetIntoWorkspace(baseList, nextLabel, null, true, mergedOriginals);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to upload or extract selected files.';
        setAnalysisError(msg);
        setUploadNotice({
          tone: 'error',
          title: 'Upload failed',
          detail: msg,
        });
      } finally {
        setUploadProgress(null);
      }
    },
    [codeFiles, loadCodeSetIntoWorkspace, originalCodeFiles, sourceLabel],
  );

  const handleZipSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const copy = Array.from(files);
    e.target.value = '';
    await handleUploadFileList(copy);
  };

  const handleIndividualFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const copy = Array.from(files);
    e.target.value = '';
    await handleUploadFileList(copy);
  };

  const handleGitHubImportSubmit = async (payload: {
    repository: string;
    branch?: string;
    pullNumber?: number;
    token?: string;
  }) => {
    setGithubImporting(true);
    setGithubError(null);
    setUploadNotice(null);
    setUploadProgress({
      active: true,
      phase: 'importing',
      label: `Importing ${payload.repository} from GitHub...`,
      processed: 0,
      total: 1,
      percent: 45,
    });
    try {
      const res = await importGitHubRepository(payload);
      setGithubModalOpen(false);
      const label = res.metadata.pullNumber
        ? `${res.metadata.owner}/${res.metadata.repo} #${res.metadata.pullNumber}`
        : `${res.metadata.owner}/${res.metadata.repo}`;
      setUploadProgress({
        active: true,
        phase: 'analyzing',
        label: `Imported ${res.files.length} files from ${label}. Running multi-agent review...`,
        processed: res.files.length,
        total: res.files.length,
        percent: 90,
      });
      setUploadNotice({
        tone: res.metadata.truncated ? 'warning' : 'success',
        title: `Imported ${res.files.length} file(s) from ${label}`,
        detail: res.metadata.pullNumber
          ? `Pull Request #${res.metadata.pullNumber} (${res.metadata.changedFilesCount} changed file(s)) loaded.`
          : res.metadata.truncated
            ? `Workspace limit (${MAX_IMPORT_FILES} files) reached; highest-signal source files prioritized.`
            : `Branch ${res.metadata.branch} loaded cleanly.`,
      });
      await loadCodeSetIntoWorkspace(res.files, label, res.metadata, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'GitHub import failed.';
      setGithubError(msg);
      setUploadNotice({ tone: 'error', title: 'GitHub import failed', detail: msg });
    } finally {
      setGithubImporting(false);
      setUploadProgress(null);
    }
  };

  const handleParseDiffSubmit = async (diffText: string) => {
    setDiffLoading(true);
    setDiffError(null);
    try {
      const files = await parseCodeDiff(diffText);
      if (files.length === 0) {
        setDiffError('No modified source lines found in the pasted diff.');
        return;
      }
      setDiffModalOpen(false);
      await loadCodeSetIntoWorkspace(files, 'Pasted Diff / PR Patch', null, true);
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : 'Unable to parse diff.');
    } finally {
      setDiffLoading(false);
    }
  };

  const handlePasteCodeSubmit = async (file: CodeProjectFile) => {
    setPasteModalOpen(false);
    const merged = [...codeFiles];
    const idx = merged.findIndex((f) => f.path === file.path);
    if (idx >= 0) merged[idx] = file;
    else merged.push(file);
    await loadCodeSetIntoWorkspace(
      merged,
      codeFiles.length > 0 ? sourceLabel : file.name,
      githubMeta,
      true,
    );
  };

  const handleRequestFix = async (
    finding: CodeFinding,
    options?: { regenerate?: boolean; instruction?: string },
  ) => {
    const file = codeFiles.find((f) => f.path === finding.filePath);
    if (!file) return;
    openFileTab(finding.filePath, finding.startLine);
    setSelectedFinding(finding);
    setGeneratingFixId(finding.id);
    setFixError(null);
    const priorEntry = fixLedger[finding.id];
    const nextAttempt = options?.regenerate ? (priorEntry?.attempts || 1) + 1 : 1;

    setFixLedger((prev) => ({
      ...prev,
      [finding.id]: {
        findingId: finding.id,
        filePath: finding.filePath,
        status: 'generating',
        fix: priorEntry?.fix || null,
        error: null,
        attempts: nextAttempt,
      },
    }));

    try {
      const fix = await requestCodeFix({
        filePath: file.path,
        fileContent: file.content,
        finding,
        regenerate: Boolean(options?.regenerate),
        previousFixedSnippet: options?.regenerate ? priorEntry?.fix?.fixedSnippet : undefined,
        previousExplanation: options?.regenerate ? priorEntry?.fix?.explanation : undefined,
        instruction: options?.instruction,
        attempt: nextAttempt,
      });
      setFixLedger((prev) => ({
        ...prev,
        [finding.id]: {
          findingId: finding.id,
          filePath: finding.filePath,
          status: 'ready',
          fix,
          error: null,
          attempts: fix.attempt || nextAttempt,
        },
      }));
      setFixPreview(fix);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate code fix.';
      setFixError(msg);
      setFixLedger((prev) => ({
        ...prev,
        [finding.id]: {
          findingId: finding.id,
          filePath: finding.filePath,
          status: 'error',
          fix: priorEntry?.fix || null,
          error: msg,
          attempts: nextAttempt,
        },
      }));
    } finally {
      setGeneratingFixId(null);
    }
  };

  const handleSaveWorkspace = useCallback(async () => {
    if (savingWorkspace || unsavedPaths.size === 0) return;
    if (!activeImport) {
      setUnsavedPaths(new Set());
      setLastSavedAt(new Date().toISOString());
      return;
    }
    setSavingWorkspace(true);
    setSaveError(null);
    try {
      const ops = Array.from(unsavedPaths).map((path) => {
        const match = codeFiles.find((f) => f.path === path);
        if (!match) return { action: 'delete' as const, path };
        return { action: 'update' as const, path, content: match.content };
      });
      const res = await saveWorkspaceFiles(activeImport.id, ops);
      setActiveImport(res.importDetail);
      setUnsavedPaths(new Set());
      setLastSavedAt(new Date().toISOString());
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to persist workspace changes.');
    } finally {
      setSavingWorkspace(false);
    }
  }, [activeImport, codeFiles, savingWorkspace, unsavedPaths]);

  useEffect(() => {
    if (!autoSaveEnabled || !activeImport || unsavedPaths.size === 0 || savingWorkspace) return;
    const timer = window.setTimeout(() => {
      void handleSaveWorkspace();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [autoSaveEnabled, activeImport, unsavedPaths, savingWorkspace, handleSaveWorkspace]);

  const handleCreateWorkspaceFile = useCallback(
    async (newPath: string) => {
      const clean = newPath.trim().replace(/^\/+/, '');
      if (!clean) return;
      if (codeFiles.some((f) => f.path === clean)) {
        openFileTab(clean);
        return;
      }
      const nextFile: CodeProjectFile = {
        path: clean,
        name: clean.split('/').pop() || clean,
        content: '',
        language: clean.split('.').pop() || 'text',
        size: 0,
        changed: true,
      };
      setCodeFiles((prev) => [...prev, nextFile]);
      openFileTab(clean);
      setUnsavedPaths((prev) => new Set(prev).add(clean));
    },
    [codeFiles, openFileTab],
  );

  const handleDeleteWorkspaceFile = useCallback(
    async (targetPath: string) => {
      setCodeFiles((prev) => prev.filter((f) => f.path !== targetPath));
      closeFileTab(targetPath);
      setUnsavedPaths((prev) => new Set(prev).add(targetPath));
    },
    [closeFileTab],
  );

  const handleResetWorkspaceFile = useCallback(
    async (targetPath: string) => {
      if (!activeImport) return;
      try {
        const res = await saveWorkspaceFiles(activeImport.id, [
          { action: 'reset', path: targetPath },
        ]);
        setActiveImport(res.importDetail);
        syncImportToStudioWorkspace(res.importDetail, selectedImportPaths);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Unable to reset file.');
      }
    },
    [activeImport, selectedImportPaths, syncImportToStudioWorkspace],
  );

  const handleApplyPatchPlan = useCallback(
    async (patches: MultiFilePatchItem[]) => {
      if (patches.length === 0) return;
      const nextFiles = [...codeFiles];
      for (const patch of patches) {
        const idx = nextFiles.findIndex((f) => f.path === patch.path);
        const fileObj: CodeProjectFile = {
          path: patch.path,
          name: patch.path.split('/').pop() || patch.path,
          content: patch.proposedContent,
          language: patch.path.split('.').pop() || 'text',
          size: patch.proposedContent.length,
          changed: true,
        };
        if (idx >= 0) nextFiles[idx] = fileObj;
        else nextFiles.push(fileObj);
      }
      setCodeFiles(nextFiles);
      if (patches[0]) openFileTab(patches[0].path);

      if (activeImport) {
        const res = await saveWorkspaceFiles(
          activeImport.id,
          patches.map((p) => ({
            action: p.action === 'create' ? ('create' as const) : ('update' as const),
            path: p.path,
            content: p.proposedContent,
          })),
        );
        setActiveImport(res.importDetail);
        setLastSavedAt(new Date().toISOString());
      } else {
        setUnsavedPaths((prev) => {
          const s = new Set(prev);
          patches.forEach((p) => s.add(p.path));
          return s;
        });
      }
    },
    [activeImport, codeFiles, openFileTab],
  );

  const handleRejectFix = (target: CodeFinding | CodeFixSuggestion) => {
    const findingId = 'findingId' in target ? target.findingId : target.id;
    const filePath = target.filePath;
    setFixLedger((prev) => ({
      ...prev,
      [findingId]: {
        findingId,
        filePath,
        status: 'rejected',
        fix: prev[findingId]?.fix || ('findingId' in target ? target : null),
        error: null,
        attempts: prev[findingId]?.attempts || 1,
      },
    }));
    if (fixPreview?.findingId === findingId) {
      setFixPreview(null);
    }
    setFixError(null);
  };

  const handleConfirmApplyFix = async (fix: CodeFixSuggestion) => {
    if (fix.validation && !fix.validation.valid) {
      setFixError(
        `Cannot apply invalid syntax patch (${fix.validation.errors.join('; ')}). Please regenerate the fix first.`,
      );
      return;
    }
    const nextFiles = codeFiles.map((f) =>
      f.path === fix.filePath
        ? { ...f, content: fix.fixedFileContent, size: fix.fixedFileContent.length, changed: true }
        : f,
    );
    setCodeFiles(nextFiles);
    setUnsavedPaths((prev) => new Set(prev).add(fix.filePath));
    setWorkspaceViewMode('repaired');
    setFixLedger((prev) => ({
      ...prev,
      [fix.findingId]: {
        findingId: fix.findingId,
        filePath: fix.filePath,
        status: 'applied',
        fix,
        error: null,
        attempts: prev[fix.findingId]?.attempts || fix.attempt || 1,
      },
    }));
    setFixPreview(null);
    setFixError(null);
    setUploadNotice({
      tone: 'success',
      title: `Applied verified repair to ${fix.filePath}`,
      detail: 'Original imported file remains preserved. Re-scanning Repaired Workspace...',
    });
    await handleRunCodeReview(nextFiles);
  };

  const handleRepairAllFindings = async () => {
    if (!codeReport || codeReport.findings.length === 0) return;
    const candidates = codeReport.findings.filter((f) => {
      const st = fixLedger[f.id]?.status;
      return st !== 'applied' && st !== 'ready' && st !== 'rejected';
    });
    if (candidates.length === 0) {
      const firstReady = Object.values(fixLedger).find(
        (entry) => entry.status === 'ready' && entry.fix,
      )?.fix;
      if (firstReady) {
        setFixPreview(firstReady);
        openFileTab(firstReady.filePath, firstReady.startLine);
      }
      return;
    }

    const controller = new AbortController();
    repairBatchAbortRef.current = controller;
    let completed = 0;
    let succeeded = 0;
    let failed = 0;
    let firstGeneratedFix: CodeFixSuggestion | null = null;

    setFixError(null);
    setRepairBatchProgress({
      active: true,
      total: candidates.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      currentFindingTitle: candidates[0]?.title || null,
    });

    try {
      for (const finding of candidates) {
        if (controller.signal.aborted) break;
        const file = codeFiles.find((f) => f.path === finding.filePath);
        if (!file) {
          completed += 1;
          failed += 1;
          continue;
        }
        setRepairBatchProgress({
          active: true,
          total: candidates.length,
          completed,
          succeeded,
          failed,
          currentFindingTitle: finding.title,
        });
        setGeneratingFixId(finding.id);
        setFixLedger((prev) => ({
          ...prev,
          [finding.id]: {
            findingId: finding.id,
            filePath: finding.filePath,
            status: 'generating',
            fix: prev[finding.id]?.fix || null,
            error: null,
            attempts: prev[finding.id]?.attempts || 1,
          },
        }));

        try {
          const fix = await requestCodeFix(
            {
              filePath: file.path,
              fileContent: file.content,
              finding,
              attempt: (fixLedger[finding.id]?.attempts || 0) + 1,
            },
            controller.signal,
          );
          succeeded += 1;
          if (!firstGeneratedFix) firstGeneratedFix = fix;
          setFixLedger((prev) => ({
            ...prev,
            [finding.id]: {
              findingId: finding.id,
              filePath: finding.filePath,
              status: 'ready',
              fix,
              error: null,
              attempts: fix.attempt || 1,
            },
          }));
        } catch (err) {
          if (controller.signal.aborted) break;
          failed += 1;
          const msg = err instanceof Error ? err.message : 'Unable to generate fix.';
          setFixLedger((prev) => ({
            ...prev,
            [finding.id]: {
              findingId: finding.id,
              filePath: finding.filePath,
              status: 'error',
              fix: prev[finding.id]?.fix || null,
              error: msg,
              attempts: prev[finding.id]?.attempts || 1,
            },
          }));
        } finally {
          completed += 1;
          setGeneratingFixId(null);
        }
      }
    } finally {
      repairBatchAbortRef.current = null;
      setRepairBatchProgress(null);
      setGeneratingFixId(null);
      if (firstGeneratedFix) {
        setFixPreview(firstGeneratedFix);
        openFileTab(firstGeneratedFix.filePath, firstGeneratedFix.startLine);
      }
      if (!controller.signal.aborted) {
        setUploadNotice({
          tone: failed > 0 && succeeded === 0 ? 'warning' : 'success',
          title: `Batch repair prepared ${succeeded}/${candidates.length} fix(es)`,
          detail:
            'Review each Original vs Corrected diff card or click Apply Ready Fixes to update the Repaired Workspace.',
        });
      }
    }
  };

  const handleCancelRepairBatch = () => {
    repairBatchAbortRef.current?.abort();
    repairBatchAbortRef.current = null;
    setRepairBatchProgress(null);
    setGeneratingFixId(null);
  };

  const handleApplyBatchFixes = async (fixesToApply: CodeFixSuggestion[]) => {
    const validFixes = fixesToApply.filter((f) => f.validation?.valid !== false);
    if (validFixes.length === 0) return;

    const byFile = new Map<string, CodeFixSuggestion[]>();
    for (const f of validFixes) {
      const list = byFile.get(f.filePath) || [];
      list.push(f);
      byFile.set(f.filePath, list);
    }

    const appliedIds = new Set<string>();
    const nextFiles = codeFiles.map((file) => {
      const fileFixes = byFile.get(file.path);
      if (!fileFixes || fileFixes.length === 0) return file;

      // Apply non-overlapping fixes from bottom line range to top so earlier lines stay aligned
      const sorted = [...fileFixes].sort((a, b) => b.startLine - a.startLine);
      const lines = file.content.replace(/\r\n/g, '\n').split('\n');
      let lastAppliedStart = Number.POSITIVE_INFINITY;

      for (const patch of sorted) {
        if (patch.endLine >= lastAppliedStart) {
          continue;
        }
        const sIdx = Math.max(0, Math.min(lines.length, patch.startLine - 1));
        const eIdx = Math.max(sIdx + 1, Math.min(lines.length, patch.endLine));
        lines.splice(sIdx, eIdx - sIdx, ...patch.fixedSnippet.replace(/\r\n/g, '\n').split('\n'));
        lastAppliedStart = patch.startLine;
        appliedIds.add(patch.findingId);
      }

      const nextContent = lines.join('\n');
      return {
        ...file,
        content: nextContent,
        size: nextContent.length,
        changed: nextContent !== file.content || file.changed,
      };
    });

    setCodeFiles(nextFiles);
    setWorkspaceViewMode('repaired');
    setFixLedger((prev) => {
      const next = { ...prev };
      for (const id of appliedIds) {
        if (next[id]) {
          next[id] = { ...next[id], status: 'applied', error: null };
        }
      }
      return next;
    });
    if (fixPreview && appliedIds.has(fixPreview.findingId)) {
      setFixPreview(null);
    }
    setUploadNotice({
      tone: 'success',
      title: `Applied ${appliedIds.size} validated repair(s) to Repaired Workspace`,
      detail: 'Original files remain preserved. Re-scanning Repaired Workspace to verify fixes...',
    });
    await handleRunCodeReview(nextFiles);
  };

  const handleRevertFileToOriginal = (targetPath: string) => {
    const orig = originalCodeFiles.find((f) => f.path === targetPath);
    if (!orig) return;
    const nextFiles = codeFiles.map((f) =>
      f.path === targetPath ? { ...orig, changed: false } : f,
    );
    setCodeFiles(nextFiles);
    setFixLedger((prev) => {
      const next = { ...prev };
      for (const [k, v] of Object.entries(next)) {
        if (v.filePath === targetPath && v.status === 'applied') {
          next[k] = { ...v, status: 'ready' };
        }
      }
      return next;
    });
    setUploadNotice({
      tone: 'success',
      title: `Reverted ${targetPath} to Original Snapshot`,
    });
    void handleRunCodeReview(nextFiles);
  };

  const handleResetRepairWorkspace = () => {
    if (originalCodeFiles.length === 0) return;
    const restored = originalCodeFiles.map((f) => ({ ...f, changed: false }));
    setCodeFiles(restored);
    setWorkspaceViewMode('repaired');
    setFixPreview(null);
    setFixLedger((prev) => {
      const next: Record<string, CodeFixItemState> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[k] = v.status === 'applied' ? { ...v, status: 'ready' } : v;
      }
      return next;
    });
    setUploadNotice({
      tone: 'success',
      title: 'Reset Repaired Workspace to Original Snapshot',
    });
    void handleRunCodeReview(restored);
  };

  const handleDownloadSingleFile = (targetPath?: string) => {
    const pathToSave = targetPath || activeFilePath;
    const file = codeFiles.find((f) => f.path === pathToSave);
    if (!file) return;
    downloadSingleCodeFile(file);
    setUploadNotice({
      tone: 'success',
      title: `Downloaded ${file.name}`,
      detail: 'Exported from Repaired Workspace.',
    });
  };

  const handleDownloadRepairedZip = () => {
    if (codeFiles.length === 0) return;
    const name = downloadProjectArchiveZip(
      codeFiles,
      `${sourceLabel || 'prism'}-repaired`,
    );
    setUploadNotice({
      tone: 'success',
      title: `Downloaded ${name}`,
      detail: `Packaged ${codeFiles.length} Repaired Workspace file(s).`,
    });
  };

  const handleAskAiAboutFinding = (finding: CodeFinding) => {
    openFileTab(finding.filePath, finding.startLine);
    setSelectedFinding(finding);
    setAssistantView('open');
    setPendingQuickPrompt({
      id: Date.now(),
      mode: 'code',
      prompt: `Explain the ${finding.severity} ${finding.ruleId} finding in ${finding.filePath} around line ${finding.startLine} ("${finding.title}") and provide a safe fix with rationale.`,
    });
  };

  // Workspace / Conversation Navigation
  const handleStartNewWorkspace = () => {
    setActiveConversationId(null);
    repairBatchAbortRef.current?.abort();
    repairBatchAbortRef.current = null;
    setOriginalCodeFiles([]);
    setCodeFiles([]);
    setWorkspaceViewMode('repaired');
    setFixLedger({});
    setRepairBatchProgress(null);
    setOpenTabs([]);
    setActiveFilePath(null);
    setHighlightLine(null);
    setSelectedFinding(null);
    setCodeReport(null);
    setFixPreview(null);
    setGithubMeta(null);
    setSourceLabel('Active Workspace');
    setAnalysisError(null);
    setUploadNotice(null);
    setUploadProgress(null);
    setActiveTab('workspace');
    setMobileNavOpen(false);
  };

  const handleOpenVoiceMode = () => {
    setMobileNavOpen(false);
    setVoiceModalOpen(true);
  };

  const handleQuickPrompt = (prompt: string, nextMode: AiWorkspaceMode) => {
    setActiveConversationId(null);
    setPendingQuickPrompt({ prompt, mode: nextMode, id: Date.now() });
    setAssistantView('open');
  };

  const handleOpenConversation = (conversationId: string) => {
    const target = conversations.find((c) => c.id === conversationId);
    setActiveConversationId(conversationId);
    if (target?.projectId) {
      setSelectedProjectId(target.projectId);
    }
    setAssistantView('open');
    setMobileNavOpen(false);
  };

  const handleOpenProjectInWorkspace = (projectId: string) => {
    const proj = projects.find((p) => p.id === projectId);
    setSelectedProjectId(projectId);
    if (proj && proj.notes.trim()) {
      const notesFile: CodeProjectFile = {
        path: `${proj.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'project'}-notes.md`,
        name: `${proj.name}.md`,
        content: `# ${proj.name}\n\n${proj.description}\n\n${proj.notes}`,
        language: 'markdown',
        size: proj.notes.length,
        changed: false,
      };
      void loadCodeSetIntoWorkspace([notesFile], proj.name, null, false);
    }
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

  const handleDeleteReviewEntry = async (scanId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await deleteCodeReview(scanId);
      setReviewHistory((prev) => prev.filter((r) => r.scanId !== scanId));
    } catch {
      // ignore
    }
  };

  const handleSavedDeleted = (itemId: string) => {
    setSavedItems((prev) => prev.filter((s) => s.id !== itemId));
  };

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) || null;
  const activeFile = codeFiles.find((f) => f.path === activeFilePath) || null;

  const studioContext: StudioSharedContext | null = useMemo(() => {
    if (codeFiles.length === 0) return null;
    return {
      sourceLabel,
      filesCount: codeFiles.length,
      activeFile,
      selectedFinding,
      report: codeReport,
    };
  }, [activeFile, codeFiles.length, codeReport, selectedFinding, sourceLabel]);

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

  const handleSubmitInitialPrompt = useCallback(
    async (text: string, promptMode: 'ask' | 'review_code') => {
      if (promptMode === 'review_code') {
        const cleanPath = inferPastedFileName(text);
        const file: CodeProjectFile = {
          path: cleanPath,
          name: cleanPath.split('/').pop() || cleanPath,
          content: text,
          language: cleanPath.split('.').pop() || 'typescript',
          size: text.length,
          changed: true,
        };
        await loadCodeSetIntoWorkspace([file], 'Pasted Snippet', null, true);
        return;
      }
      setPendingQuickPrompt({ id: Date.now(), mode: 'code', prompt: text });
      setAssistantView('open');
    },
    [loadCodeSetIntoWorkspace],
  );

  const handleSelectAgentFocus = useCallback(
    (focus: 'all' | CodeFindingAgent) => {
      setPreferredAgentFilter(focus);
      setActiveTab('workspace');
      setMobileNavOpen(false);
      if (codeFiles.length > 0 && !codeReport && !analyzingCode) {
        void handleRunCodeReview();
      }
    },
    [analyzingCode, codeFiles.length, codeReport, handleRunCodeReview],
  );

  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (mv: PointerEvent) => {
      setSidebarWidth(Math.min(380, Math.max(220, startW + (mv.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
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

  const loadAdminDrawerData = useCallback(async () => {
    setProviderNotice(null);
    try {
      const [list, gSettings] = await Promise.all([
        fetchAiProviders(false),
        fetchGroqSettings().catch(() => null),
      ]);
      setAdminProviders(list);
      if (gSettings) setGroqSettings(gSettings);
      if (teamIdentity?.isSuperAdmin) {
        const [managed, logs] = await Promise.all([
          fetchAdminProviders().catch(() => []),
          fetchTeamAuditLogs(40).catch(() => []),
        ]);
        if (managed.length > 0) setManagedProviders(managed);
        setAuditLogs(logs);
      }
    } catch {
      // Non-fatal
    }
  }, [teamIdentity?.isSuperAdmin]);

  const handleToggleManagedProvider = async (prov: ManagedProviderPublic) => {
    if (providerBusyId) return;
    setProviderBusyId(prov.id);
    setProviderNotice(null);
    try {
      const updated = await updateAdminProvider(prov.id, { enabled: !prov.enabled });
      setManagedProviders((prev) => prev.map((p) => (p.id === prov.id ? updated : p)));
      setProviderNotice(`${updated.name} ${updated.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setProviderNotice(err instanceof Error ? err.message : 'Unable to update provider.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleSaveProviderKey = async (provId: ManagedAiProviderId) => {
    const key = (providerKeyInputs[provId] || '').trim();
    if (!key || providerBusyId) return;
    setProviderBusyId(provId);
    setProviderNotice(null);
    try {
      const updated = await updateAdminProvider(provId, { apiKey: key });
      setManagedProviders((prev) => prev.map((p) => (p.id === provId ? updated : p)));
      setProviderKeyInputs((prev) => ({ ...prev, [provId]: '' }));
      setProviderNotice(`${updated.name} key saved securely on server.`);
    } catch (err) {
      setProviderNotice(err instanceof Error ? err.message : 'Unable to update provider key.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleTestManagedProvider = async (provId: ManagedAiProviderId) => {
    if (providerBusyId) return;
    setProviderBusyId(provId);
    setProviderNotice(null);
    try {
      const res = await testAdminProvider(provId);
      setManagedProviders(res.providers);
      setProviderNotice(
        res.result.ok
          ? `${res.result.name} connected (${res.result.latencyMs}ms).`
          : `${res.result.name} failed: ${res.result.error || 'Connection error'}`,
      );
    } catch (err) {
      setProviderNotice(err instanceof Error ? err.message : 'Provider connection test failed.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const navButtonClass = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-[12.5px] font-medium transition-colors cursor-pointer ${
      active
        ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8] border border-zinc-300/70 dark:border-[#272D36]'
        : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/55 dark:hover:bg-[#171B22]/70 hover:text-zinc-950 dark:hover:text-[#F4F6F8] border border-transparent'
    }`;

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#f4f5f7] dark:bg-[#111419] border-r border-zinc-200/80 dark:border-[#272D36] select-none">
      {/* Top Row: PRISM AI Logo & Collapse */}
      <div className="h-14 px-3 flex items-center justify-between shrink-0 border-b border-zinc-200/70 dark:border-[#272D36]">
        <button
          type="button"
          onClick={() => setActiveTab('workspace')}
          className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-zinc-200/60 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
        >
          <PrismLogoMark className="w-5 h-5 shrink-0" />
          <span className="font-display text-[13px] font-semibold tracking-[0.14em] text-zinc-950 dark:text-[#F4F6F8]">
            PRISM AI
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={handleStartNewWorkspace}
            title="New workspace / reset studio"
            aria-label="New workspace"
            className="p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
          >
            <SquarePen className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            title="Collapse sidebar to icon rail"
            aria-label="Collapse sidebar"
            className="hidden lg:flex p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
            className="lg:hidden p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/70 dark:hover:bg-[#171B22] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Workspace Selector + New Project CTA */}
      <div className="px-2.5 py-2.5 space-y-2 border-b border-zinc-200/70 dark:border-[#272D36] shrink-0">
        <div className="flex items-center gap-1.5">
          <select
            value={selectedProjectId || ''}
            onChange={(e) => {
              const val = e.target.value;
              if (!val) {
                setSelectedProjectId(null);
              } else {
                handleOpenProjectInWorkspace(val);
              }
            }}
            aria-label="Select workspace project"
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] text-xs font-medium text-zinc-900 dark:text-[#F4F6F8] focus:outline-none truncate"
          >
            <option value="">Active Studio Workspace</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              setActiveTab('projects');
              setMobileNavOpen(false);
            }}
            title="Create or manage projects"
            aria-label="New project"
            className="px-2.5 py-1.5 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer shrink-0"
          >
            + New
          </button>
        </div>
      </div>

      {/* Scrollable Navigation + Explorers */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4">
        {/* Section 1: Workspace */}
        <div className="space-y-0.5">
          <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
            Workspace
          </p>
          <button
            type="button"
            onClick={() => {
              setActiveTab('home');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'home')}
          >
            <LayoutGrid className="w-4 h-4 shrink-0" />
            <span>Overview</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setPreferredAgentFilter('all');
              setActiveTab('workspace');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'workspace')}
          >
            <Code2 className="w-4 h-4 shrink-0" />
            <span>Code Workspace</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('projects');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'projects')}
          >
            <FolderKanban className="w-4 h-4 shrink-0" />
            <span>Projects</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('repository');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'repository')}
          >
            <GitBranch className="w-4 h-4 shrink-0" />
            <span>Repository</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('workspace');
              setSidebarOpen(true);
              setMobileNavOpen(false);
              if (codeFiles.length === 0) handleTriggerImport('files');
            }}
            className={navButtonClass(false)}
          >
            <FolderTree className="w-4 h-4 shrink-0" />
            <span>File Explorer</span>
          </button>
        </div>

        {/* Section 2: AI Analysis & Reviews */}
        <div className="space-y-0.5">
          <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
            AI Analysis
          </p>
          <button
            type="button"
            onClick={() => handleSelectAgentFocus('all')}
            className={navButtonClass(activeTab === 'workspace' && preferredAgentFilter === 'all' && Boolean(codeReport))}
          >
            <Sparkles className="w-4 h-4 shrink-0 text-sky-400" />
            <span>AI Code Review</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('review');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'review')}
          >
            <ShieldCheck className="w-4 h-4 shrink-0 text-indigo-400" />
            <span>Multi-Agent Review</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectAgentFocus('security')}
            className={navButtonClass(activeTab === 'workspace' && preferredAgentFilter === 'security')}
          >
            <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
            <span>Security Analysis</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectAgentFocus('performance')}
            className={navButtonClass(activeTab === 'workspace' && preferredAgentFilter === 'performance')}
          >
            <Cpu className="w-4 h-4 shrink-0 text-amber-400" />
            <span>Performance Analysis</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectAgentFocus('quality')}
            className={navButtonClass(activeTab === 'workspace' && preferredAgentFilter === 'quality')}
          >
            <Bug className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>Code Quality</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('analysis_history');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'analysis_history')}
          >
            <Activity className="w-4 h-4 shrink-0" />
            <span>Analysis History</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('projects');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'projects')}
          >
            <FolderKanban className="w-4 h-4 shrink-0" />
            <span>Projects</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('home');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'home')}
          >
            <LayoutGrid className="w-4 h-4 shrink-0" />
            <span>Overview</span>
          </button>
        </div>

        {/* Section 3: Development */}
        <div className="space-y-0.5">
          <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
            Development
          </p>
          <button
            type="button"
            onClick={() => {
              setActiveTab('pull_requests');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'pull_requests')}
          >
            <GitPullRequest className="w-4 h-4 shrink-0" />
            <span>Pull Requests</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('github_integration');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'github_integration')}
          >
            <FolderGit2 className="w-4 h-4 shrink-0 text-sky-400" />
            <span>GitHub Integration</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab(teamIdentity?.isTeamMember ? 'team_tasks' : 'projects');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'team_tasks')}
          >
            <CheckSquare className="w-4 h-4 shrink-0" />
            <span>Tasks</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (teamIdentity?.isSuperAdmin) {
                setAdminTab('audit');
                setAdminDrawerOpen(true);
                void loadAdminDrawerData();
              } else if (teamIdentity?.isTeamMember) {
                setActiveTab('team_reports');
              } else {
                setActiveTab('analysis_history');
              }
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'team_reports' || activeTab === 'admin_prompt_archive')}
          >
            <BarChart3 className="w-4 h-4 shrink-0" />
            <span>Team Activity</span>
          </button>
        </div>

        {/* Section 4: Personal */}
        <div className="space-y-0.5">
          <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
            Personal
          </p>
          <button
            type="button"
            onClick={() => {
              setActiveTab('saved');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'saved')}
          >
            <Bookmark className="w-4 h-4 shrink-0" />
            <span>Saved Reports</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (teamIdentity?.isTeamMember) {
                setActiveTab('team_docs');
              } else {
                setHelpModalOpen(true);
              }
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'team_docs' || activeTab === 'admin_team_docs')}
          >
            <FileText className="w-4 h-4 shrink-0" />
            <span>Documentation</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab(teamIdentity?.isTeamMember ? 'team_prompts' : 'history');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'history' || activeTab === 'team_prompts')}
          >
            <History className="w-4 h-4 shrink-0" />
            <span>Prompt History</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('settings');
              setMobileNavOpen(false);
            }}
            className={navButtonClass(activeTab === 'settings')}
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>Settings</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAdminDrawerOpen(true);
              setMobileNavOpen(false);
              void loadAdminDrawerData();
            }}
            className={navButtonClass(false)}
          >
            <SlidersHorizontal className="w-4 h-4 shrink-0" />
            <span>Admin Controls</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setHelpModalOpen(true);
              setMobileNavOpen(false);
            }}
            className={navButtonClass(false)}
          >
            <HelpCircle className="w-4 h-4 shrink-0" />
            <span>Help</span>
          </button>
        </div>

        {/* Team Super Admin Extended Navigation */}
        {teamIdentity?.isSuperAdmin && (
          <div className="pt-2 border-t border-zinc-200/70 dark:border-[#272D36] space-y-0.5">
            <p className="px-2.5 pb-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              Team Admin
            </p>
            <button
              type="button"
              onClick={() => {
                setActiveTab('admin_team_docs');
                setMobileNavOpen(false);
              }}
              className={navButtonClass(activeTab === 'admin_team_docs')}
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>Team Documentation</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('admin_prompt_archive');
                setMobileNavOpen(false);
              }}
              className={navButtonClass(activeTab === 'admin_prompt_archive')}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Complete Prompt Archive</span>
            </button>
          </div>
        )}

        {/* Hierarchical Project File Explorer */}
        <div className="pt-2 border-t border-zinc-200/70 dark:border-[#272D36]">
          <div className="px-2 pb-1.5 flex items-center justify-between gap-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              Project Explorer
            </p>
            <div className="flex items-center gap-1.5">
              {codeFiles.length > 0 && (
                <>
                  <span className="text-[10.5px] font-mono-dev text-zinc-400 dark:text-[#9BA4B0] tabular-nums">
                    {codeFiles.length}
                  </span>
                  <button
                    type="button"
                    onClick={handleStartNewWorkspace}
                    title="Clear all workspace files"
                    aria-label="Clear workspace files"
                    className="p-0.5 rounded text-zinc-400 hover:text-rose-500 dark:hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </>
              )}
            </div>
          </div>
          <FileExplorerTree
            files={codeFiles}
            activeFilePath={activeTab === 'workspace' ? activeFilePath : null}
            findings={codeReport?.findings || []}
            report={codeReport}
            dirtyPaths={unsavedPaths}
            onSelectFile={(fp) => openFileTab(fp)}
            onCreateFile={(path) => void handleCreateWorkspaceFile(path)}
            onDeleteFile={(path) => void handleDeleteWorkspaceFile(path)}
            onRemoveFile={handleRemoveCodeFile}
            onResetFile={
              activeImport ? (path) => void handleResetWorkspaceFile(path) : undefined
            }
          />
        </div>

        {/* Previous Conversations */}
        <div className="pt-2 border-t border-zinc-200/70 dark:border-[#272D36]">
          <div className="px-2 pb-1 flex items-center justify-between gap-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              Previous conversations
            </p>
            <button
              type="button"
              onClick={() => setChatSearchOpen((prev) => !prev)}
              title="Search conversations"
              aria-label="Search conversations"
              className="p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-[#F4F6F8] cursor-pointer"
            >
              <Search className="w-3 h-3" />
            </button>
          </div>

          {chatSearchOpen && (
            <div className="px-1 pb-1.5">
              <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white dark:bg-[#0B0D10] border border-zinc-200 dark:border-[#272D36]">
                <input
                  type="text"
                  value={chatSearchQuery}
                  onChange={(e) => setChatSearchQuery(e.target.value)}
                  placeholder="Filter chats..."
                  autoFocus
                  className="w-full bg-transparent text-[11px] text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 focus:outline-none"
                />
                {chatSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setChatSearchQuery('')}
                    aria-label="Clear filter"
                    className="text-zinc-400 hover:text-zinc-700 dark:hover:text-[#F4F6F8] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {groupedConversations.length === 0 ? (
            <p className="px-2.5 py-1.5 text-[11.5px] text-zinc-400 dark:text-[#9BA4B0]">
              {chatSearchQuery.trim() ? 'No matching chats' : 'Your chats will appear here'}
            </p>
          ) : (
            <div className="space-y-3">
              {groupedConversations.map((group) => (
                <div key={group.label}>
                  <p className="px-2.5 pb-0.5 text-[10.5px] font-medium text-zinc-400 dark:text-[#9BA4B0]/70">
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
                          className={`group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] transition-colors cursor-pointer ${
                            selected
                              ? 'bg-zinc-200/80 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8] font-medium'
                              : 'text-zinc-700 dark:text-[#9BA4B0] hover:bg-zinc-200/50 dark:hover:bg-[#171B22]/60'
                          }`}
                        >
                          <span className="truncate flex-1">{conv.title}</span>
                          <button
                            type="button"
                            onClick={(e) => handleSidebarDeleteChat(conv.id, e)}
                            aria-label={`Delete ${conv.title}`}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-md text-zinc-400 hover:text-rose-500 transition-opacity cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Review History */}
        <div className="pt-2 border-t border-zinc-200/70 dark:border-[#272D36]">
          <p className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
            Review history
          </p>
          {reviewHistory.length === 0 ? (
            <p className="px-2.5 py-1.5 text-[11.5px] text-zinc-400 dark:text-[#9BA4B0]">
              No code scans saved yet
            </p>
          ) : (
            <div className="space-y-1">
              {reviewHistory.slice(0, 6).map((rev) => {
                const totalIssues =
                  rev.summaryCounts.critical +
                  rev.summaryCounts.high +
                  rev.summaryCounts.medium +
                  rev.summaryCounts.low;
                return (
                  <div
                    key={rev.scanId}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setActiveTab('analysis_history');
                      setMobileNavOpen(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        setActiveTab('analysis_history');
                        setMobileNavOpen(false);
                      }
                    }}
                    className="group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/60 dark:bg-[#171B22]/70 border border-zinc-200/60 dark:border-[#272D36] text-[11.5px] cursor-pointer hover:border-zinc-400 dark:hover:border-zinc-600"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-800 dark:text-[#F4F6F8] truncate">
                        {rev.sourceLabel}
                      </p>
                      <p className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
                        {rev.filesScanned} files · {totalIssues} findings
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteReviewEntry(rev.scanId, e)}
                      aria-label={`Delete review ${rev.sourceLabel}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-zinc-400 hover:text-rose-500 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Profile Footer */}
      <div className="p-2.5 border-t border-zinc-200/75 dark:border-[#272D36] space-y-2 shrink-0">
        {user.isGuest && (
          <button
            type="button"
            onClick={onSwitchToAccountAuth}
            className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] transition-colors cursor-pointer text-center"
          >
            Sign in to save account
          </button>
        )}

        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl hover:bg-zinc-200/50 dark:hover:bg-[#171B22] transition-colors">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-full bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-semibold flex items-center justify-center shrink-0">
              {initials || 'G'}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8] truncate">
                {user.name}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] truncate">
                {teamIdentity?.isSuperAdmin
                  ? `${teamIdentity.displayName} · Super Admin`
                  : teamIdentity?.isTeamMember
                    ? `${teamIdentity.displayName} · Team`
                    : user.isGuest
                      ? 'Guest session'
                      : user.email}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            title="Sign Out"
            aria-label="Sign Out"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-[#9BA4B0] dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-[#171B22] transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        <p className="px-2 text-[10px] text-zinc-400 dark:text-[#9BA4B0]/70 truncate">
          Built by students, for students · CodeCatalysts
        </p>
      </div>
    </div>
  );

  return (
    <div className="h-[100dvh] w-full bg-white dark:bg-[#0B0D10] text-zinc-900 dark:text-[#F4F6F8] flex overflow-hidden">
      {/* Hidden File Inputs for ZIP & Individual File Uploads */}
      <input
        ref={zipInputRef}
        type="file"
        multiple
        accept=".zip,application/zip,application/x-zip-compressed"
        onChange={handleZipSelected}
        className="hidden"
      />
      <input
        ref={filesInputRef}
        type="file"
        multiple
        onChange={handleIndividualFilesSelected}
        className="hidden"
      />

      {/* Desktop Left Sidebar OR Compact Icon Rail with Tooltips */}
      {sidebarOpen ? (
        <>
          <aside
            style={{ width: `${sidebarWidth}px` }}
            className="hidden lg:block shrink-0 h-full"
          >
            {sidebarContent}
          </aside>
          <div
            onPointerDown={startSidebarResize}
            title="Drag to resize navigation sidebar"
            className="hidden lg:block w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-sky-500/40 transition-colors"
          />
        </>
      ) : (
        <aside
          aria-label="Collapsed Navigation Rail"
          className="hidden lg:flex w-16 shrink-0 h-full flex-col items-center justify-between py-3 bg-[#f4f5f7] dark:bg-[#111419] border-r border-zinc-200/80 dark:border-[#272D36]"
        >
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="p-2.5 rounded-xl text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#171B22] cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleStartNewWorkspace}
              title="New workspace"
              aria-label="New workspace"
              className="p-2.5 rounded-xl text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#171B22] cursor-pointer"
            >
              <SquarePen className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              title="Overview"
              aria-label="Overview"
              className={`p-2.5 rounded-xl cursor-pointer ${
                activeTab === 'home'
                  ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8]'
                  : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('workspace')}
              title="Code Workspace"
              aria-label="Code Workspace"
              className={`p-2.5 rounded-xl cursor-pointer ${
                activeTab === 'workspace'
                  ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8]'
                  : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
              }`}
            >
              <Code2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => handleSelectAgentFocus('security')}
              title="Security Analysis"
              aria-label="Security Analysis"
              className="p-2.5 rounded-xl text-rose-400 hover:bg-zinc-200/60 dark:hover:bg-[#171B22] cursor-pointer"
            >
              <ShieldAlert className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('analysis_history')}
              title="Analysis History"
              aria-label="Analysis History"
              className={`p-2.5 rounded-xl cursor-pointer ${
                activeTab === 'analysis_history'
                  ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8]'
                  : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
              }`}
            >
              <Activity className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('repository')}
              title="Repository"
              aria-label="Repository"
              className={`p-2.5 rounded-xl cursor-pointer ${
                activeTab === 'repository'
                  ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8]'
                  : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
              }`}
            >
              <GitBranch className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              title="Settings"
              aria-label="Settings"
              className={`p-2.5 rounded-xl cursor-pointer ${
                activeTab === 'settings'
                  ? 'bg-zinc-200/85 dark:bg-[#171B22] text-zinc-950 dark:text-[#F4F6F8]'
                  : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setHelpModalOpen(true)}
              title="Help & Documentation"
              aria-label="Help"
              className="p-2.5 rounded-xl text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-[#171B22] cursor-pointer"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* Mobile Left Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/55 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-[285px] max-w-[85vw] h-full">{sidebarContent}</div>
        </div>
      )}

      {/* Main Content Area (Header + Central Studio + Right-Side Embedded AI Panel) */}
      <div className="flex-1 min-w-0 flex flex-col h-full">
        {/* Compact AI Studio Top Bar */}
        <header className="h-14 shrink-0 px-3 sm:px-4 border-b border-zinc-200/80 dark:border-[#272D36] bg-white/95 dark:bg-[#111419]/95 backdrop-blur-md flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              title="Open navigation"
              className="lg:hidden p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            {activeTab === 'workspace' ? (
              <div className="relative" ref={modelMenuRef}>
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.07] text-[14px] font-semibold text-zinc-900 dark:text-zinc-100 transition-colors cursor-pointer"
                >
                  <span>PRISM AI Studio</span>
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    {speed === 'fast' ? 'Fast' : 'Deep'}
                  </span>
                  <ChevronDown className="w-4 h-4 text-zinc-400" />
                </button>

                {modelMenuOpen && (
                  <div className="absolute left-0 top-11 z-40 w-72 rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#242428] shadow-xl p-1.5 space-y-1">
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
                            Low-latency streaming Gemini responses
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
                            Multi-step reasoning with live thinking notes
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
              <span className="px-2 text-[14px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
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
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
            >
              <AudioLines className="w-3.5 h-3.5" />
              <span>Voice</span>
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

        {/* Global Error / Recovery Strip */}
        {workspaceError && (
          <div className="mx-3 sm:mx-4 mt-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <span>{workspaceError}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={recoveringWorkspace}
                onClick={async () => {
                  guestRecoveryAttemptedRef.current = false;
                  if (user.isGuest && onRecoverGuestSession) {
                    setRecoveringWorkspace(true);
                    try {
                      const res = await onRecoverGuestSession();
                      if (res.ok) await loadWorkspaceData();
                      else if (res.error) setWorkspaceError(res.error);
                    } finally {
                      setRecoveringWorkspace(false);
                    }
                  } else {
                    await loadWorkspaceData();
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${recoveringWorkspace ? 'animate-spin' : ''}`} />
                <span>{recoveringWorkspace ? 'Retrying...' : 'Retry'}</span>
              </button>
              <button
                type="button"
                onClick={onSwitchToAccountAuth}
                className="px-3 py-1.5 rounded-lg border border-amber-500/35 hover:bg-amber-500/15 font-medium transition-colors cursor-pointer"
              >
                Sign in
              </button>
            </div>
          </div>
        )}

        {/* Active View Area */}
        <main className="flex-1 min-h-0 flex overflow-hidden">
          {activeTab === 'workspace' ? (
            /* Full-Width Code Workspace (Assistant floats cleanly in bottom-right) */
            <div className="flex-1 min-w-0 min-h-0 flex">
              <div className="flex flex-1 min-w-0 min-h-0 flex-col">
                <CodeEditorPane
                  sourceLabel={sourceLabel}
                  githubMeta={githubMeta}
                  files={codeFiles}
                  originalFiles={originalCodeFiles}
                  workspaceViewMode={workspaceViewMode}
                  onChangeWorkspaceViewMode={setWorkspaceViewMode}
                  openTabs={openTabs}
                  activeFilePath={activeFilePath}
                  highlightLine={highlightLine}
                  selectedFinding={selectedFinding}
                  report={codeReport}
                  analyzing={analyzingCode}
                  demoLoading={demoLoading}
                  analysisError={analysisError}
                  fixPreview={fixPreview}
                  generatingFixId={generatingFixId}
                  fixError={fixError}
                  unsavedPaths={unsavedPaths}
                  autoSaveEnabled={autoSaveEnabled}
                  savingWorkspace={savingWorkspace}
                  saveError={saveError}
                  lastSavedAt={lastSavedAt}
                  onSaveWorkspace={() => void handleSaveWorkspace()}
                  onToggleAutoSave={() => setAutoSaveEnabled((prev) => !prev)}
                  onOpenGitSync={() => {
                    void getGitHubStatus().then((s) => setGhStatus(s)).catch(() => {});
                    setGitSyncOpen(true);
                  }}
                  fixLedger={fixLedger}
                  repairBatchProgress={repairBatchProgress}
                  preferredAgentFilter={preferredAgentFilter}
                  onSelectTab={(path) => openFileTab(path)}
                  onCloseTab={closeFileTab}
                  onUpdateFileContent={(path, nextContent) => {
                    setCodeFiles((prev) =>
                      prev.map((f) =>
                        f.path === path
                          ? { ...f, content: nextContent, size: nextContent.length, changed: true }
                          : f,
                      ),
                    );
                    setUnsavedPaths((prev) => new Set(prev).add(path));
                  }}
                  onTriggerImport={handleTriggerImport}
                  onUploadFiles={(fl) => void handleUploadFileList(fl)}
                  uploadProgress={uploadProgress}
                  uploadNotice={uploadNotice}
                  onDismissUploadNotice={() => setUploadNotice(null)}
                  onRunCodeReview={() => void handleRunCodeReview()}
                  onRunDemoReview={(focus) => void handleRunDemoReview(focus)}
                  onResetWorkspace={handleStartNewWorkspace}
                  onSelectFinding={(finding) => {
                    setSelectedFinding(finding);
                    openFileTab(finding.filePath, finding.startLine);
                  }}
                  onRequestFix={(finding, opts) => void handleRequestFix(finding, opts)}
                  onConfirmApplyFix={(fix) => void handleConfirmApplyFix(fix)}
                  onRejectFix={handleRejectFix}
                  onDiscardFix={() => {
                    setFixPreview(null);
                    setFixError(null);
                  }}
                  onPreviewStoredFix={(fix) => {
                    setFixPreview(fix);
                    openFileTab(fix.filePath, fix.startLine);
                  }}
                  onRepairAllFindings={() => void handleRepairAllFindings()}
                  onCancelRepairBatch={handleCancelRepairBatch}
                  onApplyBatchFixes={(fixes) => void handleApplyBatchFixes(fixes)}
                  onRevertFileToOriginal={handleRevertFileToOriginal}
                  onResetRepairWorkspace={handleResetRepairWorkspace}
                  onDownloadSingleFile={handleDownloadSingleFile}
                  onDownloadRepairedZip={handleDownloadRepairedZip}
                  onAskAiAboutFinding={handleAskAiAboutFinding}
                  onOpenVoiceMode={handleOpenVoiceMode}
                  onOpenVoiceSettings={() => setActiveTab('settings')}
                  onSubmitInitialPrompt={(txt, pm) => void handleSubmitInitialPrompt(txt, pm)}
                  onPublishPrReview={publishGitHubPrReview}
                />
              </div>
            </div>
          ) : (
            <div className="flex-1 min-w-0 overflow-y-auto">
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

              {(activeTab === 'repository' ||
                activeTab === 'pull_requests' ||
                activeTab === 'github_integration') && (
                <RepositoryHubView
                  mode={activeTab}
                  githubMeta={githubMeta}
                  files={codeFiles}
                  onImportGitHub={(prMode) => {
                    setGithubError(null);
                    setGithubModalPrMode(Boolean(prMode));
                    setGithubModalOpen(true);
                  }}
                  onImportDiff={() => handleTriggerImport('diff')}
                  onOpenWorkspace={() => setActiveTab('workspace')}
                />
              )}

              {activeTab === 'analysis_history' && (
                <AnalysisHistoryView
                  reviews={reviewHistory}
                  onLoadReview={(entry) => {
                    setSourceLabel(entry.sourceLabel);
                    setActiveTab('workspace');
                  }}
                  onDeleteReview={(scanId) => {
                    void deleteCodeReview(scanId).then(() =>
                      setReviewHistory((prev) => prev.filter((r) => r.scanId !== scanId)),
                    );
                  }}
                  onRunNewScan={() => setActiveTab('workspace')}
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
                  isSuperAdmin={Boolean(teamIdentity?.isSuperAdmin)}
                  signingOut={signingOut}
                  onUserUpdated={onUserUpdated}
                  onHistoryCleared={() => {
                    setConversations([]);
                    setActiveConversationId(null);
                    refreshSummaryAndLists();
                  }}
                  onSignOut={onSignOut}
                  onSwitchToAccountAuth={onSwitchToAccountAuth}
                  onReplayIntro={onReplayIntro}
                  onGroqSettingsChanged={() => {
                    void fetchAiProviders(true).then((list) => setAdminProviders(list)).catch(() => {});
                    void fetchGroqSettings().then((s) => setGroqSettings(s)).catch(() => {});
                  }}
                />
              )}

              {(activeTab === 'team_docs' ||
                activeTab === 'team_tasks' ||
                activeTab === 'team_reports' ||
                activeTab === 'admin_team_docs') &&
                teamIdentity?.isTeamMember && (
                  <TeamDocsView
                    mode={
                      activeTab === 'team_tasks'
                        ? 'my_tasks'
                        : activeTab === 'team_reports'
                          ? 'my_reports'
                          : activeTab === 'admin_team_docs'
                            ? 'admin_team_docs'
                            : 'my_docs'
                    }
                    identity={teamIdentity}
                    projects={projects}
                    onTasksChanged={() => {
                      if (teamIdentity.memberKey) {
                        void fetchTeamTasks(teamIdentity.memberKey)
                          .then((tasks) => setTeamTasks(tasks))
                          .catch(() => {});
                      }
                    }}
                  />
                )}

              {(activeTab === 'team_prompts' || activeTab === 'admin_prompt_archive') &&
                teamIdentity?.isTeamMember && (
                  <PromptArchiveView
                    mode={
                      activeTab === 'admin_prompt_archive' ? 'complete_archive' : 'my_prompts'
                    }
                    identity={teamIdentity}
                  />
                )}
            </div>
          )}
        </main>

        {/* Mobile Bottom Navigation Bar (>= 44px touch targets) */}
        <nav
          aria-label="Mobile workspace bar"
          className="lg:hidden shrink-0 border-t border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] grid grid-cols-4"
        >
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              activeTab === 'workspace'
                ? 'text-sky-500'
                : 'text-zinc-500 dark:text-[#9BA4B0]'
            }`}
          >
            <Code2 className="w-4 h-4" />
            <span>Code</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('workspace');
              setPreferredAgentFilter('all');
            }}
            className="min-h-[46px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-zinc-500 dark:text-[#9BA4B0] cursor-pointer"
          >
            <ShieldAlert className="w-4 h-4" />
            <span>Findings</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setAssistantView((prev) => (prev === 'open' ? 'minimized' : 'open'))
            }
            className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              assistantView === 'open'
                ? 'text-sky-500'
                : 'text-zinc-500 dark:text-[#9BA4B0]'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>AI Chat</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="min-h-[46px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-zinc-500 dark:text-[#9BA4B0] cursor-pointer"
          >
            <FolderTree className="w-4 h-4" />
            <span>Explorer</span>
          </button>
        </nav>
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
              syncImportToStudioWorkspace(detail, paths);
              setActiveTab('workspace');
            }}
            onRunCodeReview={async (detail, paths) => {
              setActiveImport(detail);
              setSelectedImportPaths(paths);
              syncImportToStudioWorkspace(detail, paths);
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

      {/* Persistent Floating PRISM AI Chat Window & Circular Trigger (Available Across All Pages) */}
      <div
        data-testid="floating-assistant-window"
        aria-hidden={assistantView !== 'open'}
        className={
          assistantView === 'open'
            ? 'fixed z-40 bottom-[60px] left-3 right-3 sm:left-auto sm:right-5 lg:bottom-5 h-[min(520px,calc(100dvh-7.5rem))] sm:w-[384px] rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#0B0D10] shadow-[0_20px_50px_rgba(0,0,0,0.2)] dark:shadow-[0_20px_50px_rgba(0,0,0,0.65)] flex flex-col overflow-hidden transition-all duration-150'
            : 'hidden pointer-events-none'
        }
      >
        <AiWorkspaceView
          user={user}
          conversations={conversations}
          projects={projects}
          activeConversationId={activeConversationId}
          selectedProjectId={selectedProjectId}
          speed={speed}
          mode={mode}
          providerMode={providerMode}
          voiceModalOpen={voiceModalOpen}
          embedded={true}
          floating={true}
          studioContext={studioContext}
          studioFiles={codeFiles}
          onApplyMultiFilePatches={handleApplyPatchPlan}
          activeImport={activeImport}
          selectedImportPaths={selectedImportPaths}
          onSetImportContext={(detail, paths) => {
            setActiveImport(detail);
            setSelectedImportPaths(paths);
            if (detail) {
              syncImportToStudioWorkspace(detail, paths);
            }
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
              // CodeReviewDashboard displays error cleanly
            }
          }}
          teamTasks={teamTasks}
          selectedTaskId={selectedTaskId}
          pendingQuickPrompt={pendingQuickPrompt}
          onModeChange={setMode}
          onSpeedChange={setSpeed}
          onProviderModeChange={setProviderMode}
          onVoiceModalChange={setVoiceModalOpen}
          onClearPendingQuickPrompt={() => setPendingQuickPrompt(null)}
          onSelectConversation={setActiveConversationId}
          onSelectProject={setSelectedProjectId}
          onSelectTask={setSelectedTaskId}
          onOpenVoiceSettings={() => {
            setAssistantView('minimized');
            setActiveTab('settings');
          }}
          onMinimize={() => setAssistantView('minimized')}
          onClose={() => setAssistantView('closed')}
          onStreamingStateChange={setAssistantStreaming}
          onWorkspaceMutated={refreshSummaryAndLists}
          onConversationUpdated={handleConversationUpdated}
        />
      </div>

      {assistantView !== 'open' && (
        <div className="fixed z-40 bottom-[60px] right-4 lg:bottom-5 lg:right-5 group">
          <button
            type="button"
            data-testid="floating-assistant-trigger"
            onClick={() => setAssistantView('open')}
            title={assistantView === 'minimized' ? 'Resume PRISM AI' : 'Ask PRISM AI'}
            aria-label={assistantView === 'minimized' ? 'Resume PRISM AI' : 'Ask PRISM AI'}
            className="relative w-12 h-12 rounded-full border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-[0_8px_24px_rgba(0,0,0,0.16)] dark:shadow-[0_10px_28px_rgba(0,0,0,0.55)] hover:scale-105 hover:border-sky-500/50 active:scale-95 transition-all flex items-center justify-center cursor-pointer"
          >
            <PrismLogoMark className="w-6 h-6" />
            {(assistantView === 'minimized' || assistantStreaming) && (
              <span
                className={`absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-[#171B22] ${
                  assistantStreaming ? 'bg-sky-500 animate-pulse' : 'bg-emerald-500'
                }`}
              />
            )}
          </button>
          <span
            role="tooltip"
            className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 hidden sm:block absolute right-14 top-1/2 -translate-y-1/2 whitespace-nowrap px-2.5 py-1 rounded-lg bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-medium shadow-lg"
          >
            {assistantView === 'minimized' ? 'Resume PRISM AI' : 'Ask PRISM AI'}
          </span>
        </div>
      )}

      <HelpModal open={helpModalOpen} onClose={() => setHelpModalOpen(false)} />

      {/* Studio Import Modals */}
      <ImportGitHubModal
        open={githubModalOpen}
        defaultPullMode={githubModalPrMode}
        loading={githubImporting}
        error={githubError}
        onClose={() => setGithubModalOpen(false)}
        onSubmit={(payload) => void handleGitHubImportSubmit(payload)}
      />

      <PasteCodeModal
        open={pasteModalOpen}
        onClose={() => setPasteModalOpen(false)}
        onSubmit={(file) => void handlePasteCodeSubmit(file)}
      />

      <ImportDiffModal
        open={diffModalOpen}
        loading={diffLoading}
        error={diffError}
        onClose={() => setDiffModalOpen(false)}
        onParseDiff={(txt) => void handleParseDiffSubmit(txt)}
        onSwitchToGitHubPr={() => {
          setGithubError(null);
          setGithubModalPrMode(true);
          setGithubModalOpen(true);
        }}
      />

      <OpenProjectModal
        open={openProjectModalOpen}
        projects={projects}
        onClose={() => setOpenProjectModalOpen(false)}
        onSelectProject={(proj) => handleOpenProjectInWorkspace(proj.id)}
      />

      <GitSyncDrawer
        open={gitSyncOpen}
        importDetail={activeImport}
        githubConnected={Boolean(ghStatus?.connected)}
        githubUsername={ghStatus?.username ?? null}
        onClose={() => setGitSyncOpen(false)}
        onWorkspaceUpdated={(updated) => {
          setActiveImport(updated);
          syncImportToStudioWorkspace(updated, selectedImportPaths);
        }}
      />

      {/* Embedded Admin Controls Drawer (preserves active workspace state) */}
      {adminDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[1px]">
          <div className="w-full max-w-lg h-full bg-white dark:bg-[#111318] border-l border-zinc-200 dark:border-[#2A2E37] shadow-2xl p-5 flex flex-col justify-between overflow-y-auto">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-500" />
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                    Admin Controls &amp; 7-Provider Pipeline
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setAdminDrawerOpen(false)}
                  aria-label="Close admin controls"
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3.5 space-y-1.5 text-xs">
                <p className="font-semibold text-zinc-900 dark:text-white">Session &amp; Identity</p>
                <p className="text-zinc-600 dark:text-zinc-300">
                  Account: {user.name} ({user.isGuest ? 'Guest mode' : user.email})
                </p>
                {teamIdentity?.isTeamMember && (
                  <p className="text-emerald-600 dark:text-emerald-400 font-medium">
                    Team Role: {teamIdentity.displayName} ({teamIdentity.code}) ·{' '}
                    {teamIdentity.isSuperAdmin ? 'Super Admin (Full Control)' : 'Team Member'}
                  </p>
                )}
                <p className="text-zinc-500 dark:text-zinc-400">
                  Files in studio: {codeFiles.length} · Saved code scans: {reviewHistory.length}
                </p>
              </div>

              {teamIdentity?.isSuperAdmin && (
                <div className="flex items-center gap-1 p-1 rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-zinc-100 dark:bg-[#0B0D10] text-xs">
                  <button
                    type="button"
                    onClick={() => setAdminTab('providers')}
                    className={`flex-1 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                      adminTab === 'providers'
                        ? 'bg-white dark:bg-[#1A1D23] text-zinc-950 dark:text-white shadow-sm'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                  >
                    7 AI Providers
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdminTab('audit')}
                    className={`flex-1 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                      adminTab === 'audit'
                        ? 'bg-white dark:bg-[#1A1D23] text-zinc-950 dark:text-white shadow-sm'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                  >
                    Prompt Audit Logs
                  </button>
                </div>
              )}

              {providerNotice && (
                <div className="px-3 py-2 rounded-xl border border-sky-500/30 bg-sky-500/10 text-xs text-sky-700 dark:text-sky-300">
                  {providerNotice}
                </div>
              )}

              {adminTab === 'audit' && teamIdentity?.isSuperAdmin ? (
                <div className="space-y-3 text-xs">
                  <div className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="font-semibold text-zinc-900 dark:text-white">
                        Admin Prompt Audit Rule (V2 Rebuild)
                      </p>
                      <span className="text-[10.5px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                        IST Recorded
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Every code edit records Prompt ID, Member, Module, File path, and awaits Admin approval or revert.
                    </p>
                  </div>

                  {[
                    {
                      id: 'PRISM-PROMPT-RESTORE-OLD-INTRO-001',
                      who: 'Priyatham (Admin)',
                      when: '16 Dec 2026 · 20:40 PST',
                      module: 'Intro Restoration (Frozen)',
                      prompt:
                        'RESTORE OLD FIRST INTRO ONLY — Reverted src/components/PrismIntroPage.tsx, src/App.tsx, and src/index.css intro animations to priyatham001/prism.ai commit d16f03455af19ea0f11465c2d6b7618c4ffcdf1d (intro source commit 38e21e5224c7912836dd7e0339efe060b998bf80) and froze PrismIntroPage.tsx.',
                      filesCount: 3,
                      linesDelta: 'Restored 100% original intro',
                    },
                    {
                      id: 'PRISM-PROMPT-001',
                      who: 'Priyatham (Super Admin)',
                      when: '16 Dec 2026 · 20:35 IST',
                      module: 'AI Fallback Pipeline & Demo Studio',
                      prompt:
                        'PRISM AI — COMPLETE FIX + REBUILD FOR HACKOVERFLOW 2K26 (ADMIN: PRIYATHAM) - UPDATED V2: 7 provider fallback order (Gemini -> Groq -> SambaNova -> OpenRouter -> Mistral -> Cloudflare -> NVIDIA), Google AI Studio dark UI, Accept/Reject human controls.',
                      filesCount: 19,
                      linesDelta: '+1,420 / -310',
                    },
                    ...auditLogs.slice(0, 8).map((log, i) => ({
                      id: `PRISM-AUDIT-${String(i + 2).padStart(3, '0')}`,
                      who: log.actorName || 'Priyatham',
                      when: new Date(log.createdAt).toLocaleString(),
                      module: log.targetType,
                      prompt: log.summary,
                      filesCount: 1,
                      linesDelta: log.action,
                    })),
                  ].map((entry) => {
                    const status = promptAuditDecisions[entry.id] || 'pending';
                    return (
                      <div
                        key={entry.id}
                        className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-white dark:bg-[#1A1D23] p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-dev text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                            {entry.id}
                          </span>
                          <span className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
                            {entry.when}
                          </span>
                        </div>
                        <p className="text-[11px] font-medium text-zinc-900 dark:text-white">
                          {entry.who} · {entry.module}
                        </p>
                        <p className="text-[11px] text-zinc-600 dark:text-zinc-300 leading-relaxed line-clamp-3">
                          {entry.prompt}
                        </p>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="text-[10.5px] font-mono-dev text-zinc-400">
                            {entry.filesCount} files · {entry.linesDelta}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setPromptAuditDecisions((prev) => ({
                                  ...prev,
                                  [entry.id]: 'approved',
                                }))
                              }
                              className={`px-2 py-1 rounded-lg text-[10.5px] font-medium border cursor-pointer ${
                                status === 'approved'
                                  ? 'border-emerald-500 bg-emerald-600 text-white'
                                  : 'border-zinc-200 dark:border-[#2A2E37] text-zinc-700 dark:text-zinc-200 hover:border-emerald-500/40'
                              }`}
                            >
                              {status === 'approved' ? 'Approved' : 'Approve Change'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setPromptAuditDecisions((prev) => ({
                                  ...prev,
                                  [entry.id]: 'reverted',
                                }))
                              }
                              className={`px-2 py-1 rounded-lg text-[10.5px] font-medium border cursor-pointer ${
                                status === 'reverted'
                                  ? 'border-rose-500 bg-rose-600 text-white'
                                  : 'border-zinc-200 dark:border-[#2A2E37] text-zinc-700 dark:text-zinc-200 hover:border-rose-500/40'
                              }`}
                            >
                              {status === 'reverted' ? 'Reverted' : 'Revert Change'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  {groqSettings && (
                    <div className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3.5 space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <p className="font-semibold text-zinc-900 dark:text-white">
                          Silent Fallback Order
                        </p>
                        <span className="text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
                          30s / provider · 90s cap
                        </span>
                      </div>
                      <p className="text-[11px] font-mono-dev text-zinc-500 dark:text-zinc-400">
                        Gemini → Groq → SambaNova → OpenRouter → Mistral → Cloudflare → NVIDIA
                      </p>
                    </div>
                  )}

                  {teamIdentity?.isSuperAdmin && managedProviders.length > 0 ? (
                    <div className="space-y-2.5 text-xs">
                      {managedProviders.map((prov) => {
                        const isBusy = providerBusyId === prov.id;
                        return (
                          <div
                            key={prov.id}
                            className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-white dark:bg-[#1A1D23] p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-zinc-900 dark:text-white truncate">
                                    {prov.name}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-[#0B0D10] border border-zinc-200 dark:border-[#2A2E37] text-[10px] text-zinc-600 dark:text-zinc-300">
                                    {prov.roleLabel}
                                  </span>
                                </div>
                                <p className="text-[10.5px] font-mono-dev text-zinc-400 truncate mt-0.5">
                                  {prov.model} {prov.maskedKey ? `· ${prov.maskedKey}` : ''}
                                </p>
                              </div>

                              <button
                                type="button"
                                role="switch"
                                aria-checked={prov.enabled}
                                disabled={isBusy}
                                onClick={() => void handleToggleManagedProvider(prov)}
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                                  prov.enabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
                                }`}
                              >
                                <span
                                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                    prov.enabled ? 'translate-x-4.5' : 'translate-x-1'
                                  }`}
                                />
                              </button>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <input
                                type="password"
                                autoComplete="off"
                                value={providerKeyInputs[prov.id] || ''}
                                onChange={(e) =>
                                  setProviderKeyInputs((prev) => ({
                                    ...prev,
                                    [prov.id]: e.target.value,
                                  }))
                                }
                                placeholder={`Optional ${prov.envVar} override...`}
                                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#0B0D10] text-[11px] font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none"
                              />
                              {(providerKeyInputs[prov.id] || '').trim() && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleSaveProviderKey(prov.id)}
                                  className="px-2.5 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                                >
                                  Save
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleTestManagedProvider(prov.id)}
                                className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#2A2E37] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#22262E] cursor-pointer disabled:opacity-50 shrink-0"
                              >
                                {isBusy ? 'Testing...' : 'Test'}
                              </button>
                            </div>

                            <div className="flex items-center justify-between text-[10.5px]">
                              <span
                                className={`font-medium ${
                                  prov.status === 'connected' || prov.status === 'ready'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : prov.status === 'failed'
                                      ? 'text-rose-500'
                                      : 'text-zinc-400'
                                }`}
                              >
                                {prov.status === 'connected'
                                  ? `Connected${prov.lastLatencyMs ? ` (${prov.lastLatencyMs}ms)` : ''}`
                                  : prov.status === 'ready'
                                    ? 'Ready (.env)'
                                    : prov.status === 'disabled'
                                      ? 'Disabled'
                                      : prov.status === 'failed'
                                        ? `Failed: ${prov.lastError || 'Check key'}`
                                        : 'Key not configured'}
                              </span>
                              <span className="text-zinc-400">{prov.keySource}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <p className="font-semibold text-zinc-900 dark:text-white">
                          Provider Execution Health
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            void fetchAiProviders(true).then((list) => setAdminProviders(list))
                          }
                          className="text-[11px] text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                        >
                          Refresh
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {adminProviders.map((prov) => (
                          <div
                            key={prov.id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-white/[0.03]"
                          >
                            <div>
                              <p className="font-medium text-zinc-800 dark:text-zinc-200">
                                {prov.label}
                              </p>
                              <p className="text-[10.5px] font-mono-dev text-zinc-400">
                                {prov.model}
                              </p>
                            </div>
                            <span
                              className={`text-[11px] font-medium ${
                                prov.configured
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-zinc-400'
                              }`}
                            >
                              {prov.status === 'connected'
                                ? 'Connected'
                                : prov.status === 'ready'
                                  ? 'Ready'
                                  : 'Not configured'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="pt-4 mt-4 border-t border-zinc-200 dark:border-[#2A2E37] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setAdminDrawerOpen(false);
                  setActiveTab('settings');
                }}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#2A2E37] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-[#1A1D23] cursor-pointer"
              >
                Open Full Settings
              </button>
              <button
                type="button"
                onClick={() => setAdminDrawerOpen(false)}
                className="px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
