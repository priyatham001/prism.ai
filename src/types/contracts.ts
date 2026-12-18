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
  | 'help'
  | 'team_docs'
  | 'team_prompts'
  | 'team_tasks'
  | 'team_reports'
  | 'admin_team_docs'
  | 'admin_prompt_archive';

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
  providerId?: ManagedAiProviderId;
  providerBadge?: string;
  switchedFromProvider?: ManagedAiProviderId | null;
  attachmentNames?: string[];
  processSteps?: AiProcessStep[];
  thoughts?: string;
  durationMs?: number;
  tokensUsed?: number;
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

export type AiHealthState =
  | 'connected'
  | 'connecting'
  | 'temporarily_unavailable'
  | 'configuration_error';

export interface AiEngineStatus {
  configured: boolean;
  provider: string;
  model: string;
  problemStatementLoaded: boolean;
  message: string;
}

export interface AiHealthReport {
  state: AiHealthState;
  configured: boolean;
  provider: string;
  model: string;
  message: string;
  checkedAt: string;
  latencyMs?: number;
  errorCode?: string;
}

export type CodeFindingAgent = 'security' | 'performance' | 'quality' | 'dependencies';
export type ReviewAgentRole = 'security' | 'performance' | 'quality';
export type CodeFindingSeverity = 'critical' | 'high' | 'medium' | 'low';
export type CodeFindingConfidence = 'high' | 'medium' | 'low';
export type CodeFindingDecision = 'pending' | 'accepted' | 'rejected';
export type FindingVerificationStatus =
  | 'confirmed'
  | 'likely'
  | 'needs_human_verification'
  | 'false_positive';
export type AgentExecutionStatus = 'completed' | 'partial' | 'skipped' | 'failed';

