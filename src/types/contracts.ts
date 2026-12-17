/**
 * Shared TypeScript Contracts for PRISM AI Four-Member Architecture:
 * - P1 (feature/p1-intro-auth): Intro & Authentication UI
 * - P2 (feature/p2-frontend): Dashboard, Sidebar, Workspace, Projects, History, Settings UI
 * - P3 (feature/p3-ai-engine): Gemini AI Engine & Problem-Statement Tools
 * - P4 (feature/p4-backend): Auth Backend, Persistent Storage, API Routes, Integration
 */

export type ThemeMode = 'dark' | 'light';

export type AppSectionId =
  | 'home'
  | 'workspace'
  | 'review'
  | 'tools'
  | 'projects'
  | 'history'
  | 'saved'
  | 'settings'
  | 'help';

export type OAuthProviderId = 'google' | 'github' | 'apple' | 'microsoft';
export type AuthProviderId = OAuthProviderId | 'email' | 'guest';
export type AiWorkspaceMode = 'general' | 'code' | 'writing' | 'analyze';
export type AiSpeedMode = 'fast' | 'deep';

export interface AiProcessStep {
  id: string;
  label: string;
  detail?: string;
  status: 'running' | 'done';
  durationMs?: number;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  isGuest?: boolean;
  avatarUrl: string | null;
  providers: AuthProviderId[];
  createdAt: string;
}

export interface PrismProject {
  id: string;
  userId: string;
  name: string;
  description: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiAttachment {
  name: string;
  mimeType: string;
  size: number;
  content: string;
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  model?: string;
  attachmentNames?: string[];
  processSteps?: AiProcessStep[];
  thoughts?: string;
  durationMs?: number;
}

export interface AiConversation {
  id: string;
  userId: string;
  title: string;
  projectId: string | null;
  mode?: AiWorkspaceMode;
  messages: AiMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface SavedItem {
  id: string;
  userId: string;
  title: string;
  content: string;
  conversationId: string | null;
  projectId: string | null;
  createdAt: string;
}

export interface UserPreferences {
  theme: ThemeMode;
  defaultProjectId: string | null;
}

export interface ActivityEntry {
  id: string;
  type: 'prompt' | 'project_created' | 'saved_item';
  label: string;
  targetId: string;
  timestamp: string;
}

export interface DashboardSummary {
  counts: {
    projects: number;
    conversations: number;
    messages: number;
    savedItems: number;
  };
  recentProjects: PrismProject[];
  recentConversations: AiConversation[];
  recentSaved: SavedItem[];
  recentActivity: ActivityEntry[];
  aiStatus: AiEngineStatus;
}

export interface AiEngineStatus {
  configured: boolean;
  provider: string;
  model: string;
  problemStatementLoaded: boolean;
  message: string;
}

/**
 * Extension contract for P3 problem-statement-specific tools.
 * Once the team supplies the PRISM AI problem statement, concrete tools
 * register here without modifying P2 shell or P4 persistence contracts.
 */
export interface PrismToolSlot {
  id: string;
  name: string;
  status: 'active' | 'awaiting_problem_statement';
  summary: string;
  owner: 'P3';
  endpoint: string | null;
}

/* -------------------------------------------------------------------------- */
/* Imported Workspaces, GitHub Integration & Multi-Agent Code Review Contracts */
/* -------------------------------------------------------------------------- */

export type ImportSourceType =
  | 'github_repo'
  | 'github_pr'
  | 'github_commit'
  | 'zip'
  | 'files'
  | 'diff'
  | 'paste';

export interface ImportedFileEntry {
  path: string;
  language: string;
  size: number;
  lines: number;
  status?: 'added' | 'modified' | 'removed' | 'renamed' | 'unchanged';
  content: string;
  patch?: string;
  truncated?: boolean;
}

export interface ImportedWorkspaceSummary {
  id: string;
  userId: string;
  sourceType: ImportSourceType;
  label: string;
  repoFullName?: string;
  branch?: string;
  commitSha?: string;
  prNumber?: number;
  prTitle?: string;
  totalFiles: number;
  includedFiles: number;
  skippedFiles: number;
  skippedReasons: string[];
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface ImportedWorkspaceDetail extends ImportedWorkspaceSummary {
  files: ImportedFileEntry[];
  rawDiff?: string;
}

export interface GitHubConnectionStatus {
  oauthConfigured: boolean;
  connected: boolean;
  username: string | null;
  avatarUrl: string | null;
  scopes: string[];
  callbackUrl: string;
}

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  language: string | null;
  updatedAt: string;
  htmlUrl: string;
}

export interface GitHubBranchSummary {
  name: string;
  sha: string;
  protected: boolean;
}

export interface GitHubCommitSummary {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
}

export interface GitHubPullRequestSummary {
  number: number;
  title: string;
  state: string;
  headRef: string;
  baseRef: string;
  author: string;
  updatedAt: string;
  htmlUrl: string;
  changedFiles?: number;
  additions?: number;
  deletions?: number;
}

export type ReviewAgentId = 'security' | 'performance' | 'quality';
export type ReviewSeverity = 'critical' | 'high' | 'medium' | 'low';
export type HumanDecisionStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'reviewed'
  | 'false_positive';

export interface ReviewFinding {
  id: string;
  agent: ReviewAgentId;
  contributingAgents: ReviewAgentId[];
  title: string;
  category: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  evidence: string;
  explanation: string;
  severity: ReviewSeverity;
  confidence: number;
  suggestedFix: string;
  proposedPatch?: string;
  ruleId?: string;
  source: 'static' | 'ai' | 'hybrid';
  humanDecision: HumanDecisionStatus;
  reviewerNotes: string;
  aiExplanation?: string;
  updatedAt: string;
}

export interface ReviewAgentRunStatus {
  agent: ReviewAgentId;
  status: 'completed' | 'partial' | 'failed';
  staticFindingsCount: number;
  aiFindingsCount: number;
  durationMs: number;
  message: string;
}

export interface ReviewReportSummary {
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  byAgent: Record<ReviewAgentId, number>;
  accepted: number;
  rejected: number;
  reviewed: number;
  falsePositive: number;
}

export interface PublishedPrCommentRecord {
  id: string;
  repoFullName: string;
  prNumber: number;
  commentUrl: string;
  bodyPreview: string;
  createdAt: string;
}

export interface ReviewReport {
  id: string;
  userId: string;
  importId: string;
  sourceLabel: string;
  sourceType: ImportSourceType;
  repoFullName?: string;
  branch?: string;
  commitSha?: string;
  prNumber?: number;
  analyzedFilesCount: number;
  analyzedFilePaths: string[];
  engineMode: 'static+gemini' | 'static-only';
  diagnosticNote?: string;
  agentStatuses: ReviewAgentRunStatus[];
  summary: ReviewReportSummary;
  findings: ReviewFinding[];
  publishedComments: PublishedPrCommentRecord[];
  createdAt: string;
  updatedAt: string;
}
