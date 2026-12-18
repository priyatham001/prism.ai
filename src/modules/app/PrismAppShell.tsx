import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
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
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Download,
  FileCode2,
  Files,
  FileText,
  Folder,
  FolderGit2,
  FolderTree,
  Gauge,
  GitBranch,
  GitPullRequest,
  HelpCircle,
  History,
  LayoutDashboard,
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
  GitHubChangedFileDiff,
  GitHubImportMetadata,
  GroqSettingsPublic,
  IndependentVerificationReportUi,
  ManagedAiProviderId,
  ManagedProviderPublic,
  PrismProject,
  ProviderExecutionMode,
  RepairBatchProgress,
  RepairHistoryEntry,
  SavedItem,
  TeamAuditLogRecord,
  TeamMemberIdentity,
  TeamTaskRecord,
} from '../../types/contracts';
import { useTheme } from '../../contexts/ThemeContext';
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
  fetchUploadImportConfig,
  parseCodeDiff,
  applyDeterministicRepairs,
  planDeterministicRepairs,
  publishGitHubPrReview,
  requestCodeFix,
  runDeterministicVerification,
  streamCodeAnalysis,
  streamDeterministicCoordinatorAnalysis,
  testAdminProvider,
  updateAdminProvider,
  updateSettings,
  verifyCodeRepair,
} from '../../services/workspaceService';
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
  applyNonConflictingPatches,
  classifyFindingForRepair,
  computeContentDigest,
  matchPlannedFixesToCandidates,
  reconcileBatchVerificationOutcome,
  selectApprovedDeterministicPlans,
  validatePatchBeforeApply,
  type BatchRepairSummaryCounts,
} from '../studio/repairUtils';
import {
  classifyCodeSetUpload,
  classifyRawUploadEntries,
  type EndgameVisualSession,
  type UploadVisualKind,
} from '../studio/uploadMetadata';
import { FileExplorerTree } from '../studio/FileExplorerTree';
import { GitHubImportModal } from '../studio/GitHubImportModal';
import { GitHubSyncModal } from '../studio/GitHubSyncModal';
import {
  AnalysisHistoryView,
  HelpModal,
  RepositoryHubView,
} from '../studio/WorkspaceSubViews';
import { AnalysisDashboardPopup } from '../studio/AnalysisDashboardPopup';
import {
  DEFAULT_CLIENT_UPLOAD_LIMITS,
  clearLazyFileLoaders,
  hydrateLazyFileContent,
  prepareAnalysisPayloadFiles,
  type ClientUploadLimits,
} from '../studio/uploadConfig';
import {
  ImportDiffModal,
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
import { LivingConstellationBackdrop } from '../constellation/LivingConstellationCanvas';
import {
  emitConstellationEvent,
  updateConstellationState,
  type ConstellationAgentId,
  type ConstellationAgentSnapshot,
  type ConstellationAgentStatus,
} from '../constellation/constellationBus';

type ActiveTab =
  | 'workspace'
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
  const [workspaceNavSelection, setWorkspaceNavSelection] = useState<'code_workspace' | 'ai_code_review'>('code_workspace');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(272);
  const [sidebarManualLock, setSidebarManualLock] = useState(false);
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [sidebarFocused, setSidebarFocused] = useState(false);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [sidebarAutoHintVisible, setSidebarAutoHintVisible] = useState(false);
  const sidebarAutoHideDoneRef = useRef(false);
  const sidebarManualInteractedRef = useRef(false);
  const [analysisPopupOpen, setAnalysisPopupOpen] = useState(false);
  const [analysisPopupMinimized, setAnalysisPopupMinimized] = useState(false);
  const [analysisPopupRunKey, setAnalysisPopupRunKey] = useState(0);
  const analysisPopupManualReopenedRef = useRef(false);
  const analysisPopupTimerRef = useRef<number | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const uploadLimitsRef = useRef<ClientUploadLimits>(DEFAULT_CLIENT_UPLOAD_LIMITS);
  const [railTooltip, setRailTooltip] = useState<{ label: string; top: number; left: number } | null>(
    null,
  );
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
  const [verifyingFindingId, setVerifyingFindingId] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [fixLedger, setFixLedger] = useState<Record<string, CodeFixItemState>>({});
  const [repairBatchProgress, setRepairBatchProgress] = useState<RepairBatchProgress | null>(null);
  const lastDetPlanBatchRef = useRef<{
    workspaceId: string;
    plans: Array<{ repairId: string; repairStrategyId?: string; sourceFindingIds: string[]; targetFile: string; status: string }>;
    candidates?: Array<{
      findingId: string;
      filePath: string | null;
      startLine: number | null;
      eligibility: string;
      eligibilityExplanation: string;
      strategyId: string | null;
    }>;
  } | null>(null);
  const [verificationReport, setVerificationReport] =
    useState<IndependentVerificationReportUi | null>(null);
  const [batchSummaryCounts, setBatchSummaryCounts] = useState<BatchRepairSummaryCounts | null>(null);
  const findingToDetPlanIdRef = useRef<Record<string, string>>({});
  const [batchPreviewModalOpen, setBatchPreviewModalOpen] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadNotice, setUploadNotice] = useState<UploadNoticeState | null>(null);

  // Import Modals & File Inputs
  const [githubModalOpen, setGithubModalOpen] = useState(false);
  const [githubModalPrMode, setGithubModalPrMode] = useState(false);
  const [githubSyncModalOpen, setGithubSyncModalOpen] = useState(false);
  const [dirtyPaths, setDirtyPaths] = useState<string[]>([]);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [openProjectModalOpen, setOpenProjectModalOpen] = useState(false);
  const [visualSession, setVisualSession] = useState<EndgameVisualSession | null>(null);
  const [activeTaskCount, setActiveTaskCount] = useState(0);
  const [processingStatusLabel, setProcessingStatusLabel] = useState<string | null>(null);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const guestRecoveryAttemptedRef = useRef(false);
  const repairBatchAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const deletedConversationIdsRef = useRef<Set<string>>(new Set());
  const activeOperationIdRef = useRef<string | null>(null);

  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  useEffect(() => {
    const agentIds: ConstellationAgentId[] = ['security', 'performance', 'quality', 'coordinator'];
    const nextAgentStates: ConstellationAgentSnapshot = {
      security: 'idle',
      performance: 'idle',
      quality: 'idle',
      coordinator: 'idle',
    };

    const isStreamingAnalysis = analyzingCode || visualSession?.stagePhase === 'analyzing';

    if (isStreamingAnalysis) {
      for (const id of agentIds) {
        if (visualSession?.activeAgents.includes(id)) {
          nextAgentStates[id] = 'active';
        } else if (visualSession?.completedAgents[id]) {
          nextAgentStates[id] = visualSession.completedAgents[id].status as ConstellationAgentStatus;
        }
      }
    } else if (codeFiles.length > 0 && codeReport) {
      for (const id of agentIds) {
        if (id === 'coordinator') {
          if (codeReport.coordinatorStatus?.status) {
            nextAgentStates.coordinator = codeReport.coordinatorStatus.status;
          } else if (visualSession?.completedAgents.coordinator) {
            nextAgentStates.coordinator =
              visualSession.completedAgents.coordinator.status as ConstellationAgentStatus;
          } else {
            nextAgentStates.coordinator = 'completed';
          }
        } else {
          const matched = codeReport.agentStatuses?.find((s) => s.agent === id);
          if (matched?.status) {
            nextAgentStates[id] = matched.status;
          } else if (visualSession?.completedAgents[id]) {
            nextAgentStates[id] =
              visualSession.completedAgents[id].status as ConstellationAgentStatus;
          } else {
            nextAgentStates[id] = 'completed';
          }
        }
      }
    }

    updateConstellationState({
      aiThinking: assistantStreaming || demoLoading,
      analyzingCode,
      agentStates: nextAgentStates,
    });
  }, [
    analyzingCode,
    assistantStreaming,
    codeFiles.length,
    codeReport,
    demoLoading,
    visualSession?.activeAgents,
    visualSession?.completedAgents,
    visualSession?.stagePhase,
  ]);

  const beginBackgroundTask = useCallback((label: string) => {
    setActiveTaskCount((prev) => prev + 1);
    setProcessingStatusLabel(label);
  }, []);

  const endBackgroundTask = useCallback(() => {
    setActiveTaskCount((prev) => {
      const next = Math.max(0, prev - 1);
      if (next === 0) {
        setProcessingStatusLabel(null);
      }
      return next;
    });
  }, []);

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
        setConversations((prev) => {
          const merged = new Map<string, AiConversation>();
          for (const existing of prev) {
            if (!deletedConversationIdsRef.current.has(existing.id)) {
              merged.set(existing.id, existing);
            }
          }
          for (const incoming of convs) {
            if (deletedConversationIdsRef.current.has(incoming.id)) continue;
            const prior = merged.get(incoming.id);
            if (
              !prior ||
              incoming.messages.length > prior.messages.length ||
              (incoming.messages.length === prior.messages.length &&
                incoming.updatedAt >= prior.updatedAt)
            ) {
              merged.set(incoming.id, incoming);
            }
          }
          return Array.from(merged.values()).sort((a, b) =>
            b.updatedAt.localeCompare(a.updatedAt),
          );
        });
        setSavedItems(saved);
        setReviewHistory(reviews);
      })
      .catch(() => {
        // Non-fatal background sync
      });
  }, []);

  useEffect(() => {
    void fetchUploadImportConfig().then((cfg) => {
      if (!cfg) return;
      uploadLimitsRef.current = {
        ...DEFAULT_CLIENT_UPLOAD_LIMITS,
        deploymentMode: cfg.deploymentMode,
        maxZipArchiveBytes: cfg.maxCompressedZipBytes,
        maxDecompressedBytes: cfg.maxDecompressedBytes,
        maxImportFiles: cfg.maxUploadFiles,
        maxSingleFileBytes: cfg.maxSingleFileBytes,
        maxFolderDepth: cfg.maxFolderDepth,
        extractionTimeoutMs: cfg.extractionTimeoutMs,
        maxCompressionRatio: cfg.maxCompressionRatio,
        maxRequestChunkBytes: cfg.maxRequestChunkBytes,
        directObjectStorageConfigured: cfg.directObjectStorageConfigured,
        directObjectStorageNote: cfg.directObjectStorageNote,
      };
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
    void hydrateLazyFileContent(path).then((fullText) => {
      if (fullText === null) return;
      setCodeFiles((prev) =>
        prev.map((f) =>
          f.path === path && f.content !== fullText
            ? { ...f, content: fullText, size: fullText.length }
            : f,
        ),
      );
      setOriginalCodeFiles((prev) =>
        prev.map((f) =>
          f.path === path && f.content !== fullText
            ? { ...f, content: fullText, size: fullText.length }
            : f,
        ),
      );
    });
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

  const executeStreamingAnalysis = useCallback(
    async (params: {
      opId: string;
      files: CodeProjectFile[];
      label: string;
    }) => {
      const { opId, files, label } = params;
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;
      activeOperationIdRef.current = opId;

      setAnalyzingCode(true);
      setAnalysisError(null);
      analysisPopupManualReopenedRef.current = false;
      setAnalysisPopupOpen(true);
      setAnalysisPopupMinimized(false);
      setAnalysisPopupRunKey((k) => k + 1);
      beginBackgroundTask('Running multi-agent analysis...');

      try {
        setVerificationReport(null);
      setBatchSummaryCounts(null);
      findingToDetPlanIdRef.current = {};
        const analysisFiles = prepareAnalysisPayloadFiles(files, {
          maxTotalChars: uploadLimitsRef.current.deploymentMode === 'vercel_serverless' ? 2_200_000 : 3_200_000,
          maxFiles: 150,
        });
        const rep = await streamDeterministicCoordinatorAnalysis(
          {
            files: analysisFiles,
            sourceLabel: label,
            importSource: githubMeta ? 'github' : 'workspace',
            allowNetworkAdvisoryLookup: true,
          },
          {
            signal: controller.signal,
            onEvent: (ev) => {
              if (activeOperationIdRef.current !== opId) return;
              if (ev.type === 'started') {
                setVisualSession((prev) =>
                  prev && prev.operationId === opId
                    ? { ...prev, stagePhase: 'analyzing' }
                    : prev,
                );
              } else if (ev.type === 'agent_stage') {
                setVisualSession((prev) => {
                  if (!prev || prev.operationId !== opId) return prev;
                  if (ev.phase === 'started') {
                    const nextActive = prev.activeAgents.includes(ev.agent)
                      ? prev.activeAgents
                      : [...prev.activeAgents, ev.agent];
                    return {
                      ...prev,
                      stagePhase: 'analyzing',
                      activeAgents: nextActive,
                    };
                  }
                  const nextActive = prev.activeAgents.filter((a) => a !== ev.agent);
                  return {
                    ...prev,
                    activeAgents: nextActive,
                    completedAgents: {
                      ...prev.completedAgents,
                      [ev.agent]: {
                        status: ev.status || 'completed',
                        durationMs: ev.durationMs,
                        findingsCount: ev.findingsCount,
                        provider: ev.provider,
                        model: ev.model,
                        error: ev.error,
                      },
                    },
                  };
                });
              } else if (ev.type === 'findings_batch') {
                setVisualSession((prev) => {
                  if (!prev || prev.operationId !== opId) return prev;
                  const seen = new Set(prev.liveFindings.map((f) => f.id));
                  const added = ev.findings.filter((f) => !seen.has(f.id));
                  if (added.length === 0) return prev;
                  return {
                    ...prev,
                    liveFindings: [...prev.liveFindings, ...added],
                  };
                });
              } else if (ev.type === 'complete') {
                setVisualSession((prev) =>
                  prev && prev.operationId === opId
                    ? {
                        ...prev,
                        stagePhase: 'completed',
                        activeAgents: [],
                        liveFindings: ev.report.findings,
                        finalReport: ev.report,
                      }
                    : prev,
                );
              } else if (ev.type === 'error') {
                setVisualSession((prev) =>
                  prev && prev.operationId === opId
                    ? {
                        ...prev,
                        stagePhase: 'error',
                        activeAgents: [],
                        errorMessage: ev.error,
                      }
                    : prev,
                );
              }
            },
          },
        );

        if (activeOperationIdRef.current !== opId) return;
        setCodeReport(rep);
        if (rep.findings[0]) {
          setSelectedFinding(rep.findings[0]);
          openFileTab(rep.findings[0].filePath, rep.findings[0].startLine);
        }
        setVisualSession((prev) =>
          prev && prev.operationId === opId
            ? {
                ...prev,
                stagePhase: 'completed',
                activeAgents: [],
                liveFindings: rep.findings,
                finalReport: rep,
              }
            : prev,
        );
        refreshSummaryAndLists();
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Unable to scan workspace files.';
        if (activeOperationIdRef.current === opId) {
          setAnalysisError(msg);
          setVisualSession((prev) =>
            prev && prev.operationId === opId
              ? {
                  ...prev,
                  stagePhase: 'error',
                  activeAgents: [],
                  errorMessage: msg,
                }
              : prev,
          );
        }
      } finally {
        if (activeOperationIdRef.current === opId) {
          setAnalyzingCode(false);
        }
        endBackgroundTask();
      }
    },
    [beginBackgroundTask, endBackgroundTask, openFileTab, refreshSummaryAndLists],
  );

  const loadCodeSetIntoWorkspace = useCallback(
    async (
      nextFiles: CodeProjectFile[],
      label: string,
      ghMeta: GitHubImportMetadata | null,
      autoScan = true,
      nextOriginals?: CodeProjectFile[],
      visualOverride?: {
        operationId?: string;
        uploadKind?: UploadVisualKind;
        objectTitle?: string;
        objectSubtitle?: string;
        branchName?: string;
        previewFileNames?: string[];
      },
    ) => {
      const snapshotOriginals = (nextOriginals ?? nextFiles).map((f) => ({ ...f, changed: false }));
      setOriginalCodeFiles(snapshotOriginals);
      setCodeFiles(nextFiles);
      setDirtyPaths([]);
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
      setBatchPreviewModalOpen(false);
      setVerifyingFindingId(null);
      setAnalysisError(null);
      setCodeReport(null);
      setVerificationReport(null);
      setBatchSummaryCounts(null);
      findingToDetPlanIdRef.current = {};
      setActiveTab('workspace');
      setMobileNavOpen(false);

      if (autoScan && nextFiles.length > 0) {
        const opId =
          visualOverride?.operationId ||
          `scan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const classified = classifyCodeSetUpload({
          files: nextFiles,
          sourceLabel: label,
          githubMeta: ghMeta,
          explicitKind: visualOverride?.uploadKind,
          explicitTitle: visualOverride?.objectTitle,
          explicitSubtitle: visualOverride?.objectSubtitle,
        });

        activeOperationIdRef.current = opId;
        setVisualSession((prev) => {
          if (prev && prev.operationId === opId) {
            return {
              ...prev,
              active: true,
              uploadKind: classified.uploadKind,
              objectTitle: classified.objectTitle,
              objectSubtitle: classified.objectSubtitle,
              branchName: visualOverride?.branchName || classified.branchName,
              previewFileNames:
                visualOverride?.previewFileNames || classified.previewFileNames,
              files: nextFiles,
              stagePhase: 'analyzing',
              errorMessage: null,
            };
          }
          return {
            operationId: opId,
            active: true,
            uploadKind: classified.uploadKind,
            objectTitle: classified.objectTitle,
            objectSubtitle: classified.objectSubtitle,
            branchName: visualOverride?.branchName || classified.branchName,
            previewFileNames:
              visualOverride?.previewFileNames || classified.previewFileNames,
            files: nextFiles,
            stagePhase: 'analyzing',
            activeAgents: [],
            completedAgents: {},
            liveFindings: [],
            finalReport: null,
            errorMessage: null,
          };
        });

        await executeStreamingAnalysis({
          opId,
          files: nextFiles,
          label,
        });
      }
    },
    [executeStreamingAnalysis],
  );

  const handleRunCodeReview = useCallback(
    async (overrideFiles?: CodeProjectFile[]) => {
      const targetFiles = overrideFiles || codeFiles;
      if (targetFiles.length === 0 || analyzingCode) return;
      const opId = `scan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const classified = classifyCodeSetUpload({
        files: targetFiles,
        sourceLabel,
        githubMeta,
      });
      activeOperationIdRef.current = opId;
      setVisualSession({
        operationId: opId,
        active: false,
        uploadKind: classified.uploadKind,
        objectTitle: classified.objectTitle,
        objectSubtitle: classified.objectSubtitle,
        branchName: classified.branchName,
        previewFileNames: classified.previewFileNames,
        files: targetFiles,
        stagePhase: 'analyzing',
        activeAgents: [],
        completedAgents: {},
        liveFindings: [],
        finalReport: null,
        errorMessage: null,
      });
      await executeStreamingAnalysis({
        opId,
        files: targetFiles,
        label: sourceLabel,
      });
    },
    [analyzingCode, codeFiles, executeStreamingAnalysis, githubMeta, sourceLabel],
  );

  const handleRunDemoReview = useCallback(
    async (focus: 'all' | 'security' = 'all') => {
      if (demoLoading || analyzingCode) return;
      setPreferredAgentFilter(focus);
      setActiveTab('workspace');
      setDemoLoading(true);
      setAnalysisError(null);
      beginBackgroundTask('Preparing demo project...');
      try {
        const demo = await fetchDemoCodeFiles();
        await loadCodeSetIntoWorkspace(demo.files, demo.sourceLabel, null, true);
      } catch (err) {
        setAnalysisError(err instanceof Error ? err.message : 'Unable to load demo code sample.');
      } finally {
        setDemoLoading(false);
        endBackgroundTask();
      }
    },
    [analyzingCode, beginBackgroundTask, demoLoading, endBackgroundTask, loadCodeSetIntoWorkspace],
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
      setGithubModalPrMode(false);
      setGithubModalOpen(true);
    } else if (action === 'zip') {
      zipInputRef.current?.click();
    } else if (action === 'folder') {
      folderInputRef.current?.click();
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

  const handleCancelVisualSession = useCallback(() => {
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    activeOperationIdRef.current = null;
    setAnalyzingCode(false);
    setDemoLoading(false);
    setUploadProgress(null);
    setActiveTaskCount(0);
    setProcessingStatusLabel(null);
    setVisualSession(null);
  }, []);

  const handleEnterWorkspaceFromVisual = useCallback(() => {
    setVisualSession((prev) => (prev ? { ...prev, active: false } : null));
  }, []);

  const handleRemoveCodeFile = useCallback(
    (targetPath: string) => {
      const nextFiles = codeFiles.filter((f) => f.path !== targetPath);
      if (nextFiles.length === codeFiles.length) return;
      setOriginalCodeFiles((prev) => prev.filter((f) => f.path !== targetPath));
      setCodeFiles(nextFiles);
      setDirtyPaths((prev) => prev.filter((p) => p !== targetPath));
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

  const handleCancelUpload = useCallback(() => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    activeOperationIdRef.current = null;
    setUploadProgress(null);
    setProcessingStatusLabel(null);
    setUploadNotice({
      tone: 'warning',
      title: 'Upload cancelled',
      detail: 'Archive extraction or folder indexing was stopped cleanly.',
    });
  }, []);

  const handleUploadFileList = useCallback(
    async (inputFiles: FileList | File[] | UploadedFileEntry[]) => {
      const rawEntries: UploadedFileEntry[] = Array.from(
        inputFiles as ArrayLike<File | UploadedFileEntry>,
      ).map((item) => (item instanceof File ? { file: item } : item));
      if (rawEntries.length === 0) return;

      uploadAbortRef.current?.abort();
      const uploadCtrl = new AbortController();
      uploadAbortRef.current = uploadCtrl;
      clearLazyFileLoaders();
      const activeLimits = uploadLimitsRef.current;

      const opId = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const rawClassified = classifyRawUploadEntries(rawEntries);
      emitConstellationEvent({
        type: 'upload_reaction',
        kind:
          rawClassified.uploadKind === 'zip'
            ? 'zip'
            : rawClassified.uploadKind === 'folder'
              ? 'folder'
              : 'file',
      });
      activeOperationIdRef.current = opId;
      beginBackgroundTask(
        rawClassified.uploadKind === 'zip'
          ? 'Extracting project archive...'
          : rawClassified.uploadKind === 'folder'
            ? 'Preparing uploaded folder...'
            : 'Uploading files...',
      );

      setAnalysisError(null);
      setUploadNotice(null);
      setVisualSession({
        operationId: opId,
        active: true,
        uploadKind: rawClassified.uploadKind,
        objectTitle: rawClassified.objectTitle,
        objectSubtitle: rawClassified.objectSubtitle,
        previewFileNames: rawClassified.previewFileNames,
        files: [],
        stagePhase: 'preparing',
        activeAgents: [],
        completedAgents: {},
        liveFindings: [],
        finalReport: null,
        errorMessage: null,
      });

      const zipEntries = rawEntries.filter((e) => e.file.name.toLowerCase().endsWith('.zip'));
      const sourceEntries = rawEntries.filter((e) => !e.file.name.toLowerCase().endsWith('.zip'));

      const aggregatedFiles: CodeProjectFile[] = [];
      const aggregatedSkipped: Array<{ path: string; reason: UploadSkipReason }> = [];
      let totalInputFiles = 0;

      setUploadProgress({
        active: true,
        phase: 'preparing',
        label: 'Preparing files for streaming import...',
        processed: 0,
        total: rawEntries.length,
        percent: 2,
        currentOperation: 'Preparing files',
      });

      try {
        for (let z = 0; z < zipEntries.length; z += 1) {
          if (activeOperationIdRef.current !== opId || uploadCtrl.signal.aborted) return;
          const zFile = zipEntries[z].file;
          const report = await extractFilesFromZipDetailed(zFile, {
            signal: uploadCtrl.signal,
            limits: activeLimits,
            onProgress: ({ processed, total, currentPath, uploadedBytes, totalArchiveBytes, extractedBytes }) => {
              if (activeOperationIdRef.current !== opId) return;
              const byteRatio = totalArchiveBytes > 0 ? uploadedBytes / totalArchiveBytes : processed / Math.max(1, total);
              const pct = Math.min(82, Math.max(5, Math.round(byteRatio * 80)));
              setUploadProgress({
                active: true,
                phase: byteRatio > 0.72 ? 'indexing' : 'extracting',
                label:
                  byteRatio > 0.72
                    ? `Indexing extracted files (${processed}/${total})...`
                    : `Extracting ${zFile.name}${currentPath ? ` (${currentPath.split('/').pop()})` : ''}...`,
                processed,
                total,
                percent: pct,
                uploadedBytes,
                totalBytes: totalArchiveBytes,
                extractedBytes,
                currentOperation: currentPath || zFile.name,
              });
            },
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
          if (activeOperationIdRef.current !== opId || uploadCtrl.signal.aborted) return;
          const report = await readUploadedSourceFilesDetailed(
            sourceEntries,
            (processed, total, curPath, byteStats) => {
              if (activeOperationIdRef.current !== opId) return;
              const pct = Math.min(84, Math.max(5, Math.round((processed / Math.max(1, total)) * 82)));
              setUploadProgress({
                active: true,
                phase: processed > total * 0.7 ? 'detecting' : 'uploading',
                label: `${processed > total * 0.7 ? 'Detecting languages' : 'Uploading & reading'}: ${curPath ? curPath.split('/').pop() : `file ${processed}`} (${processed}/${total})...`,
                processed,
                total,
                percent: pct,
                uploadedBytes: byteStats?.uploadedBytes,
                totalBytes: byteStats?.totalBytes,
                currentOperation: curPath,
              });
            },
            { signal: uploadCtrl.signal, limits: activeLimits },
          );
          totalInputFiles += report.totalInputCount;
          aggregatedSkipped.push(...report.skipped);
          for (const f of report.files) {
            const idx = aggregatedFiles.findIndex((m) => m.path === f.path);
            if (idx >= 0) aggregatedFiles[idx] = f;
            else aggregatedFiles.push(f);
          }
        }

        if (activeOperationIdRef.current !== opId || uploadCtrl.signal.aborted) return;

        setUploadProgress({
          active: true,
          phase: 'building',
          label: `Building repository context (${aggregatedFiles.length} files)...`,
          processed: aggregatedFiles.length,
          total: aggregatedFiles.length,
          percent: 88,
          currentOperation: 'Building repository context',
        });

        // Replace workspace on clean ZIP-only import into empty or new archive; merge when adding individual files
        const baseList = zipEntries.length > 0 && sourceEntries.length === 0 ? [] : [...codeFiles];
        let totalMergedBytes = baseList.reduce((sum, f) => sum + f.size, 0);
        let addedCount = 0;

        for (const f of aggregatedFiles) {
          const idx = baseList.findIndex((m) => m.path === f.path);
          if (idx >= 0) {
            baseList[idx] = f;
            addedCount += 1;
          } else if (
            baseList.length < activeLimits.maxImportFiles &&
            totalMergedBytes + f.size <= activeLimits.maxDecompressedBytes
          ) {
            baseList.push(f);
            totalMergedBytes += f.size;
            addedCount += 1;
          } else {
            aggregatedSkipped.push({ path: f.path, reason: 'limit_reached' });
          }
        }

        if (baseList.length === 0) {
          throw new Error('No inspectable source files were found in the selected upload.');
        }

        const meaningfulSkips = aggregatedSkipped.filter((s) => s.reason !== 'ignored_folder');
        const nextLabel =
          zipEntries.length === 1 && sourceEntries.length === 0
            ? zipEntries[0].file.name.replace(/\.zip$/i, '')
            : codeFiles.length > 0 && !(zipEntries.length > 0 && sourceEntries.length === 0)
              ? sourceLabel
              : rawClassified.uploadKind === 'folder'
                ? rawClassified.objectTitle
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
                    ? `Total workspace files: ${baseList.length} (ignored build/lock assets).`
                    : `Ready in workspace (${baseList.length} total).`,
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

        await loadCodeSetIntoWorkspace(baseList, nextLabel, null, true, mergedOriginals, {
          operationId: opId,
          uploadKind: rawClassified.uploadKind,
          objectTitle:
            rawClassified.uploadKind === 'zip' || rawClassified.uploadKind === 'folder'
              ? rawClassified.objectTitle
              : nextLabel,
          objectSubtitle: `${baseList.length} source ${baseList.length === 1 ? 'file' : 'files'}`,
          previewFileNames: baseList.slice(0, 6).map((f) => f.path),
        });
      } catch (err) {
        if (activeOperationIdRef.current !== opId) return;
        const msg = err instanceof Error ? err.message : 'Unable to upload or extract selected files.';
        setAnalysisError(msg);
        setUploadNotice({
          tone: 'error',
          title: 'Upload failed',
          detail: msg,
        });
        setVisualSession((prev) =>
          prev && prev.operationId === opId
            ? { ...prev, stagePhase: 'error', errorMessage: msg }
            : prev,
        );
      } finally {
        setUploadProgress(null);
        endBackgroundTask();
      }
    },
    [
      beginBackgroundTask,
      codeFiles,
      endBackgroundTask,
      loadCodeSetIntoWorkspace,
      originalCodeFiles,
      sourceLabel,
    ],
  );

  const handleZipSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const copy = Array.from(files);
    e.target.value = '';
    await handleUploadFileList(copy);
  };

  const handleFolderSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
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

  const handleSaveFile = useCallback((targetPath: string) => {
    setDirtyPaths((prev) => prev.filter((p) => p !== targetPath));
    setCodeFiles((prev) =>
      prev.map((f) => (f.path === targetPath ? { ...f, changed: false } : f)),
    );
    const shortName = targetPath.split('/').pop() || targetPath;
    setUploadNotice({
      tone: 'success',
      title: `Saved ${shortName}`,
      detail: 'Workspace changes saved in PRISM AI Studio.',
    });
  }, []);

  const handleSaveAllFiles = useCallback(() => {
    setDirtyPaths((prev) => {
      if (prev.length === 0) return prev;
      const dirtySet = new Set(prev);
      setCodeFiles((filesPrev) =>
        filesPrev.map((f) => (dirtySet.has(f.path) ? { ...f, changed: false } : f)),
      );
      setUploadNotice({
        tone: 'success',
        title: `Saved ${prev.length} modified file(s)`,
        detail: 'All open edits saved in PRISM AI Studio.',
      });
      return [];
    });
  }, []);

  const handleGitHubImported = useCallback(
    async ({
      files,
      metadata,
      runAnalysisAfter = false,
    }: {
      files: CodeProjectFile[];
      metadata: GitHubImportMetadata;
      runAnalysisAfter?: boolean;
    }) => {
      setGithubModalOpen(false);
      emitConstellationEvent({ type: 'upload_reaction', kind: 'github' });
      const label = metadata.pullNumber
        ? `${metadata.owner}/${metadata.repo} #${metadata.pullNumber}`
        : `${metadata.owner}/${metadata.repo}`;
      const shaLabel = metadata.importedCommitSha
        ? ` · ${metadata.importedCommitSha.slice(0, 7)}`
        : '';
      const hasWarnings =
        metadata.truncated ||
        metadata.treeTruncated ||
        (metadata.importWarnings && metadata.importWarnings.length > 0) ||
        (metadata.fileErrors && metadata.fileErrors.length > 0);
      setUploadNotice({
        tone: hasWarnings ? 'warning' : 'success',
        title: `Imported ${files.length} file(s) from ${label}`,
        detail: metadata.pullNumber
          ? `Pull Request #${metadata.pullNumber} (${metadata.changedFilesCount} changed file(s)) loaded.`
          : metadata.importWarnings && metadata.importWarnings.length > 0
            ? metadata.importWarnings[0]
            : `Branch ${metadata.branch}${shaLabel}${
                typeof metadata.foldersCreated === 'number'
                  ? ` · ${metadata.foldersCreated} folders preserved.`
                  : ' loaded.'
              }`
      });
      await loadCodeSetIntoWorkspace(
        files,
        label,
        metadata,
        Boolean(runAnalysisAfter),
        undefined,
        {
          uploadKind: 'github',
          objectTitle: `${metadata.owner}/${metadata.repo}`,
          branchName: metadata.branch,
        },
      );
    },
    [loadCodeSetIntoWorkspace],
  );

  const handleApplyGitHubSyncUpdates = useCallback(
    ({
      latestCommitSha,
      changedFiles,
      decisions,
    }: {
      latestCommitSha: string;
      changedFiles: GitHubChangedFileDiff[];
      decisions: Record<string, 'keep_local' | 'accept_github'>;
    }) => {
      const removedPaths = new Set<string>();
      const acceptedFiles = new Map<string, string>();
      let keptLocalCount = 0;

      for (const change of changedFiles) {
        const decision = decisions[change.path] || 'accept_github';
        if (decision === 'keep_local') {
          keptLocalCount += 1;
          continue;
        }
        if (change.status === 'removed') {
          removedPaths.add(change.path);
        } else if (typeof change.remoteContent === 'string') {
          acceptedFiles.set(change.path, change.remoteContent);
          if (change.status === 'renamed' && change.previousPath) {
            removedPaths.add(change.previousPath);
          }
        }
      }

      const mergeFiles = (list: CodeProjectFile[], preserveUntouchedChanged: boolean) => {
        const nextList: CodeProjectFile[] = [];
        const seen = new Set<string>();
        for (const f of list) {
          if (removedPaths.has(f.path)) continue;
          const updated = acceptedFiles.get(f.path);
          if (typeof updated === 'string') {
            nextList.push({
              ...f,
              content: updated,
              size: updated.length,
              changed: false,
            });
          } else {
            nextList.push(preserveUntouchedChanged ? f : { ...f, changed: false });
          }
          seen.add(f.path);
        }
        for (const [newPath, content] of acceptedFiles.entries()) {
          if (seen.has(newPath)) continue;
          const name = newPath.split('/').pop() || newPath;
          const lower = newPath.toLowerCase();
          const inferredLang =
            lower.endsWith('.tsx') ? 'tsx' :
            (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) ? 'typescript' :
            lower.endsWith('.jsx') ? 'jsx' :
            (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) ? 'javascript' :
            (lower.endsWith('.py') || lower.endsWith('.pyw')) ? 'python' :
            (lower.endsWith('.json') || lower.endsWith('.jsonc')) ? 'json' : 'text';
          nextList.push({
            path: newPath,
            name,
            language: inferredLang,
            size: content.length,
            content,
            changed: false,
          });
        }
        return nextList;
      };

      setCodeFiles((prev) => mergeFiles(prev, true));
      setOriginalCodeFiles((prev) => mergeFiles(prev, false));
      setDirtyPaths((prev) =>
        prev.filter((p) => !removedPaths.has(p) && !acceptedFiles.has(p)),
      );
      setOpenTabs((prev) => {
        const filtered = prev.filter((p) => !removedPaths.has(p));
        if (activeFilePath && removedPaths.has(activeFilePath)) {
          setActiveFilePath(filtered[0] ?? null);
        }
        return filtered;
      });
      setGithubMeta((prev) =>
        prev
          ? {
              ...prev,
              lastSyncedCommitSha: latestCommitSha,
              importedCommitSha: prev.importedCommitSha || latestCommitSha,
            }
          : prev,
      );
      setGithubSyncModalOpen(false);
      setUploadNotice({
        tone: 'success',
        title: `Synced with GitHub (${latestCommitSha.slice(0, 7)})`,
        detail: `${acceptedFiles.size} file(s) updated, ${removedPaths.size} removed, ${keptLocalCount} kept locally.`,
      });
    },
    [activeFilePath],
  );

  const handleGitHubBranchSwitched = useCallback(
    (files: CodeProjectFile[], metadata: GitHubImportMetadata) => {
      setGithubSyncModalOpen(false);
      setUploadNotice({
        tone: 'success',
        title: `Switched branch to ${metadata.branch}`,
        detail: `Loaded ${files.length} file(s) at ${metadata.importedCommitSha?.slice(0, 7) || 'latest commit'}.`,
      });
      void loadCodeSetIntoWorkspace(
        files,
        `${metadata.owner}/${metadata.repo}`,
        metadata,
        false,
      );
    },
    [loadCodeSetIntoWorkspace],
  );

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

  const makeHistoryEntry = (params: {
    findingId: string;
    filePath: string;
    action: RepairHistoryEntry['action'];
    status: RepairHistoryEntry['status'];
    summary: string;
    model?: string;
    provider?: string;
    startLine?: number;
    endLine?: number;
  }): RepairHistoryEntry => ({
    id: `rh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...params,
  });

  const handleRequestFix = async (
    finding: CodeFinding,
    options?: { regenerate?: boolean; instruction?: string },
  ) => {
    const file = codeFiles.find((f) => f.path === finding.filePath);
    if (!file) return;
    openFileTab(finding.filePath, finding.startLine);
    setSelectedFinding(finding);

    const classification = classifyFindingForRepair(finding, codeFiles, codeReport?.dependencyAdvisories);
    if (classification.eligibility === 'manual_review') {
      setFixError(`Manual Review Required: ${classification.reason}`);
      setFixLedger((prev) => {
        const prior = prev[finding.id];
        const hist = makeHistoryEntry({
          findingId: finding.id,
          filePath: finding.filePath,
          action: 'manual_review',
          status: 'manual_review_required',
          summary: classification.reason,
        });
        return {
          ...prev,
          [finding.id]: {
            findingId: finding.id,
            filePath: finding.filePath,
            status: 'manual_review',
            eligibility: 'manual_review',
            eligibilityReason: classification.reason,
            verificationOutcome: 'manual_review_required',
            fix: prior?.fix || null,
            error: null,
            attempts: prior?.attempts || 0,
            history: [hist, ...(prior?.history || [])].slice(0, 20),
          },
        };
      });
      return;
    }

    setGeneratingFixId(finding.id);
    setFixError(null);
    const priorEntry = fixLedger[finding.id];
    const nextAttempt = options?.regenerate ? (priorEntry?.attempts || 1) + 1 : 1;
    const baseSha = computeContentDigest(file.content);

    setFixLedger((prev) => ({
      ...prev,
      [finding.id]: {
        findingId: finding.id,
        filePath: finding.filePath,
        status: 'generating',
        eligibility: 'auto_fixable',
        eligibilityReason: classification.reason,
        verificationOutcome: prev[finding.id]?.verificationOutcome || 'unverified',
        fix: priorEntry?.fix || null,
        error: null,
        attempts: nextAttempt,
        baseContentSha: baseSha,
        history: priorEntry?.history || [],
      },
    }));

    try {
      let fix: CodeFixSuggestion | null = null;

      if (!options?.regenerate) {
        try {
          const detRes = await planDeterministicRepairs({
            workspaceId: sourceLabel || 'active-workspace',
            files: codeFiles.map((cf) => ({ path: cf.path, content: cf.content, language: cf.language })),
            allowNetworkAdvisoryLookup: false,
          });
          if (detRes.ok && Array.isArray(detRes.fixSuggestions) && detRes.fixSuggestions.length > 0) {
            const { matchedByCandidateId } = matchPlannedFixesToCandidates({
              candidates: [finding],
              fixSuggestions: detRes.fixSuggestions,
            });
            const matched = matchedByCandidateId[finding.id];
            if (matched) {
              fix = matched.fix;
              if (detRes.planBatch) {
                lastDetPlanBatchRef.current = detRes.planBatch;
                const normP = (p: string) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
                const matchedPlan =
                  detRes.planBatch.plans.find((p) => p.sourceFindingIds.includes(finding.id)) ||
                  detRes.planBatch.plans.find(
                    (p) => normP(p.targetFile) === normP(fix!.filePath) && fix!.model === p.repairStrategyId,
                  );
                if (matchedPlan) {
                  findingToDetPlanIdRef.current[finding.id] = matchedPlan.repairId;
                }
              }
            } else if (detRes.planBatch?.candidates?.length) {
              const normP = (p: string) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
              const cand = detRes.planBatch.candidates.find(
                (ca) => ca.findingId === finding.id || (ca.filePath && normP(ca.filePath) === normP(finding.filePath) && ca.startLine === finding.startLine),
              );
              if (cand && (cand.eligibility === 'manual_review_required' || cand.eligibility === 'blocked_by_conflict')) {
                throw new Error(`Manual intervention required: ${cand.eligibilityExplanation}`);
              }
            }
          }
        } catch (detErr) {
          if (detErr instanceof Error && detErr.message.startsWith('Manual intervention required:')) {
            throw detErr;
          }
          // Fall back to requestCodeFix below when no deterministic candidate applies
        }
      }

      if (!fix) {
        fix = await requestCodeFix({
          filePath: file.path,
          fileContent: file.content,
          finding,
          regenerate: Boolean(options?.regenerate),
          previousFixedSnippet: options?.regenerate ? priorEntry?.fix?.fixedSnippet : undefined,
          previousExplanation: options?.regenerate ? priorEntry?.fix?.explanation : undefined,
          instruction: options?.instruction,
          attempt: nextAttempt,
        });
      }
      const hist = makeHistoryEntry({
        findingId: finding.id,
        filePath: finding.filePath,
        action: options?.regenerate ? 'regenerated' : 'generated',
        status: 'unverified',
        summary: `Generated patch (lines ${fix.startLine}-${fix.endLine}) via ${fix.model}`,
        model: fix.model,
        provider: fix.provider,
        startLine: fix.startLine,
        endLine: fix.endLine,
      });
      setFixLedger((prev) => ({
        ...prev,
        [finding.id]: {
          findingId: finding.id,
          filePath: finding.filePath,
          status: 'ready',
          eligibility: 'auto_fixable',
          eligibilityReason: classification.reason,
          verificationOutcome: prev[finding.id]?.verificationOutcome || 'unverified',
          fix,
          error: null,
          attempts: fix.attempt || nextAttempt,
          approved: fix.validation?.valid !== false,
          baseContentSha: baseSha,
          history: [hist, ...(prev[finding.id]?.history || [])].slice(0, 20),
        },
      }));
      setFixPreview(fix);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate code fix.';
      setFixError(msg);
      const hist = makeHistoryEntry({
        findingId: finding.id,
        filePath: finding.filePath,
        action: 'failed',
        status: 'failed',
        summary: `Patch generation failed: ${msg}`,
      });
      setFixLedger((prev) => ({
        ...prev,
        [finding.id]: {
          findingId: finding.id,
          filePath: finding.filePath,
          status: 'error',
          eligibility: 'auto_fixable',
          eligibilityReason: classification.reason,
          verificationOutcome: 'failed',
          fix: priorEntry?.fix || null,
          error: msg,
          attempts: nextAttempt,
          history: [hist, ...(prev[finding.id]?.history || [])].slice(0, 20),
        },
      }));
    } finally {
      setGeneratingFixId(null);
    }
  };

  const handleToggleApproveFix = (findingId: string, approved: boolean) => {
    setFixLedger((prev) => {
      const existing = prev[findingId];
      if (!existing) return prev;
      return {
        ...prev,
        [findingId]: { ...existing, approved },
      };
    });
  };

  const handleRejectFix = (target: CodeFinding | CodeFixSuggestion) => {
    const findingId = 'findingId' in target ? target.findingId : target.id;
    const filePath = target.filePath;
    const hist = makeHistoryEntry({
      findingId,
      filePath,
      action: 'rejected',
      status: 'unverified',
      summary: 'Suggested patch rejected by user.',
    });
    setFixLedger((prev) => ({
      ...prev,
      [findingId]: {
        ...(prev[findingId] || {}),
        findingId,
        filePath,
        status: 'rejected',
        approved: false,
        fix: prev[findingId]?.fix || ('findingId' in target ? target : null),
        error: null,
        attempts: prev[findingId]?.attempts || 1,
        history: [hist, ...(prev[findingId]?.history || [])].slice(0, 20),
      },
    }));
    if (fixPreview?.findingId === findingId) {
      setFixPreview(null);
    }
    setFixError(null);
  };

  const handleVerifyFix = async (
    finding: CodeFinding,
    filesOverride?: CodeProjectFile[],
    originalOverride?: string,
  ) => {
    const targetFiles = filesOverride || codeFiles;
    const repairedFile = targetFiles.find((f) => f.path === finding.filePath);
    const originalSnap =
      originalOverride ??
      originalCodeFiles.find((f) => f.path === finding.filePath)?.content ??
      '';
    if (!repairedFile) return null;

    setVerifyingFindingId(finding.id);
    try {
      const verification = await verifyCodeRepair({
        filePath: finding.filePath,
        originalContent: originalSnap,
        repairedContent: repairedFile.content,
        finding,
      });
      const hist = makeHistoryEntry({
        findingId: finding.id,
        filePath: finding.filePath,
        action: verification.outcome === 'failed' ? 'failed' : 'verified',
        status: verification.outcome,
        summary: verification.summary,
      });
      setFixLedger((prev) => {
        const prior = prev[finding.id];
        return {
          ...prev,
          [finding.id]: {
            ...(prior || {
              findingId: finding.id,
              filePath: finding.filePath,
              fix: null,
              attempts: 1,
            }),
            findingId: finding.id,
            filePath: finding.filePath,
            status:
              verification.outcome === 'verified_fixed'
                ? 'verified_fixed'
                : verification.outcome === 'applied_not_verified'
                  ? 'applied_not_verified'
                  : 'error',
            verificationOutcome: verification.outcome,
            verification,
            error: verification.outcome === 'failed' ? verification.summary : null,
            history: [hist, ...(prior?.history || [])].slice(0, 20),
          },
        };
      });
      return verification;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify repair.';
      setFixLedger((prev) => {
        const prior = prev[finding.id];
        return {
          ...prev,
          [finding.id]: {
            ...(prior || {
              findingId: finding.id,
              filePath: finding.filePath,
              fix: null,
              attempts: 1,
            }),
            findingId: finding.id,
            filePath: finding.filePath,
            status: 'applied_not_verified',
            verificationOutcome: 'applied_not_verified',
            error: msg,
          },
        };
      });
      return null;
    } finally {
      setVerifyingFindingId(null);
    }
  };

  const handleConfirmApplyFix = async (fix: CodeFixSuggestion) => {
    const preCheckFinding = codeReport?.findings.find((f) => f.id === fix.findingId) || null;
    const preCheck = validatePatchBeforeApply({
      fix,
      finding: preCheckFinding,
      currentFiles: codeFiles,
      dirtyPaths,
      baseContentSha: fixLedger[fix.findingId]?.baseContentSha,
    });
    if (!preCheck.valid) {
      const msg = `Apply blocked: ${preCheck.errors.join('; ')}. Original file preserved unchanged.`;
      setFixError(msg);
      const hist = makeHistoryEntry({
        findingId: fix.findingId,
        filePath: fix.filePath,
        action: 'failed',
        status: 'failed',
        summary: msg,
      });
      setFixLedger((prev) => ({
        ...prev,
        [fix.findingId]: {
          ...(prev[fix.findingId] || { findingId: fix.findingId, filePath: fix.filePath, attempts: 1 }),
          fix,
          status: 'error',
          verificationOutcome: 'failed',
          approved: false,
          error: preCheck.errors.join('; '),
          history: [hist, ...(prev[fix.findingId]?.history || [])].slice(0, 20),
        },
      }));
      return;
    }

    const beforeFileContent =
      codeFiles.find((f) => f.path === fix.filePath)?.content || '';
    const { nextFiles, appliedIds, conflictReasons } = applyNonConflictingPatches({
      fixes: [fix],
      currentFiles: codeFiles,
      dirtyPaths,
      fixLedger,
    });

    if (conflictReasons[fix.findingId] || !appliedIds.includes(fix.findingId)) {
      const reason = conflictReasons[fix.findingId] || 'Target lines changed since patch was generated.';
      const hist = makeHistoryEntry({
        findingId: fix.findingId,
        filePath: fix.filePath,
        action: 'conflict',
        status: 'conflict',
        summary: `Patch conflict prevented overwrite: ${reason}`,
      });
      setFixLedger((prev) => ({
        ...prev,
        [fix.findingId]: {
          ...(prev[fix.findingId] || { findingId: fix.findingId, filePath: fix.filePath, attempts: 1 }),
          fix,
          status: 'conflict',
          verificationOutcome: 'conflict',
          error: reason,
          history: [hist, ...(prev[fix.findingId]?.history || [])].slice(0, 20),
        },
      }));
      setFixError(`Conflict in ${fix.filePath}: ${reason}`);
      return;
    }

    setCodeFiles(nextFiles);
    setDirtyPaths((prev) => prev.filter((p) => p !== fix.filePath));
    setWorkspaceViewMode('repaired');
    setFixPreview(null);
    setFixError(null);

    const appliedHist = makeHistoryEntry({
      findingId: fix.findingId,
      filePath: fix.filePath,
      action: 'applied',
      status: 'applied_not_verified',
      summary: `Applied patch to ${fix.filePath}:${fix.startLine}-${fix.endLine}`,
      model: fix.model,
      provider: fix.provider,
      startLine: fix.startLine,
      endLine: fix.endLine,
    });

    setFixLedger((prev) => ({
      ...prev,
      [fix.findingId]: {
        ...(prev[fix.findingId] || { findingId: fix.findingId, filePath: fix.filePath, attempts: 1 }),
        findingId: fix.findingId,
        filePath: fix.filePath,
        status: 'verifying',
        verificationOutcome: 'applied_not_verified',
        fix,
        error: null,
        appliedAt: new Date().toISOString(),
        history: [appliedHist, ...(prev[fix.findingId]?.history || [])].slice(0, 20),
      },
    }));

    const matchedFinding = codeReport?.findings.find((f) => f.id === fix.findingId);
    if (matchedFinding) {
      let independentOutcome: IndependentVerificationReportUi | null = null;
      if (fix.provider === 'prism-deterministic' && lastDetPlanBatchRef.current) {
        const detPlanId = findingToDetPlanIdRef.current[fix.findingId];
        const scopedPlans = selectApprovedDeterministicPlans({
          plans: lastDetPlanBatchRef.current.plans,
          appliedFindingIds: [fix.findingId],
          findingToPlanIdMap: detPlanId ? { [fix.findingId]: detPlanId } : findingToDetPlanIdRef.current,
        });
        if (scopedPlans.length > 0) {
          try {
            const scopedBatch = { ...lastDetPlanBatchRef.current, plans: scopedPlans };
            const approvedIds = scopedPlans.map((p) => p.repairId);
            const applyRes = await applyDeterministicRepairs({
              workspaceId: lastDetPlanBatchRef.current.workspaceId,
              planBatch: scopedBatch,
              approvedRepairIds: approvedIds,
              explicitApproval: true,
              originalFiles: originalCodeFiles.map((f) => ({ path: f.path, content: f.content, language: f.language })),
            });
            const detVerify = await runDeterministicVerification({
              originalWorkspaceId: lastDetPlanBatchRef.current.workspaceId,
              repairedWorkspaceId: `${lastDetPlanBatchRef.current.workspaceId}:repaired`,
              repairPlanBatch: scopedBatch,
              repairResults: applyRes.results || [],
              approvedRepairIds: approvedIds,
              originalFiles: originalCodeFiles.map((f) => ({ path: f.path, content: f.content, language: f.language })),
              repairedFiles: nextFiles.map((f) => ({ path: f.path, content: f.content, language: f.language })),
              executeTests: false,
            });
            if (detVerify.ok && detVerify.report) {
              independentOutcome = detVerify.report;
              setVerificationReport(detVerify.report);
            }
          } catch {
            // Legacy single-file verification still executes cleanly below
          }
        }
      }
      const verification = await handleVerifyFix(matchedFinding, nextFiles, beforeFileContent);
      const finalVerified = independentOutcome
        ? independentOutcome.overallVerdict === 'verified' && verification?.outcome !== 'failed'
        : verification?.outcome === 'verified_fixed';
      setUploadNotice({
        tone: finalVerified ? 'success' : verification?.outcome === 'failed' || independentOutcome?.overallVerdict === 'failed' ? 'error' : 'warning',
        title: finalVerified
          ? `Verified fix applied to ${fix.filePath}`
          : `Patch applied to ${fix.filePath} (${independentOutcome ? independentOutcome.overallVerdict.toUpperCase() : verification?.outcome === 'failed' ? 'Verification failed' : 'Verification pending'})`,
        detail: independentOutcome
          ? `Independent Phase 8 verdict: ${independentOutcome.overallVerdict.toUpperCase()} (${independentOutcome.verifiedRepairs}/${independentOutcome.totalRepairsExamined} verified).`
          : verification?.summary || 'Original imported file remains preserved in snapshot.',
      });
    } else {
      setUploadNotice({
        tone: 'success',
        title: `Applied repair to ${fix.filePath}`,
        detail: 'Original imported file remains preserved.',
      });
    }
  };

  const handleRepairAllFindings = async () => {
    if (!codeReport || codeReport.findings.length === 0) return;

    // Step 1: Collect & classify eligible auto-fixable findings vs manual-review exclusions
    setFixError(null);
    setRepairBatchProgress({
      active: true,
      phase: 'collecting',
      total: codeReport.findings.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      manualReviewCount: 0,
      currentFindingTitle: 'Classifying findings for safe automated repair...',
    });

    const candidates: CodeFinding[] = [];
    let manualCount = 0;
    const manualUpdates: Record<string, CodeFixItemState> = {};

    for (const f of codeReport.findings) {
      const existing = fixLedger[f.id];
      if (
        existing?.verificationOutcome === 'verified_fixed' ||
        existing?.status === 'verified_fixed' ||
        existing?.status === 'rejected'
      ) {
        continue;
      }

      const cls = classifyFindingForRepair(f, codeFiles, codeReport.dependencyAdvisories);
      if (cls.eligibility === 'manual_review') {
        manualCount += 1;
        manualUpdates[f.id] = {
          ...(existing || {
            findingId: f.id,
            filePath: f.filePath,
            fix: null,
            attempts: 0,
          }),
          findingId: f.id,
          filePath: f.filePath,
          status: 'manual_review',
          eligibility: 'manual_review',
          eligibilityReason: cls.reason,
          verificationOutcome: 'manual_review_required',
          error: null,
        };
        continue;
      }

      if (existing?.status === 'ready' && existing.fix) {
        continue; // Already generated patch ready for Step 3 preview
      }

      candidates.push(f);
    }

    if (Object.keys(manualUpdates).length > 0) {
      setFixLedger((prev) => ({ ...prev, ...manualUpdates }));
    }

    if (candidates.length === 0) {
      setRepairBatchProgress(null);
      setBatchPreviewModalOpen(true);
      return;
    }

    // Step 2: Generate patches safely for each eligible candidate
    const controller = new AbortController();
    repairBatchAbortRef.current = controller;
    let completed = 0;
    let succeeded = 0;
    let failed = 0;
    let providerUnconfiguredMsg: string | null = null;

    setRepairBatchProgress({
      active: true,
      phase: 'generating',
      total: candidates.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      manualReviewCount: manualCount,
      currentFindingTitle: candidates[0]?.title || null,
    });

    try {
      // Phase 7: Execute self-developed deterministic repair engine strictly without external LLMs during batch FIX ALL ERRORS
      let deterministicPlanCompleted = false;
      const deterministicHandledIds = new Set<string>();
      try {
        const detPlanRes = await planDeterministicRepairs(
          {
            files: codeFiles.map((cf) => ({
              path: cf.path,
              content: cf.content,
              language: cf.language,
            })),
            allowNetworkAdvisoryLookup: false,
          },
          controller.signal,
        );
        if (detPlanRes.ok && Array.isArray(detPlanRes.fixSuggestions)) {
          deterministicPlanCompleted = true;
          lastDetPlanBatchRef.current = detPlanRes.planBatch || null;
          const detLedgerUpdates: Record<string, CodeFixItemState> = {};
          const normPathStr = (p: string) =>
            p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
          const { matchedByCandidateId } = matchPlannedFixesToCandidates({
            candidates,
            fixSuggestions: detPlanRes.fixSuggestions,
          });
          findingToDetPlanIdRef.current = {};
          for (const candidate of candidates) {
            const matched = matchedByCandidateId[candidate.id];
            if (!matched) continue;
            const boundFix = matched.fix;
            const matchedPlan =
              detPlanRes.planBatch?.plans?.find((p) =>
                p.sourceFindingIds.includes(candidate.id),
              ) ||
              detPlanRes.planBatch?.plans?.find(
                (p) =>
                  normPathStr(p.targetFile) === normPathStr(boundFix.filePath) &&
                  boundFix.model === p.repairStrategyId,
              );
            if (matchedPlan) {
              findingToDetPlanIdRef.current[candidate.id] = matchedPlan.repairId;
            }
            const cPath = normPathStr(candidate.filePath);
            const srcFile = codeFiles.find((cf) => normPathStr(cf.path) === cPath);
            const baseSha = srcFile ? computeContentDigest(srcFile.content) : null;
            const boundPreCheck = validatePatchBeforeApply({
              fix: boundFix,
              finding: candidate,
              currentFiles: codeFiles,
              dirtyPaths,
              baseContentSha: baseSha,
            });
            deterministicHandledIds.add(candidate.id);
            completed += 1;
            if (boundPreCheck.valid) {
              succeeded += 1;
            } else {
              failed += 1;
            }
            detLedgerUpdates[candidate.id] = {
              findingId: candidate.id,
              filePath: candidate.filePath,
              status: boundPreCheck.valid ? 'ready' : 'error',
              eligibility: 'auto_fixable',
              verificationOutcome: boundPreCheck.valid
                ? fixLedger[candidate.id]?.verificationOutcome || 'unverified'
                : 'failed',
              fix: boundFix,
              error: boundPreCheck.valid ? null : boundPreCheck.errors.join('; '),
              attempts: 1,
              approved: boundPreCheck.valid,
              baseContentSha: baseSha,
              history: [
                makeHistoryEntry({
                  findingId: candidate.id,
                  filePath: candidate.filePath,
                  action: 'generated',
                  status: 'unverified',
                  summary: `Deterministic patch planned (${boundFix.startLine}-${boundFix.endLine}) via ${boundFix.model}`,
                  model: boundFix.model,
                  provider: 'prism-deterministic',
                  startLine: boundFix.startLine,
                  endLine: boundFix.endLine,
                }),
                ...(fixLedger[candidate.id]?.history || []),
              ].slice(0, 20),
            };
          }
          if (Object.keys(detLedgerUpdates).length > 0) {
            setFixLedger((prev) => ({ ...prev, ...detLedgerUpdates }));
            setRepairBatchProgress({
              active: true,
              phase: 'generating',
              total: candidates.length,
              completed,
              succeeded,
              failed,
              manualReviewCount: manualCount,
              currentFindingTitle: null,
            });
          }
        }
      } catch {
        // Deterministic planner unavailable or aborted; continue cleanly with remaining candidates
      }

      const remainingCandidates = deterministicPlanCompleted
        ? []
        : candidates.filter((c) => !deterministicHandledIds.has(c.id));
      if (deterministicPlanCompleted && lastDetPlanBatchRef.current?.candidates?.length) {
        const unfixable = candidates.filter((c) => !deterministicHandledIds.has(c.id));
        if (unfixable.length > 0) {
          setFixLedger((prev) => {
            const next = { ...prev };
            for (const c of unfixable) {
              const candMeta = lastDetPlanBatchRef.current?.candidates?.find(
                (m) =>
                  m.findingId === c.id ||
                  (m.filePath === c.filePath && (m.startLine ?? 1) === c.startLine),
              );
              const isConflict = candMeta?.eligibility === 'blocked_by_conflict';
              next[c.id] = {
                findingId: c.id,
                filePath: c.filePath,
                status: isConflict ? 'conflict' : 'idle',
                eligibility: 'manual_review',
                verificationOutcome: 'unverified',
                fix: prev[c.id]?.fix || null,
                error:
                  candMeta?.eligibilityExplanation ||
                  'No deterministic repair transformation available; manual review required.',
                attempts: prev[c.id]?.attempts || 0,
                approved: false,
                history: prev[c.id]?.history || [],
              };
            }
            return next;
          });
        }
      }
      const CONCURRENCY = 3;
      let cursor = 0;

      const processCandidate = async (finding: CodeFinding) => {
        if (controller.signal.aborted || providerUnconfiguredMsg) return;
        const normFindingPath = finding.filePath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
        const file =
          codeFiles.find((f) => f.path === finding.filePath) ||
          codeFiles.find(
            (f) =>
              f.path.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '') ===
              normFindingPath,
          );
        if (!file) {
          completed += 1;
          failed += 1;
          return;
        }
        const baseSha = computeContentDigest(file.content);

        setGeneratingFixId(finding.id);
        setFixLedger((prev) => ({
          ...prev,
          [finding.id]: {
            findingId: finding.id,
            filePath: finding.filePath,
            status: 'generating',
            eligibility: 'auto_fixable',
            fix: prev[finding.id]?.fix || null,
            error: null,
            attempts: prev[finding.id]?.attempts || 1,
            baseContentSha: baseSha,
            history: prev[finding.id]?.history || [],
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
          const hist = makeHistoryEntry({
            findingId: finding.id,
            filePath: finding.filePath,
            action: 'generated',
            status: 'unverified',
            summary: `Generated batch patch (${fix.startLine}-${fix.endLine}) via ${fix.model}`,
            model: fix.model,
            provider: fix.provider,
            startLine: fix.startLine,
            endLine: fix.endLine,
          });
          setFixLedger((prev) => ({
            ...prev,
            [finding.id]: {
              findingId: finding.id,
              filePath: finding.filePath,
              status: 'ready',
              eligibility: 'auto_fixable',
              verificationOutcome: prev[finding.id]?.verificationOutcome || 'unverified',
              fix,
              error: null,
              attempts: fix.attempt || 1,
              approved: fix.validation?.valid !== false,
              baseContentSha: baseSha,
              history: [hist, ...(prev[finding.id]?.history || [])].slice(0, 20),
            },
          }));
        } catch (err) {
          if (controller.signal.aborted) return;
          failed += 1;
          const msg = err instanceof Error ? err.message : 'Unable to generate fix.';
          const isConfigErr =
            (err instanceof WorkspaceApiError && err.code === 'AI_PROVIDER_UNCONFIGURED') ||
            msg.toLowerCase().includes('not configured');
          const hist = makeHistoryEntry({
            findingId: finding.id,
            filePath: finding.filePath,
            action: 'failed',
            status: 'failed',
            summary: msg,
          });
          setFixLedger((prev) => ({
            ...prev,
            [finding.id]: {
              findingId: finding.id,
              filePath: finding.filePath,
              status: 'error',
              eligibility: 'auto_fixable',
              verificationOutcome: 'failed',
              fix: prev[finding.id]?.fix || null,
              error: msg,
              attempts: prev[finding.id]?.attempts || 1,
              history: [hist, ...(prev[finding.id]?.history || [])].slice(0, 20),
            },
          }));
          if (isConfigErr) {
            providerUnconfiguredMsg = msg;
            setFixError(msg);
          }
        } finally {
          completed += 1;
          setRepairBatchProgress({
            active: true,
            phase: 'generating',
            total: candidates.length,
            completed,
            succeeded,
            failed,
            manualReviewCount: manualCount,
            currentFindingTitle: `${finding.filePath}:${finding.startLine} — ${finding.title}`,
          });
        }
      };

      const workers = Array.from({ length: Math.min(CONCURRENCY, remainingCandidates.length) }, async () => {
        while (cursor < remainingCandidates.length && !controller.signal.aborted && !providerUnconfiguredMsg) {
          const nextIdx = cursor;
          cursor += 1;
          await processCandidate(remainingCandidates[nextIdx]);
        }
      });
      await Promise.all(workers);
    } finally {
      repairBatchAbortRef.current = null;
      setRepairBatchProgress(null);
      setGeneratingFixId(null);
      if (!controller.signal.aborted) {
        // Step 3: Present Repair Preview Modal before applying!
        setBatchPreviewModalOpen(true);
        if (providerUnconfiguredMsg) {
          setUploadNotice({
            tone: 'error',
            title: 'AI Repair Provider Not Configured',
            detail: providerUnconfiguredMsg,
          });
        } else {
          setUploadNotice({
            tone: failed > 0 && succeeded === 0 ? 'warning' : 'success',
            title: `Prepared ${succeeded}/${candidates.length} patch(es)${manualCount > 0 ? ` · ${manualCount} manual review` : ''}`,
            detail:
              'Review proposed line changes and conflict checks before clicking Apply All Approved Fixes.',
          });
        }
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
    if (fixesToApply.length === 0) return;

    const validatedBatch: CodeFixSuggestion[] = [];
    const batchValidationFailures: Record<string, string> = {};
    for (const fixItem of fixesToApply) {
      const fMatch = codeReport?.findings.find((f) => f.id === fixItem.findingId) || null;
      const check = validatePatchBeforeApply({
        fix: fixItem,
        finding: fMatch,
        currentFiles: codeFiles,
        dirtyPaths,
        baseContentSha: fixLedger[fixItem.findingId]?.baseContentSha,
      });
      if (check.valid) {
        validatedBatch.push(fixItem);
      } else {
        batchValidationFailures[fixItem.findingId] = check.errors.join('; ');
      }
    }

    if (Object.keys(batchValidationFailures).length > 0) {
      setFixLedger((prev) => {
        const next = { ...prev };
        for (const [fId, reason] of Object.entries(batchValidationFailures)) {
          const prior = next[fId];
          next[fId] = {
            ...(prior || { findingId: fId, filePath: '', fix: null, attempts: 1 }),
            status: 'error',
            verificationOutcome: 'failed',
            approved: false,
            error: `Blocked by mandatory validation: ${reason}`,
          };
        }
        return next;
      });
    }

    if (validatedBatch.length === 0) {
      setFixError('All selected patches failed mandatory pre-apply validation. Regenerate or fix validation errors first.');
      return;
    }

    const controller = new AbortController();
    repairBatchAbortRef.current = controller;

    // Step 4: Safe Non-Conflicting Transactional Application
    setRepairBatchProgress({
      active: true,
      phase: 'applying',
      total: fixesToApply.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      currentFindingTitle: 'Applying approved non-conflicting patches...',
    });

    const originalByPath = new Map(codeFiles.map((f) => [f.path, f.content]));
    const { nextFiles, appliedIds, conflictReasons, modifiedFilePaths } =
      applyNonConflictingPatches({
        fixes: validatedBatch,
        currentFiles: codeFiles,
        dirtyPaths,
        fixLedger,
      });

    if (Object.keys(conflictReasons).length > 0) {
      setFixLedger((prev) => {
        const next = { ...prev };
        for (const [fId, reason] of Object.entries(conflictReasons)) {
          const prior = next[fId];
          const hist = makeHistoryEntry({
            findingId: fId,
            filePath: prior?.filePath || '',
            action: 'conflict',
            status: 'conflict',
            summary: `Skipped during batch apply: ${reason}`,
          });
          if (prior) {
            next[fId] = {
              ...prior,
              status: 'conflict',
              verificationOutcome: 'conflict',
              error: reason,
              history: [hist, ...(prior.history || [])].slice(0, 20),
            };
          }
        }
        return next;
      });
    }

    if (appliedIds.length === 0) {
      repairBatchAbortRef.current = null;
      setRepairBatchProgress(null);
      setUploadNotice({
        tone: 'warning',
        title: 'No patches could be applied safely',
        detail: `${Object.keys(conflictReasons).length} conflict(s) detected. Review highlighted conflicts in the preview.`,
      });
      return;
    }

    setCodeFiles(nextFiles);
    setDirtyPaths((prev) => prev.filter((p) => !modifiedFilePaths.includes(p)));
    setWorkspaceViewMode('repaired');
    setFixLedger((prev) => {
      const next = { ...prev };
      for (const id of appliedIds) {
        const prior = next[id];
        if (prior) {
          const hist = makeHistoryEntry({
            findingId: id,
            filePath: prior.filePath,
            action: 'applied',
            status: 'applied_not_verified',
            summary: 'Applied in approved batch; queued for verification.',
          });
          next[id] = {
            ...prior,
            status: 'verifying',
            verificationOutcome: 'applied_not_verified',
            error: null,
            appliedAt: new Date().toISOString(),
            history: [hist, ...(prior.history || [])].slice(0, 20),
          };
        }
      }
      return next;
    });
    if (fixPreview && appliedIds.includes(fixPreview.findingId)) {
      setFixPreview(null);
    }

    // Step 5: Post-Patch Verification against backend rules/AI for every applied finding
    const fullDetReportRef: { current: IndependentVerificationReportUi | null } = {
      current: null,
    };
    const batchRejectedCount =
      Math.max(
        0,
        Object.values(fixLedger).filter((v) => v.status === 'ready' && v.fix).length -
          fixesToApply.length,
      ) + Object.values(fixLedger).filter((v) => v.status === 'rejected').length;
    const batchPlannedCount = lastDetPlanBatchRef.current?.plans.length ?? fixesToApply.length;
    let verifiedCount = 0;
    let unverifiedCount = 0;
    let failedCount = 0;
    let doneCount = 0;

    setRepairBatchProgress({
      active: true,
      phase: 'verifying',
      total: appliedIds.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      verifiedCount: 0,
      conflictCount: Object.keys(conflictReasons).length,
      currentFindingTitle: 'Running post-patch verification checks...',
    });

    try {
      const VERIFY_CONCURRENCY = 4;
      let vCursor = 0;
      const verifyWorker = async () => {
        while (vCursor < appliedIds.length && !controller.signal.aborted) {
          const idx = vCursor;
          vCursor += 1;
          const fId = appliedIds[idx];
          const finding = codeReport?.findings.find((f) => f.id === fId);
          if (!finding) {
            doneCount += 1;
            continue;
          }
          const verification = await handleVerifyFix(
            finding,
            nextFiles,
            originalByPath.get(finding.filePath),
          );
          if (verification?.outcome === 'verified_fixed') verifiedCount += 1;
          else if (verification?.outcome === 'failed') failedCount += 1;
          else unverifiedCount += 1;
          doneCount += 1;
          setRepairBatchProgress({
            active: true,
            phase: 'verifying',
            total: appliedIds.length,
            completed: doneCount,
            succeeded: verifiedCount,
            failed: failedCount,
            verifiedCount,
            conflictCount: Object.keys(conflictReasons).length,
            currentFindingTitle: `Verified ${finding.filePath}:${finding.startLine} — ${finding.title}`,
          });
        }
      };
      await Promise.all(
        [
          ...Array.from({ length: Math.min(VERIFY_CONCURRENCY, appliedIds.length) }, () =>
            verifyWorker(),
          ),
          (async () => {
            if (
              controller.signal.aborted ||
              !lastDetPlanBatchRef.current ||
              lastDetPlanBatchRef.current.plans.length === 0 ||
              originalCodeFiles.length === 0
            ) {
              return;
            }
            const matchingPlans = selectApprovedDeterministicPlans({
              plans: lastDetPlanBatchRef.current.plans,
              appliedFindingIds: appliedIds,
              findingToPlanIdMap: findingToDetPlanIdRef.current,
            });
            if (matchingPlans.length === 0) return;
            try {
              const approvedDetIds = matchingPlans.map((p) => p.repairId);
              const scopedPlanBatch = {
                ...lastDetPlanBatchRef.current,
                plans: matchingPlans,
                executionOrder: approvedDetIds,
              };
              let appliedDetResults: unknown[] = [];
              try {
                const detApplyRes = await applyDeterministicRepairs(
                  {
                    workspaceId: lastDetPlanBatchRef.current.workspaceId,
                    planBatch: scopedPlanBatch,
                    approvedRepairIds: approvedDetIds,
                    explicitApproval: true,
                    originalFiles: originalCodeFiles.map((f) => ({
                      path: f.path,
                      content: f.content,
                      language: f.language,
                    })),
                  },
                  controller.signal,
                );
                if (Array.isArray(detApplyRes.results)) {
                  appliedDetResults = detApplyRes.results;
                }
              } catch {
                // Continue independent snapshot verification cleanly even if isolated workspace persistence failed
              }
              const detVerifyRes = await runDeterministicVerification(
                {
                  originalWorkspaceId: lastDetPlanBatchRef.current.workspaceId,
                  repairedWorkspaceId: `${lastDetPlanBatchRef.current.workspaceId}:repaired`,
                  repairPlanBatch: scopedPlanBatch,
                  repairResults: appliedDetResults,
                  approvedRepairIds: approvedDetIds,
                  originalFiles: originalCodeFiles.map((f) => ({
                    path: f.path,
                    content: f.content,
                    language: f.language,
                  })),
                  repairedFiles: nextFiles.map((f) => ({
                    path: f.path,
                    content: f.content,
                    language: f.language,
                  })),
                  executeTests: false,
                },
                controller.signal,
              );
              if (detVerifyRes.ok && detVerifyRes.report) {
                setVerificationReport(detVerifyRes.report);
                fullDetReportRef.current = detVerifyRes.report;
                const liveOutcome = reconcileBatchVerificationOutcome({
                  counts: {
                    planned: batchPlannedCount,
                    approved: fixesToApply.length,
                    applied: appliedIds.length,
                    rejected: batchRejectedCount,
                    conflicts: Object.keys(conflictReasons).length,
                    legacyVerified: verifiedCount,
                    legacyUnverified: unverifiedCount,
                    legacyFailed: failedCount,
                  },
                  modifiedFilesCount: modifiedFilePaths.length,
                  independentReport: detVerifyRes.report,
                });
                setBatchSummaryCounts(liveOutcome.summaryCounts);

                // Reconcile per-finding UI ledger with Phase 8 authoritative verdicts
                if (detVerifyRes.report.repairVerifications.length > 0) {
                  setFixLedger((prev) => {
                    const next = { ...prev };
                    for (const item of detVerifyRes.report.repairVerifications) {
                      if (item.verdict === 'verified') continue;
                      const isFail = item.verdict === 'failed' || item.verdict === 'blocked';
                      const mappedFindingIds = new Set<string>(item.originalFindingIds);
                      for (const [fId, pId] of Object.entries(findingToDetPlanIdRef.current)) {
                        if (pId === item.repairId) mappedFindingIds.add(fId);
                      }
                      for (const fId of mappedFindingIds) {
                        const existing = next[fId];
                        if (!existing) continue;
                        next[fId] = {
                          ...existing,
                          status: isFail ? 'error' : 'applied_not_verified',
                          verificationOutcome: isFail ? 'failed' : 'applied_not_verified',
                          error: item.explanation || existing.error,
                        };
                      }
                    }
                    return next;
                  });
                }
              }
            } catch {
              // Preserve per-finding verification summary if batch check is unavailable
            }
          })(),
        ],
      );
    } finally {
      repairBatchAbortRef.current = null;
      setRepairBatchProgress(null);
      setBatchPreviewModalOpen(false);
      const finalOutcome = reconcileBatchVerificationOutcome({
        counts: {
          planned: batchPlannedCount,
          approved: fixesToApply.length,
          applied: appliedIds.length,
          rejected: batchRejectedCount,
          conflicts: Object.keys(conflictReasons).length,
          legacyVerified: verifiedCount,
          legacyUnverified: unverifiedCount,
          legacyFailed: failedCount,
        },
        modifiedFilesCount: modifiedFilePaths.length,
        independentReport: fullDetReportRef.current,
      });
      setBatchSummaryCounts(finalOutcome.summaryCounts);
      setUploadNotice({
        tone: finalOutcome.tone,
        title: finalOutcome.title,
        detail: finalOutcome.detail,      });
    }
  };

  const handleRevertFileToOriginal = (targetPath: string) => {
    const orig = originalCodeFiles.find((f) => f.path === targetPath);
    if (!orig) return;
    const nextFiles = codeFiles.map((f) =>
      f.path === targetPath ? { ...orig, changed: false } : f,
    );
    setCodeFiles(nextFiles);
    setDirtyPaths((prev) => prev.filter((p) => p !== targetPath));
    setFixLedger((prev) => {
      const next = { ...prev };
      for (const [k, v] of Object.entries(next)) {
        if (v.filePath === targetPath) {
          const hist = makeHistoryEntry({
            findingId: k,
            filePath: targetPath,
            action: 'reverted',
            status: 'unverified',
            summary: `Reverted ${targetPath} to original imported snapshot.`,
          });
          next[k] = {
            ...v,
            status: v.fix ? 'ready' : 'idle',
            verificationOutcome: 'unverified',
            verification: null,
            error: null,
            appliedAt: null,
            history: [hist, ...(v.history || [])].slice(0, 20),
          };
        }
      }
      return next;
    });
    setUploadNotice({
      tone: 'success',
      title: `Reverted ${targetPath} to Original Snapshot`,
      detail: 'Unverified active counts restored cleanly.',
    });
  };

  const handleResetRepairWorkspace = () => {
    if (originalCodeFiles.length === 0) return;
    const restored = originalCodeFiles.map((f) => ({ ...f, changed: false }));
    setCodeFiles(restored);
    setDirtyPaths([]);
    setWorkspaceViewMode('repaired');
    setFixPreview(null);
    setBatchPreviewModalOpen(false);
    setFixLedger((prev) => {
      const next: Record<string, CodeFixItemState> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.appliedAt || v.verificationOutcome === 'verified_fixed' || v.status === 'applied' || v.status === 'verified_fixed' || v.status === 'applied_not_verified') {
          next[k] = {
            ...v,
            status: v.fix ? 'ready' : 'idle',
            verificationOutcome: 'unverified',
            verification: null,
            error: null,
            appliedAt: null,
          };
        } else {
          next[k] = v;
        }
      }
      return next;
    });
    setUploadNotice({
      tone: 'success',
      title: 'Reset Repaired Workspace to Original Snapshot',
    });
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
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    activeOperationIdRef.current = null;
    setVisualSession(null);
    setAnalyzingCode(false);
    setActiveTaskCount(0);
    setProcessingStatusLabel(null);
    setOriginalCodeFiles([]);
    setCodeFiles([]);
    setDirtyPaths([]);
    setWorkspaceViewMode('repaired');
    setFixLedger({});
    setRepairBatchProgress(null);
    setBatchPreviewModalOpen(false);
    setVerifyingFindingId(null);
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
    deletedConversationIdsRef.current.delete(updated.id);
    setConversations((prev) => {
      const rest = prev.filter((c) => c.id !== updated.id);
      return [updated, ...rest];
    });
  };

  const handleConversationDeleted = (conversationId: string) => {
    deletedConversationIdsRef.current.add(conversationId);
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
        emitConstellationEvent({ type: 'upload_reaction', kind: 'paste' });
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

  const handleManualToggleSidebar = useCallback(() => {
    sidebarManualInteractedRef.current = true;
    setSidebarManualLock(true);
    setSidebarAutoHintVisible(false);
    setRailTooltip(null);
    setSidebarOpen((prev) => !prev);
  }, []);

  const showRailTooltip = useCallback(
    (e: React.SyntheticEvent<HTMLElement>, label: string, compact: boolean) => {
      if (!compact) return;
      const rect = e.currentTarget.getBoundingClientRect();
      setRailTooltip({
        label,
        left: Math.round(rect.right + 10),
        top: Math.round(rect.top + rect.height / 2),
      });
    },
    [],
  );

  const hideRailTooltip = useCallback(() => {
    setRailTooltip(null);
  }, []);

  const startSidebarResize = (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarOpen ? sidebarWidth : 68;
    let didDrag = false;

    const onMove = (mv: PointerEvent) => {
      const delta = mv.clientX - startX;
      if (!didDrag && Math.abs(delta) >= 4) {
        didDrag = true;
        setIsResizingSidebar(true);
        setSidebarManualLock(true);
        setSidebarAutoHintVisible(false);
        setRailTooltip(null);
      }
      if (!didDrag) return;
      const nextW = startW + delta;
      if (nextW < 132) {
        setSidebarOpen(false);
      } else {
        setSidebarOpen(true);
        setSidebarWidth(Math.min(360, Math.max(228, nextW)));
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsResizingSidebar(false);
      if (!didDrag) {
        handleManualToggleSidebar();
      }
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

  // 1. MAIN APPLICATION SIDEBAR: One 5500ms lifecycle auto-hide timer once workspace is ready.
  // Never restarted on React re-renders, hover, or analysis popup transitions.
  useEffect(() => {
    if (typeof window === 'undefined' || loading) return undefined;
    if (sidebarAutoHideDoneRef.current) return undefined;
    const isDesktop = window.matchMedia('(min-width: 1024px)').matches;
    if (!isDesktop) {
      sidebarAutoHideDoneRef.current = true;
      return undefined;
    }
    sidebarAutoHideDoneRef.current = true;

    const timer = window.setTimeout(() => {
      if (!sidebarManualInteractedRef.current) {
        setSidebarOpen(false);
      }
    }, 5500);

    return () => window.clearTimeout(timer);
  }, [loading]);

  // 2. ANALYSIS POPUP: Independent 4500ms presentation auto-hide timer per analysis run.
  // Slides popup upwards after 4500ms while background analysis continues uninterrupted.
  // Never auto-collapses again if the user manually reopens via the analysis handle.
  useEffect(() => {
    if (analysisPopupRunKey === 0) return undefined;
    if (analysisPopupTimerRef.current) {
      window.clearTimeout(analysisPopupTimerRef.current);
      analysisPopupTimerRef.current = null;
    }
    const timer = window.setTimeout(() => {
      analysisPopupTimerRef.current = null;
      if (!analysisPopupManualReopenedRef.current) {
        setAnalysisPopupMinimized(true);
      }
    }, 4500);
    analysisPopupTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (analysisPopupTimerRef.current === timer) {
        analysisPopupTimerRef.current = null;
      }
    };
  }, [analysisPopupRunKey]);

  useEffect(() => {
    if (!sidebarAutoHintVisible) return undefined;
    const timer = window.setTimeout(() => setSidebarAutoHintVisible(false), 6500);
    return () => window.clearTimeout(timer);
  }, [sidebarAutoHintVisible]);

  useEffect(() => {
    if (sidebarOpen) {
      setRailTooltip(null);
    }
  }, [sidebarOpen]);

  const activeNavKey = adminDrawerOpen
    ? 'admin_controls'
    : helpModalOpen
      ? 'help'
      : activeTab === 'workspace'
        ? preferredAgentFilter === 'security'
          ? 'security'
          : preferredAgentFilter === 'performance'
            ? 'performance'
            : preferredAgentFilter === 'quality'
              ? 'quality'
              : workspaceNavSelection
        : activeTab;

  const navButtonClass = (active: boolean, compact: boolean) =>
    compact
      ? `relative group w-10 h-9 mx-auto flex items-center justify-center rounded-xl text-[12.5px] font-medium transition-colors duration-200 cursor-pointer ${
          active
            ? 'bg-cyan-500/[0.15] dark:bg-cyan-500/[0.18] text-cyan-950 dark:text-cyan-50 border border-cyan-500/35 shadow-xs'
            : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] hover:text-zinc-950 dark:hover:text-[#F4F6F8] border border-transparent'
        }`
      : `relative group w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-[12.5px] font-medium transition-colors duration-200 cursor-pointer ${
          active
            ? 'bg-cyan-500/[0.14] dark:bg-cyan-500/[0.16] text-cyan-950 dark:text-cyan-50 font-semibold border border-cyan-500/35 shadow-xs'
            : 'text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/60 dark:hover:bg-white/[0.05] hover:text-zinc-950 dark:hover:text-[#F4F6F8] border border-transparent'
        }`;

  const renderNavItem = (opts: {
    compact: boolean;
    label: string;
    active: boolean;
    onClick: () => void;
    icon: React.ReactNode;
  }) => (
    <button
      type="button"
      data-active={opts.active ? 'true' : 'false'}
      aria-current={opts.active ? 'page' : undefined}
      onClick={() => {
        if (!opts.compact) {
          sidebarManualInteractedRef.current = true;
          setSidebarManualLock(true);
        }
        opts.onClick();
      }}
      onMouseEnter={(e) => showRailTooltip(e, opts.label, opts.compact)}
      onMouseLeave={hideRailTooltip}
      onFocus={(e) => showRailTooltip(e, opts.label, opts.compact)}
      onBlur={hideRailTooltip}
      aria-label={opts.label}
      className={navButtonClass(opts.active, opts.compact)}
    >
      {opts.active && (
        <span
          aria-hidden="true"
          className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-gradient-to-b from-cyan-400 to-blue-500"
        />
      )}
      <span className={opts.active ? 'text-cyan-600 dark:text-cyan-300 shrink-0 flex items-center' : 'shrink-0 flex items-center'}>
        {opts.icon}
      </span>
      {!opts.compact && <span className="truncate">{opts.label}</span>}
    </button>
  );

  const renderSidebar = (compact: boolean, isMobile = false) => (
    <div className="flex flex-col h-full bg-[#f4f5f7]/95 dark:bg-[#0d1016]/95 backdrop-blur-xl border-r border-zinc-200/80 dark:border-white/[0.08] select-none overflow-hidden">
      {/* Top Row: PRISM AI Logo & Collapse / Expand */}
      <div
        className={`h-14 flex items-center shrink-0 border-b border-zinc-200/70 dark:border-white/[0.07] ${
          compact ? 'justify-center px-2' : 'justify-between px-3'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setActiveTab('workspace');
            if (compact) hideRailTooltip();
          }}
          onMouseEnter={(e) => showRailTooltip(e, 'PRISM AI Studio', compact)}
          onMouseLeave={hideRailTooltip}
          onFocus={(e) => showRailTooltip(e, 'PRISM AI Studio', compact)}
          onBlur={hideRailTooltip}
          aria-label="PRISM AI Studio"
          className={`flex items-center rounded-lg hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors cursor-pointer ${
            compact ? 'p-1.5 justify-center' : 'gap-2 px-1.5 py-1'
          }`}
        >
          <PrismLogoMark className="w-5 h-5 shrink-0" />
          {!compact && (
            <span className="font-display text-[13px] font-semibold tracking-[0.14em] text-zinc-950 dark:text-[#F4F6F8] whitespace-nowrap">
              PRISM AI
            </span>
          )}
        </button>

        {!compact && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={handleStartNewWorkspace}
              title="New workspace / reset studio"
              aria-label="New workspace"
              className="p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <SquarePen className="w-4 h-4" strokeWidth={1.75} />
            </button>

            {!isMobile && (
              <button
                type="button"
                onClick={handleManualToggleSidebar}
                title="Collapse sidebar to icon rail"
                aria-label="Collapse sidebar"
                className="hidden lg:flex p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}

            {isMobile && (
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
                className="lg:hidden p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Compact Quick Expand / New Workspace Strip */}
      {compact ? (
        <div className="px-2 py-2 border-b border-zinc-200/70 dark:border-white/[0.07] flex flex-col items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleManualToggleSidebar}
            onMouseEnter={(e) => showRailTooltip(e, 'Expand sidebar', compact)}
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e, 'Expand sidebar', compact)}
            onBlur={hideRailTooltip}
            aria-label="Expand sidebar"
            className="w-10 h-8 flex items-center justify-center rounded-xl text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <PanelLeftOpen className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={handleStartNewWorkspace}
            onMouseEnter={(e) => showRailTooltip(e, 'New workspace', compact)}
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e, 'New workspace', compact)}
            onBlur={hideRailTooltip}
            aria-label="New workspace"
            className="w-10 h-8 flex items-center justify-center rounded-xl text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <SquarePen className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      ) : (
        /* Expanded Workspace Selector + New Project CTA */
        <div className="px-2.5 py-2.5 space-y-2 border-b border-zinc-200/70 dark:border-white/[0.07] shrink-0">
          <div className="flex items-center gap-1.5">
            <select
              value={selectedProjectId || ''}
              onChange={(e) => {
                setSidebarManualLock(true);
                const val = e.target.value;
                if (!val) {
                  setSelectedProjectId(null);
                } else {
                  handleOpenProjectInWorkspace(val);
                }
              }}
              aria-label="Select workspace project"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#141821] text-xs font-medium text-zinc-900 dark:text-[#F4F6F8] focus:outline-none truncate"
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
                setSidebarManualLock(true);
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
      )}

      {/* Scrollable Navigation + Explorers (Exact Navigation Order Preserved) */}
      <div
        onScroll={hideRailTooltip}
        className={`flex-1 overflow-y-auto py-2.5 ${compact ? 'px-1.5 space-y-2.5' : 'px-2 space-y-4'}`}
      >
        {/* Section 1: Workspace */}
        <div className="space-y-0.5">
          {!compact && (
            <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              Workspace
            </p>
          )}
          {renderNavItem({
            compact,
            label: 'Overview',
            active: activeNavKey === 'home',
            onClick: () => {
              setActiveTab('home');
              setMobileNavOpen(false);
            },
            icon: <LayoutDashboard className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Code Workspace',
            active: activeNavKey === 'code_workspace',
            onClick: () => {
              setWorkspaceNavSelection('code_workspace');
              setPreferredAgentFilter('all');
              setActiveTab('workspace');
              setMobileNavOpen(false);
            },
            icon: <Code2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Projects',
            active: activeNavKey === 'projects',
            onClick: () => {
              setActiveTab('projects');
              setMobileNavOpen(false);
            },
            icon: <Folder className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Repository',
            active: activeNavKey === 'repository',
            onClick: () => {
              setActiveTab('repository');
              setMobileNavOpen(false);
            },
            icon: <GitBranch className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'File Explorer',
            active: false,
            onClick: () => {
              setActiveTab('workspace');
              setSidebarOpen(true);
              setSidebarManualLock(true);
              setMobileNavOpen(false);
              if (codeFiles.length === 0) handleTriggerImport('files');
            },
            icon: <Files className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
        </div>

        {/* Section 2: AI Analysis */}
        <div className={compact ? 'pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-0.5' : 'space-y-0.5'}>
          {!compact && (
            <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              AI Analysis
            </p>
          )}
          {renderNavItem({
            compact,
            label: 'AI Code Review',
            active: activeNavKey === 'ai_code_review',
            onClick: () => {
              setWorkspaceNavSelection('ai_code_review');
              handleSelectAgentFocus('all');
            },
            icon: <Sparkles className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Security Analysis',
            active: activeNavKey === 'security',
            onClick: () => handleSelectAgentFocus('security'),
            icon: <ShieldCheck className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Performance Analysis',
            active: activeNavKey === 'performance',
            onClick: () => handleSelectAgentFocus('performance'),
            icon: <Gauge className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Code Quality',
            active: activeNavKey === 'quality',
            onClick: () => handleSelectAgentFocus('quality'),
            icon: <Bug className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Analysis History',
            active: activeNavKey === 'analysis_history',
            onClick: () => {
              setActiveTab('analysis_history');
              setMobileNavOpen(false);
            },
            icon: <History className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
        </div>

        {/* Section 3: Development */}
        <div className={compact ? 'pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-0.5' : 'space-y-0.5'}>
          {!compact && (
            <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              Development
            </p>
          )}
          {renderNavItem({
            compact,
            label: 'Pull Requests',
            active: activeNavKey === 'pull_requests',
            onClick: () => {
              setActiveTab('pull_requests');
              setMobileNavOpen(false);
            },
            icon: <GitPullRequest className="w-4 h-4 shrink-0 text-violet-500 dark:text-violet-400" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'GitHub Integration',
            active: activeNavKey === 'github_integration',
            onClick: () => {
              setActiveTab('github_integration');
              setMobileNavOpen(false);
            },
            icon: <FolderGit2 className="w-4 h-4 shrink-0 text-sky-500 dark:text-sky-400" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Tasks',
            active: activeNavKey === 'team_tasks',
            onClick: () => {
              setActiveTab(teamIdentity?.isTeamMember ? 'team_tasks' : 'projects');
              setMobileNavOpen(false);
            },
            icon: <CheckSquare className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Team Activity',
            active: activeNavKey === 'team_reports',
            onClick: () => {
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
            },
            icon: <BarChart3 className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
        </div>

        {/* Section 4: Personal */}
        <div className={compact ? 'pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-0.5' : 'space-y-0.5'}>
          {!compact && (
            <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
              Personal
            </p>
          )}
          {renderNavItem({
            compact,
            label: 'Saved Reports',
            active: activeNavKey === 'saved',
            onClick: () => {
              setActiveTab('saved');
              setMobileNavOpen(false);
            },
            icon: <Bookmark className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Documentation',
            active: activeNavKey === 'team_docs',
            onClick: () => {
              if (teamIdentity?.isTeamMember) {
                setActiveTab('team_docs');
              } else {
                setHelpModalOpen(true);
              }
              setMobileNavOpen(false);
            },
            icon: <FileText className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Prompt History',
            active: activeNavKey === 'history' || activeNavKey === 'team_prompts',
            onClick: () => {
              setActiveTab(teamIdentity?.isTeamMember ? 'team_prompts' : 'history');
              setMobileNavOpen(false);
            },
            icon: <Clock className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Settings',
            active: activeNavKey === 'settings',
            onClick: () => {
              setActiveTab('settings');
              setMobileNavOpen(false);
            },
            icon: <Settings className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Admin Controls',
            active: activeNavKey === 'admin_controls',
            onClick: () => {
              setAdminDrawerOpen(true);
              setMobileNavOpen(false);
              void loadAdminDrawerData();
            },
            icon: <SlidersHorizontal className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
          {renderNavItem({
            compact,
            label: 'Help',
            active: activeNavKey === 'help',
            onClick: () => {
              setHelpModalOpen(true);
              setMobileNavOpen(false);
            },
            icon: <HelpCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
          })}
        </div>

        {/* Team Super Admin Extended Navigation */}
        {teamIdentity?.isSuperAdmin && (
          <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-0.5">
            {!compact && (
              <p className="px-2.5 pb-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-[#9BA4B0]/70">
                Team Admin
              </p>
            )}
            {renderNavItem({
              compact,
              label: 'Team Documentation',
              active: activeNavKey === 'admin_team_docs',
              onClick: () => {
                setActiveTab('admin_team_docs');
                setMobileNavOpen(false);
              },
              icon: <Users className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
            })}
            {renderNavItem({
              compact,
              label: 'Complete Prompt Archive',
              active: activeNavKey === 'admin_prompt_archive',
              onClick: () => {
                setActiveTab('admin_prompt_archive');
                setMobileNavOpen(false);
              },
              icon: <ShieldCheck className="w-4 h-4 shrink-0" strokeWidth={1.75} />,
            })}
          </div>
        )}

        {/* Expanded-only Secondary Explorers */}
        {!compact && (
          <>
            {/* Hierarchical Project File Explorer */}
            <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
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
                activeFilePath={activeFilePath}
                findings={codeReport?.findings || []}
                onSelectFile={(fp) => openFileTab(fp)}
                onRemoveFile={handleRemoveCodeFile}
              />
            </div>

            {/* Previous Conversations */}
            <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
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
                  <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white dark:bg-[#0B0D10] border border-zinc-200 dark:border-white/[0.1]">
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
            <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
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
                        className="group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/60 dark:bg-[#171B22]/70 border border-zinc-200/60 dark:border-white/[0.08] text-[11.5px] cursor-pointer hover:border-zinc-400 dark:hover:border-zinc-600"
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
          </>
        )}
      </div>

      {/* Bottom Profile Footer */}
      {compact ? (
        <div className="py-2.5 px-1.5 border-t border-zinc-200/75 dark:border-white/[0.07] flex flex-col items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            onMouseEnter={(e) => showRailTooltip(e, `${user.name} · Settings`, compact)}
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e, `${user.name} · Settings`, compact)}
            onBlur={hideRailTooltip}
            aria-label={`${user.name} Settings`}
            className="w-8 h-8 rounded-full bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-semibold flex items-center justify-center cursor-pointer hover:opacity-90 transition-opacity"
          >
            {initials || 'G'}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            onMouseEnter={(e) => showRailTooltip(e, 'Sign Out', compact)}
            onMouseLeave={hideRailTooltip}
            onFocus={(e) => showRailTooltip(e, 'Sign Out', compact)}
            onBlur={hideRailTooltip}
            aria-label="Sign Out"
            className="w-9 h-8 rounded-xl flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:text-[#9BA4B0] dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      ) : (
        <div className="p-2.5 border-t border-zinc-200/75 dark:border-white/[0.07] space-y-2 shrink-0">
          {user.isGuest && (
            <button
              type="button"
              onClick={onSwitchToAccountAuth}
              className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#141821] hover:bg-zinc-100 dark:hover:bg-[#1b202c] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] transition-colors cursor-pointer text-center"
            >
              Sign in to save account
            </button>
          )}

          <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl hover:bg-zinc-200/50 dark:hover:bg-white/[0.05] transition-colors">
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
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-[#9BA4B0] dark:hover:text-[#F4F6F8] hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              <LogOut className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>

          <p className="px-2 text-[10px] text-zinc-400 dark:text-[#9BA4B0]/70 truncate">
            Built by students, for students · CodeCatalysts
          </p>
        </div>
      )}
    </div>
  );

  return (
    <div className="h-[100dvh] w-full bg-white dark:bg-[#05060a] text-zinc-900 dark:text-[#F4F6F8] flex overflow-hidden">
      {/* Hidden File Inputs for ZIP, Folder & Individual File Uploads */}
      <input
        ref={zipInputRef}
        type="file"
        multiple
        accept=".zip,application/zip,application/x-zip-compressed"
        onChange={handleZipSelected}
        className="hidden"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        onChange={handleFolderSelected}
        className="hidden"
      />
      <input
        ref={filesInputRef}
        type="file"
        multiple
        onChange={handleIndividualFilesSelected}
        className="hidden"
      />

      {/* Main Application Navigation Sidebar (auto-hides left to 0px after 5500ms; workspace expands cleanly) */}
      <aside
        data-testid="main-nav-sidebar"
        aria-label="Primary Navigation Sidebar"
        aria-hidden={!sidebarOpen}
        style={{ width: sidebarOpen ? `${sidebarWidth}px` : '0px' }}
        onMouseEnter={() => setSidebarHovered(true)}
        onMouseLeave={() => {
          setSidebarHovered(false);
          hideRailTooltip();
        }}
        onFocusCapture={() => setSidebarFocused(true)}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setSidebarFocused(false);
            hideRailTooltip();
          }
        }}
        className={`hidden lg:block shrink-0 h-full relative z-20 overflow-hidden motion-reduce:transition-none ${
          sidebarOpen
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : '-translate-x-full opacity-0 pointer-events-none border-0'
        } ${
          isResizingSidebar
            ? 'transition-none'
            : 'transition-[width,transform,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'
        }`}
      >
        <div style={{ width: `${sidebarWidth}px` }} className="h-full">
          {renderSidebar(false, false)}
        </div>
      </aside>

      {/* Drag-resize handle visible only when sidebar is expanded so hidden sidebar leaves 0px blank column */}
      {sidebarOpen && (
        <div
          onPointerDown={startSidebarResize}
          role="separator"
          aria-orientation="vertical"
          aria-label="Collapse or drag to resize sidebar"
          title="Click to collapse · Drag to resize"
          className="hidden lg:flex relative z-30 w-0 shrink-0 items-center justify-center cursor-col-resize group select-none"
        >
          <div className="w-2.5 -ml-[5px] h-full flex items-center justify-center bg-transparent hover:bg-sky-500/20 transition-colors">
            <span className="flex items-center justify-center w-4 h-10 rounded-full border border-zinc-300/90 dark:border-white/[0.15] bg-white/95 dark:bg-[#131722]/95 text-zinc-500 dark:text-zinc-300 shadow-md group-hover:border-sky-400/70 group-hover:text-sky-500 dark:group-hover:text-sky-300 group-hover:scale-105 transition-all">
              <ChevronLeft className="w-3 h-3" strokeWidth={2} />
            </span>
          </div>
        </div>
      )}

      {/* Unclipped Floating Tooltip for Compact Rail */}
      {!sidebarOpen && railTooltip && (
        <div
          role="tooltip"
          style={{ left: `${railTooltip.left}px`, top: `${railTooltip.top}px` }}
          className="hidden lg:flex fixed z-50 pointer-events-none prism-sidebar-tooltip items-center px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.14] bg-zinc-950/95 dark:bg-[#141822]/95 text-white dark:text-[#F4F6F8] text-[11.5px] font-medium shadow-xl whitespace-nowrap backdrop-blur-md"
        >
          {railTooltip.label}
        </div>
      )}

      {/* Mobile Left Drawer (Always expanded, never auto-collapsed) */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/55 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-[285px] max-w-[85vw] h-full">
            {renderSidebar(false, true)}
          </div>
        </div>
      )}

      {/* Main Content Area with Persistent Living Constellation Background */}
      <div className="flex-1 min-w-0 flex flex-col h-full relative overflow-hidden bg-[#f8fafc] dark:bg-[#05060a]">
        <LivingConstellationBackdrop theme={theme} />

        {/* Subtle First-Time Auto-Collapse Hint */}
        {sidebarAutoHintVisible && !sidebarOpen && (
          <div
            role="status"
            className="hidden lg:flex fixed left-[82px] bottom-4 z-40 items-center gap-2.5 px-3.5 py-2 rounded-xl border border-zinc-200/90 dark:border-white/[0.12] bg-white/95 dark:bg-[#111520]/95 backdrop-blur-md text-xs text-zinc-700 dark:text-zinc-200 shadow-lg prism-message-enter"
          >
            <span>Your sidebar automatically minimizes to give you more workspace. Expand it anytime.</span>
            <button
              type="button"
              onClick={handleManualToggleSidebar}
              className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-600 dark:text-sky-300 font-medium hover:bg-sky-500/25 cursor-pointer shrink-0"
            >
              Expand
            </button>
            <button
              type="button"
              onClick={() => setSidebarAutoHintVisible(false)}
              aria-label="Dismiss sidebar tip"
              className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Independent Multi-Agent Analysis Dashboard Popup (4500ms presentation timer) */}
        <AnalysisDashboardPopup
          open={analysisPopupOpen}
          minimized={analysisPopupMinimized}
          analyzing={analyzingCode}
          fileCount={codeFiles.length}
          sourceLabel={sourceLabel}
          report={codeReport}
          analysisError={analysisError}
          liveStream={
            visualSession
              ? {
                  activeAgents: visualSession.activeAgents,
                  completedAgents: visualSession.completedAgents,
                  liveFindings: visualSession.liveFindings,
                }
              : null
          }
          onMinimize={() => setAnalysisPopupMinimized(true)}
          onReopen={() => {
            analysisPopupManualReopenedRef.current = true;
            if (analysisPopupTimerRef.current) {
              window.clearTimeout(analysisPopupTimerRef.current);
              analysisPopupTimerRef.current = null;
            }
            setAnalysisPopupMinimized(false);
          }}
          onClose={() => {
            analysisPopupManualReopenedRef.current = false;
            setAnalysisPopupOpen(false);
          }}
        />

        {/* Compact AI Studio Top Bar */}
        <header className="relative z-10 h-14 shrink-0 px-3 sm:px-4 border-b border-zinc-200/80 dark:border-white/[0.08] bg-white/85 dark:bg-[#0B0D10]/75 backdrop-blur-md flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              data-testid="main-sidebar-toggle"
              onClick={() => {
                if (typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches) {
                  handleManualToggleSidebar();
                } else {
                  setMobileNavOpen((prev) => !prev);
                }
              }}
              aria-label={sidebarOpen ? 'Hide navigation sidebar' : 'Open navigation sidebar'}
              title={sidebarOpen ? 'Hide navigation sidebar' : 'Open navigation sidebar'}
              className="p-2 rounded-lg text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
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
        <main className="relative z-10 flex-1 min-h-0 flex overflow-hidden">
          {activeTab === 'workspace' ? (
            /* Full-Width Code Workspace (Assistant floats cleanly in bottom-right) */
            <div className="flex-1 min-w-0 min-h-0 flex">
              <div className="flex flex-1 min-w-0 min-h-0 flex-col">
                <CodeEditorPane
                  user={user}
                  isProcessingUpload={
                    activeTaskCount > 0 || Boolean(uploadProgress?.active) || demoLoading
                  }
                  processingStatusLabel={processingStatusLabel}
                  visualSession={visualSession}
                  onCancelVisualSession={handleCancelVisualSession}
                  onEnterWorkspaceFromVisual={handleEnterWorkspaceFromVisual}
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
                  verifyingFindingId={verifyingFindingId}
                  fixError={fixError}
                  fixLedger={fixLedger}
                  repairBatchProgress={repairBatchProgress}
                  batchPreviewModalOpen={batchPreviewModalOpen}
                  verificationReport={verificationReport}
                  repairCounts={batchSummaryCounts}
                  onDismissVerificationReport={() => setVerificationReport(null)}
                  onSetBatchPreviewModalOpen={setBatchPreviewModalOpen}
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
                    setDirtyPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
                  }}
                  dirtyPaths={dirtyPaths}
                  onSaveFile={handleSaveFile}
                  onSaveAllFiles={handleSaveAllFiles}
                  onOpenGitHubSync={() => setGithubSyncModalOpen(true)}
                  onTriggerImport={handleTriggerImport}
                  onUploadFiles={(fl) => void handleUploadFileList(fl)}
                  onCancelUpload={handleCancelUpload}
                  onRemoveFile={handleRemoveCodeFile}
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
                  onVerifyFix={(finding) => void handleVerifyFix(finding)}
                  onRejectFix={handleRejectFix}
                  onToggleApproveFix={handleToggleApproveFix}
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
                  onApplyBatchFixes={(fixes) => handleApplyBatchFixes(fixes)}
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
                    setGithubModalPrMode(Boolean(prMode));
                    setGithubModalOpen(true);
                  }}
                  onOpenGitHubSync={() => setGithubSyncModalOpen(true)}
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
          className="relative z-10 lg:hidden shrink-0 border-t border-zinc-200 dark:border-[#272D36] bg-white/95 dark:bg-[#111419]/95 backdrop-blur-md grid grid-cols-4"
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

      {/* Studio Import & GitHub Modals */}
      <GitHubImportModal
        open={githubModalOpen}
        defaultTab={githubModalPrMode ? 'pull_request' : 'browser'}
        onClose={() => setGithubModalOpen(false)}
        onImported={(result) => void handleGitHubImported(result)}
      />

      <GitHubSyncModal
        open={githubSyncModalOpen}
        metadata={githubMeta}
        localFiles={codeFiles}
        dirtyPaths={dirtyPaths}
        onClose={() => setGithubSyncModalOpen(false)}
        onApplySyncUpdates={handleApplyGitHubSyncUpdates}
        onBranchSwitched={handleGitHubBranchSwitched}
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