export interface AgentTokenUsage {
  provider: ExternalAiProviderId | 'osv' | 'static' | 'none';
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentExecutionSummary {
  agent: ReviewAgentRole | 'dependencies' | 'coordinator';
  status: AgentExecutionStatus;
  provider: ExternalAiProviderId | 'osv' | 'static' | 'none';
  model: string;
  durationMs: number;
  findingsCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  error?: string;
  fallbackUsed?: boolean;
  note?: string;
}

export interface CodeProjectFile {
  path: string;
  name: string;
  content: string;
  language: string;
  size: number;
  sha256?: string;
  changed?: boolean;
  changedLines?: number[];
}

export interface CodeFinding {
  id: string;
  agent: CodeFindingAgent;
  tool: string;
  ruleId: string;
  category?: string;
  title: string;
  description: string;
  severity: CodeFindingSeverity;
  confidence: CodeFindingConfidence;
  confidenceScore?: number;
  filePath: string;
  startLine: number;
  endLine: number;
  isChangedLine?: boolean;
  snippet: string;
  evidence?: string;
  explanation?: string;
  impact?: string;
  recommendation: string;
  decisionStatus?: CodeFindingDecision;
  source?: string;
  verificationStatus?: FindingVerificationStatus;
  contributingAgents?: CodeFindingAgent[];
  mergedFindingIds?: string[];
}

export interface DependencyAdvisory {
  packageName: string;
  version: string;
  ecosystem: string;
  severity: CodeFindingSeverity;
  advisoryId: string;
  summary: string;
  fixedVersion?: string;
}

export interface CodeReviewReport {
  scanId: string;
  analyzedAt: string;
  durationMs: number;
  sourceLabel: string;
  filesScanned: number;
  changedFilesPrioritized: number;
  cacheHits: number;
  duplicatesRemoved: number;
  coordinatorNote: string;
  providerId?: ManagedAiProviderId;
  providerBadge?: string;
  summaryCounts: Record<CodeFindingSeverity, number>;
  byAgent: Record<CodeFindingAgent, number>;
  findings: CodeFinding[];
  dependencyAdvisories: DependencyAdvisory[];
  aiSummary?: string;
  aiPriorities?: string[];
  dependencyCheckStatus: 'checked' | 'skipped' | 'unavailable';
  agentStatuses?: AgentExecutionSummary[];
  coordinatorStatus?: AgentExecutionSummary;
  overallSeverity?: CodeFindingSeverity | 'none';
  overallConfidence?: number;
  tokenUsage?: {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    byAgent: Record<string, AgentTokenUsage>;
  };
  aiAnalysisAvailable?: boolean;
  aiNotice?: string;
  dismissedFindingsCount?: number;
}

export interface GitHubPrPublishCommentInput {
  findingId: string;
  filePath: string;
  line: number;
  body: string;
}

export interface GitHubPrPublishResult {
  ok: boolean;
  reviewId?: number;
  htmlUrl?: string;
  commentsPublished: number;
  skippedDuplicates: number;
  summaryCommentPosted: boolean;
  message: string;
}

export interface CodeFixValidationResult {
  valid: boolean;
  language: string;
  checks: string[];
  warnings: string[];
  errors: string[];
}

export interface CodeFixSuggestion {
  findingId: string;
  filePath: string;
  startLine: number;
  endLine: number;
  explanation: string;
  originalSnippet: string;
  fixedSnippet: string;
  fixedFileContent: string;
  model: string;
  provider?: string;
  attempt?: number;
  durationMs: number;
  validation?: CodeFixValidationResult;
}

export type CodeFixItemStatus =
  | 'idle'
  | 'generating'
  | 'ready'
  | 'applied'
  | 'rejected'
  | 'error';

export interface CodeFixItemState {
  findingId: string;
  filePath: string;
  status: CodeFixItemStatus;
  fix: CodeFixSuggestion | null;
  error: string | null;
  attempts: number;
}

export interface RepairBatchProgress {
  active: boolean;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  currentFindingTitle: string | null;
}

export interface GitHubImportMetadata {
  owner: string;
  repo: string;
  branch: string;
  commitSha?: string;
  pullNumber?: number;
  sourceUrl: string;
  totalFilesFound: number;
  importedFilesCount: number;
  changedFilesCount: number;
  truncated: boolean;
}

export type ManagedAiProviderId =
  | 'gemini'
  | 'groq'
  | 'sambanova'
  | 'openrouter'
  | 'mistral'
  | 'cloudflare'
  | 'nvidia';
export type ExternalAiProviderId = ManagedAiProviderId;
export type ProviderExecutionMode = 'all' | 'auto' | ExternalAiProviderId;

export interface AiProviderDescriptor {
  id: ExternalAiProviderId;
  label: string;
  roleLabel?: string;
  badgeText?: string;
  model: string;
  configured: boolean;
  enabled?: boolean;
  status:
    | 'connected'
    | 'ready'
    | 'not_configured'
    | 'temporarily_unavailable'
    | 'configuration_error'
    | 'disabled';
  message: string;
  latencyMs?: number;
}

export interface ManagedProviderPublic {
  id: ManagedAiProviderId;
  name: string;
  shortLabel: string;
  roleLabel: string;
  model: string;
  badgeText: string;
  envVar: string;
  enabled: boolean;
  configured: boolean;
  hasEnvKey: boolean;
  hasStoredKey: boolean;
  keySource: 'admin_settings' | 'env' | 'none';
  maskedKey: string | null;
  status: 'connected' | 'ready' | 'failed' | 'not_configured' | 'disabled';
  lastError: string | null;
  lastLatencyMs: number | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface ManagedProviderTestResult {
  ok: boolean;
  providerId: ManagedAiProviderId;
  name: string;
  model: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface ProviderExecutionResult {
  providerId: ExternalAiProviderId;
  label: string;
  model: string;
  configured: boolean;
  status: 'completed' | 'not_configured' | 'failed';
  text?: string;
  error?: string;
  durationMs: number;
}

export interface MultiProviderResponse {
  mode: ProviderExecutionMode;
  consolidatedText: string;
  providers: ProviderExecutionResult[];
  durationMs: number;
  requestId: string;
}

export interface CodeReviewHistoryEntry {
  scanId: string;
  sourceLabel: string;
  analyzedAt: string;
  durationMs: number;
  filesScanned: number;
  summaryCounts: Record<CodeFindingSeverity, number>;
  aiSummary?: string;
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

// Groq API Integration Contracts
export type GroqModelId =
  | 'openai/gpt-oss-120b'
  | 'openai/gpt-oss-20b'
  | 'qwen/qwen3.8-27b'
  | 'llama-3.3-70b-versatile'
  | 'llama-3.1-8b-instant'
  | 'mixtral-8x7b-32768'
  | 'gemma2-9b-it';

export interface GroqModelDefinition {
  id: GroqModelId;
  label: string;
  tier: 'primary' | 'fallback';
  note: string;
}

export interface GroqSettingsPublic {
  enabled: boolean;
  defaultModel: GroqModelId;
  temperature: number;
  maxTokens: number;
  hasStoredKey: boolean;
  hasEnvKey: boolean;
  configured: boolean;
  keySource: 'admin_settings' | 'env' | 'none';
  maskedKey: string | null;
  rateLimitPerMin: number;
  updatedAt: string;
  updatedBy: string | null;
  availableModels: GroqModelDefinition[];
}

export interface GroqTestResult {
  ok: boolean;
  model: GroqModelId;
  modelLabel: string;
  reply: string;
  latencyMs: number;
  tokensUsed: number;
}

// PRISM AI Team Documentation & Prompt Archive Contracts
export type TeamMemberKey = 'priyatham' | 'sujith' | 'avinash' | 'vikas';
export type TeamSubfolder =
  | 'Documentation'
  | 'Prompts'
  | 'Tasks'
  | 'Progress_Reports'
  | 'Implementation_Reports'
  | 'Submissions'
  | 'Meeting_Notes';
export type TeamMemberRole = 'super_admin' | 'member' | 'guest';
export type TeamApprovalStatus = 'draft' | 'pending_review' | 'approved' | 'changes_requested';
export type TeamDocOrigin = 'new' | 'imported';
export type TeamDocType = 'markdown' | 'txt' | 'pdf' | 'docx';
export type TeamTaskStatus = 'todo' | 'in_progress' | 'completed';
export type TeamTaskPriority = 'low' | 'medium' | 'high';
export type PromptExecutionStatus =
  | 'Submitted'
  | 'Processing'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export interface TeamMemberMeta {
  key: TeamMemberKey;
  folderName: string;
  displayName: string;
  code: 'P1' | 'P2' | 'P3' | 'P4';
  role: 'super_admin' | 'member';
  scopeSummary: string;
}

export interface TeamMemberIdentity {
  isTeamMember: boolean;
  isSuperAdmin: boolean;
  memberKey: TeamMemberKey | null;
  folderName: string | null;
  displayName: string | null;
  code: 'P1' | 'P2' | 'P3' | 'P4' | null;
  role: TeamMemberRole;
}

export interface TeamMemberBinding {
  memberKey: TeamMemberKey;
  displayName: string;
  code: 'P1' | 'P2' | 'P3' | 'P4';
  role: 'super_admin' | 'member';
  emails: string[];
  userIds: string[];
  updatedBy: string | null;
  updatedAt: string;
}

export interface TeamDocumentRecord {
  id: string;
  memberKey: TeamMemberKey;
  subfolder: TeamSubfolder;
  folderPath: string;
  title: string;
  fileName: string;
  docType: TeamDocType;
  mimeType: string;
  content: string;
  fileSize: number;
  storageKey: string | null;
  origin: TeamDocOrigin;
  sharedWithTeam: boolean;
  approvalStatus: TeamApprovalStatus;
  reviewedByName: string | null;
  reviewComment: string | null;
  reviewedAt: string | null;
  linkedProjectId: string | null;
  linkedTaskId: string | null;
  linkedPrUrl: string | null;
  aiGeneratedLabel: string | null;
  createdByUserId: string;
  createdByName: string;
  updatedByName: string;
  versionCount: number;
  createdAt: string;
  updatedAt: string;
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

// Re-anchor note: TeamDocumentRecord closes cleanly below
export interface ImportedWorkspaceDetail extends ImportedWorkspaceSummary {
  files: ImportedFileEntry[];
  rawDiff?: string;
  baselineFiles?: Record<string, string>;
}

export interface WorkspaceFileMutationOp {
  action: 'update' | 'create' | 'delete' | 'reset';
  path: string;
  content?: string;
}

export interface WorkspaceFileDiffEntry {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  additions: number;
  deletions: number;
  patch: string;
}

export interface WorkspaceDiffSummary {
  importId: string;
  label: string;
  repoFullName?: string;
  branch?: string;
  commitSha?: string;
  changedFiles: WorkspaceFileDiffEntry[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface FrameworkAnalysisResult {
  framework: 'static-web' | 'react-vite' | 'nextjs' | 'node-express' | 'python' | 'unknown';
  label: string;
  previewSupported: boolean;
  previewReason: string;
  entryHtmlPath: string | null;
  entryScriptPaths: string[];
  stylePaths: string[];
  hasPackageJson: boolean;
  externalScriptWarnings: string[];
}

export interface GitCommitResult {
  ok: true;
  repoFullName: string;
  branch: string;
  commitSha: string;
  commitUrl: string;
  filesCommitted: number;
}

export interface GitPullRequestResult {
  ok: true;
  number: number;
  title: string;
  htmlUrl: string;
  headBranch: string;
  baseBranch: string;
}

export interface MultiFilePatchItem {
  path: string;
  action: 'modify' | 'create';
  explanation: string;
  originalContent: string;
  proposedContent: string;
  unifiedDiff: string;
}

export interface MultiFilePatchPlan {
  summary: string;
  model: string;
  durationMs: number;
  patches: MultiFilePatchItem[];
}

export type AnalyzedDocKind = 'pdf' | 'word' | 'excel' | 'slides' | 'csv' | 'text';

export interface AnalyzedDocSection {
  title: string;
  content: string;
}

export interface DocumentAnalysisResult {
  ok: true;
  fileName: string;
  docKind: AnalyzedDocKind;
  mimeType: string;
  charCount: number;
  extractedText: string;
  sections: AnalyzedDocSection[];
  aiSummary: string | null;
  aiConfigured: boolean;
  aiNotice?: string;
  model?: string;
  durationMs: number;
}

export interface GeminiLiveTokenResponse {
  ok: true;
  token: string;
  model: string;
  expiresAt: string;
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

export type AgentExecutionPhaseState =
  | 'idle'
  | 'initializing'
  | 'analyzing'
  | 'investigating_context'
  | 'validating_findings'
  | 'completed'
  | 'failed'
  | 'skipped';

export type ReviewNodeId = ReviewAgentId | 'coordinator';

export interface AgentCollaborationEvent {
  id: string;
  from: ReviewNodeId;
  to: ReviewNodeId;
  reason: string;
  targetFiles: string[];
  timestamp: string;
}

export interface AgentTaskDetails {
  agent: ReviewNodeId;
  displayName: string;
  subtitle: string;
  status: AgentExecutionPhaseState;
  assignedTask: string;
  filesInspected: string[];
  analysisCategories: string[];
  findingsCount: number;
  evidenceCollected: string[];
  completionSummary: string;
  durationMs: number;
  staticFindingsCount: number;
  aiFindingsCount: number;
  collaborationNotes?: string[];
}

export interface AgentRunProgressEvent {
  id: string;
  timestamp: string;
  agent: ReviewNodeId;
  state: AgentExecutionPhaseState;
  message: string;
}

export interface AgentContextSummary {
  detectedLanguages: string[];
  totalFiles: number;
  selectedFiles: number;
  dependencyEdges: number;
  testFilesCount: number;
  modules: string[];
}

export interface AgentExecutionRunSnapshot {
  runId: string;
  importId: string;
  sourceLabel: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  startedAt: string;
  completedAt?: string;
  contextSummary: AgentContextSummary;
  agents: Record<ReviewNodeId, AgentTaskDetails>;
  events: AgentRunProgressEvent[];
  collaborationEvents: AgentCollaborationEvent[];
  reportId?: string;
  error?: string;
}

export interface ReviewAgentRunStatus {
  agent: ReviewAgentId;
  status: 'completed' | 'partial' | 'failed' | 'skipped';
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
  engineMode: 'static+ai' | 'static+gemini' | 'static-only';
  diagnosticNote?: string;
  runId?: string;
  detectedLanguages?: string[];
  overallAssessment?: string;
  contextSummary?: AgentContextSummary;
  agentDetails?: Record<ReviewNodeId, AgentTaskDetails>;
  collaborationEvents?: AgentCollaborationEvent[];
  agentStatuses: ReviewAgentRunStatus[];
  summary: ReviewReportSummary;
  findings: ReviewFinding[];
  publishedComments: PublishedPrCommentRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminProviderDiagnosticItem {
  id: ManagedAiProviderId;
  name: string;
  roleLabel: string;
  model: string;
  enabled: boolean;
  configured: boolean;
  status: 'connected' | 'ready' | 'failed' | 'not_configured' | 'disabled';
  requestCount: number;
  failureCount: number;
  rateLimitCount: number;
  tokensUsed: number;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  lastError: string | null;
  updatedAt: string | null;
}

export interface AdminFallbackEventRecord {
  id: string;
  timestamp: string;
  fromProvider: string;
  toProvider: string;
  reason: string;
  purpose: string;
}

export interface AdminAgentExecutionLogRecord {
  id: string;
  runId: string;
  timestamp: string;
  agent: ReviewNodeId;
  status: AgentExecutionPhaseState;
  durationMs: number;
  providerUsed: string;
  modelUsed: string;
  tokensUsed: number;
  findingsCount: number;
  fallbackUsed: boolean;
  note: string;
}

export interface AdminDiagnosticsSnapshot {
  generatedAt: string;
  summary: {
    totalRequests: number;
    totalFailures: number;
    totalRateLimits: number;
    totalFallbacks: number;
    totalTokens: number;
    configuredProviders: number;
    healthyProviders: number;
  };
  providers: AdminProviderDiagnosticItem[];
  fallbackHistory: AdminFallbackEventRecord[];
  agentExecutionLogs: AdminAgentExecutionLogRecord[];
}

export interface TeamDocumentVersionRecord {
  id: string;
  docId: string;
  versionNumber: number;
  title: string;
  content: string;
  changeSummary: string;
  editedByUserId: string;
  editedByName: string;
  createdAt: string;
}

export interface TeamTaskRecord {
  id: string;
  memberKey: TeamMemberKey;
  folderPath: string;
  title: string;
  description: string;
  status: TeamTaskStatus;
  priority: TeamTaskPriority;
  projectId: string | null;
  linkedDocIds: string[];
  linkedPrUrl: string | null;
  implementationReportDocId: string | null;
  createdByUserId: string;
  createdByName: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamPromptArchiveRecord {
  id: string;
  memberKey: TeamMemberKey;
  folderPath: string;
  userId: string;
  userName: string;
  promptText: string;
  secretsRedactedCount: number;
  projectId: string | null;
  taskId: string | null;
  provider: string;
  model: string;
  switchedFromModel?: string | null;
  executionStatus: PromptExecutionStatus;
  origin: TeamDocOrigin;
  conversationId: string | null;
  assistantMessageId: string | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
  durationMs: number | null;
  tokensUsed?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamAuditLogRecord {
  id: string;
  actorUserId: string;
  actorName: string;
  actorMemberKey: TeamMemberKey | null;
  action: string;
  targetType:
    | 'document'
    | 'task'
    | 'prompt'
    | 'member_binding'
    | 'folder'
    | 'groq_settings'
    | 'provider'
    | 'prompt_audit';
  targetId: string;
  targetMemberKey: TeamMemberKey | null;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface TeamFolderTreeSummary {
  rootFolder: string;
  members: Array<{
    memberKey: TeamMemberKey;
    folderName: string;
    displayName: string;
    code: 'P1' | 'P2' | 'P3' | 'P4';
    role: 'super_admin' | 'member';
    scopeSummary: string;
    subfolders: Array<{
      name: TeamSubfolder;
      path: string;
      itemCount: number;
    }>;
  }>;
}

export interface TeamAdminOverview {
  totals: {
    documents: number;
    prompts: number;
    tasks: number;
    pendingApprovals: number;
  };
  members: Array<{
    memberKey: TeamMemberKey;
    displayName: string;
    code: 'P1' | 'P2' | 'P3' | 'P4';
    role: 'super_admin' | 'member';
    scopeSummary: string;
    docsCount: number;
    promptsCount: number;
    tasksOpenCount: number;
    tasksCompletedCount: number;
    pendingApprovalsCount: number;
    lastActivityAt: string | null;
  }>;
  bindings: TeamMemberBinding[];
  pendingReviewDocs: TeamDocumentRecord[];
  auditLogs: TeamAuditLogRecord[];
}
