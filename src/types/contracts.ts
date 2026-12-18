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
  provider: ExternalAiProviderId | 'prism-deterministic' | 'osv' | 'static' | 'none';
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentExecutionSummary {
  agent: ReviewAgentRole | 'dependencies' | 'coordinator';
  status: AgentExecutionStatus;
  provider: ExternalAiProviderId | 'prism-deterministic' | 'osv' | 'static' | 'none';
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
  startColumn?: number;
  endColumn?: number;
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
  repairStatus?: RepairVerificationOutcome;
  repairEligibility?: RepairEligibility;
  repairEligibilityReason?: string;
  packageName?: string;
  installedVersion?: string;
  declaredConstraint?: string;
  affectedRange?: string;
  fixedVersion?: string;
  advisoryId?: string;
  advisorySource?: string;
  advisoryUrl?: string;
  cveIds?: string[];
  cweIds?: string[];
  cvssScore?: number;
  cvssVersion?: string;
  cvssVector?: string;
  dependencyPath?: string[];
  lockfilePath?: string;
}

export interface DependencyAdvisory {
  packageName: string;
  version: string;
  ecosystem: string;
  severity: CodeFindingSeverity;
  advisoryId: string;
  summary: string;
  fixedVersion?: string;
  advisoryUrl?: string;
  cveIds?: string[];
  cweIds?: string[];
  cvssScore?: number;
  cvssVersion?: string;
  cvssVector?: string;
  affectedRange?: string;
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
  externalLlmUsed?: boolean;
  qualityDiagnostics?: {
    importSource?: 'github' | 'local' | 'workspace';
    discoveredFiles: number;
    eligibleSourceFiles: number;
    supportedLanguageCounts: Record<string, number>;
    filesParsedAst: number;
    filesFallbackAnalyzed: number;
    filesSkipped: number;
    skippedReasons: Array<{ filePath: string; reason: string }>;
    syntaxErrorsCount: number;
    executionStatus: 'completed' | 'partial' | 'cancelled' | 'failed';
    findingsGenerated: number;
    failureReason?: string;
  };
  deterministicSummary?: DeterministicReviewSummary;
}

export interface DeterministicReviewSummary {
  engineVersion: string;
  externalLlmUsed: false;
  overallHealthScore: number;
  securityScore: number;
  performanceScore: number;
  qualityScore: number;
  dependencyScore: number;
  deduplicatedCount: number;
  rejectedCount: number;
  hotspots: Array<{
    filePath: string;
    totalFindings: number;
    highestSeverity: string;
    contributingAgents: string[];
  }>;
}

export interface IndependentVerificationReportUi {
  verificationId: string;
  engineVersion: string;
  verdictRuleVersion: string;
  externalLlmUsed: false;
  readOnlyVerified: boolean;
  status: string;
  overallVerdict: 'verified' | 'partially_verified' | 'failed' | 'inconclusive' | 'blocked';
  totalRepairsExamined: number;
  verifiedRepairs: number;
  partiallyVerifiedRepairs: number;
  failedRepairs: number;
  inconclusiveRepairs: number;
  blockedRepairs: number;
  regressionsDetected: number;
  findingsResolved: number;
  findingsRemaining: number;
  newFindingsIntroduced: number;
  snapshotComparison: {
    originalFileCount: number;
    repairedFileCount: number;
    modifiedFiles: string[];
    addedFiles: string[];
    deletedFiles: string[];
    unexpectedModifiedFiles: string[];
    unexpectedAddedFiles: string[];
    unexpectedDeletedFiles: string[];
    boundaryErrors: string[];
  };
  patchIntegrity: {
    passed: boolean;
    ownershipValid: boolean;
    trustedPhase7Metadata: false;
    issues: Array<{ repairId: string; filePath: string; code: string; message: string }>;
    verifiedRepairCount: number;
  };
  repairVerifications: Array<{
    repairId: string;
    originalFindingIds: string[];
    repairStrategyId: string;
    filePath: string;
    verdict: 'verified' | 'partially_verified' | 'failed' | 'inconclusive' | 'blocked';
    explanation: string;
    findingComparisons: Array<{
      originalFindingId: string;
      ruleId: string;
      agent: string;
      resolution: 'resolved' | 'still_present' | 'partially_resolved' | 'inconclusive' | 'not_reproducible';
      reason: string;
    }>;
    regressions: Array<{ ruleId: string; agentName: string; filePath: string | null; severity: string }>;
    limitations: string[];
  }>;
  repairedFindingsClassified: Array<{
    findingId: string;
    agentName: string;
    ruleId: string;
    filePath: string | null;
    severity: string;
    classification: 'pre_existing' | 'remaining_original' | 'new_regression' | 'related_to_repair' | 'unrelated_new_finding';
  }>;
  syntaxResults: Array<{
    filePath: string;
    language: string;
    supported: boolean;
    valid: boolean;
    errors: Array<{ line: number | null; message: string }>;
  }>;
  testResults: {
    requested: boolean;
    newlyPassing: boolean;
    stillFailing: boolean;
    newlyFailing: boolean;
    summary: string;
  };
  limitations: string[];
  warnings: string[];
  durationMs: number;
}

export type CodeAnalyzeStreamAgent =
  | 'static'
  | 'dependencies'
  | 'security'
  | 'performance'
  | 'quality'
  | 'coordinator';

export type CodeAnalyzeStreamEvent =
  | {
      type: 'started';
      scanId: string;
      filesCount: number;
      sourceLabel: string;
    }
  | {
      type: 'agent_stage';
      agent: CodeAnalyzeStreamAgent;
      phase: 'started' | 'completed';
      status?: AgentExecutionStatus;
      durationMs?: number;
      findingsCount?: number;
      provider?: string;
      model?: string;
      error?: string;
    }
  | {
      type: 'findings_batch';
      agent: CodeAnalyzeStreamAgent;
      findings: CodeFinding[];
    }
  | {
      type: 'complete';
      report: CodeReviewReport;
    }
  | {
      type: 'error';
      error: string;
    };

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

export type RepairEligibility = 'auto_fixable' | 'manual_review';

export type RepairVerificationOutcome =
  | 'unverified'
  | 'verified_fixed'
  | 'applied_not_verified'
  | 'failed'
  | 'manual_review_required'
  | 'conflict';

export interface RepairHistoryEntry {
  id: string;
  findingId: string;
  filePath: string;
  timestamp: string;
  action:
    | 'generated'
    | 'regenerated'
    | 'applied'
    | 'verified'
    | 'rejected'
    | 'reverted'
    | 'conflict'
    | 'failed'
    | 'manual_review';
  status: RepairVerificationOutcome;
  summary: string;
  model?: string;
  provider?: string;
  startLine?: number;
  endLine?: number;
}

export interface RepairVerificationResult {
  ok: boolean;
  outcome: 'verified_fixed' | 'applied_not_verified' | 'failed';
  findingResolved: boolean;
  syntaxValid: boolean;
  remainingMatches: number;
  newlyIntroducedCount: number;
  summary: string;
  checks: string[];
  errors: string[];
  warnings: string[];
  verifiedAt: string;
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
  whyFixWorks?: string;
  whatChanged?: string[];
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
  | 'applying'
  | 'verifying'
  | 'applied'
  | 'verified_fixed'
  | 'applied_not_verified'
  | 'rejected'
  | 'error'
  | 'manual_review'
  | 'conflict';

export interface CodeFixItemState {
  findingId: string;
  filePath: string;
  status: CodeFixItemStatus;
  fix: CodeFixSuggestion | null;
  error: string | null;
  attempts: number;
  eligibility?: RepairEligibility;
  eligibilityReason?: string | null;
  verificationOutcome?: RepairVerificationOutcome;
  verification?: RepairVerificationResult | null;
  approved?: boolean;
  appliedAt?: string | null;
  baseContentSha?: string | null;
  history?: RepairHistoryEntry[];
}

export interface RepairBatchProgress {
  active: boolean;
  phase?:
    | 'collecting'
    | 'generating'
    | 'reviewing_conflicts'
    | 'applying'
    | 'verifying'
    | 'completed';
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  verifiedCount?: number;
  manualReviewCount?: number;
  conflictCount?: number;
  currentFindingTitle: string | null;
}

export interface GitHubSkippedItem {
  path: string;
  reason: string;
  category?: 'excluded_dir' | 'sensitive' | 'binary' | 'oversized' | 'limit' | 'error';
}

export interface GitHubImportMetadata {
  owner: string;
  repo: string;
  repositoryId?: number;
  branch: string;
  defaultBranch?: string;
  importedCommitSha?: string;
  lastSyncedCommitSha?: string;
  importedAt?: string;
  visibility?: 'public' | 'private' | 'internal';
  privateRepo?: boolean;
  pullNumber?: number;
  sourceUrl: string;
  totalFilesFound: number;
  importedFilesCount: number;
  changedFilesCount: number;
  foldersCreated?: number;
  truncated: boolean;
  treeTruncated?: boolean;
  skippedFiles?: GitHubSkippedItem[];
  fileErrors?: Array<{ path: string; reason: string }>;
  importWarnings?: string[];
}

export type GitHubErrorCode =
  | 'GITHUB_NOT_CONFIGURED'
  | 'GITHUB_NOT_CONNECTED'
  | 'GITHUB_TOKEN_EXPIRED'
  | 'GITHUB_RATE_LIMIT'
  | 'GITHUB_ORG_APPROVAL_REQUIRED'
  | 'GITHUB_REPO_ACCESS_REQUIRED'
  | 'GITHUB_INSTALL_SUSPENDED'
  | 'GITHUB_ACCESS_DENIED'
  | 'GITHUB_EMPTY_REPO'
  | 'GITHUB_NOT_FOUND'
  | 'GITHUB_BRANCH_NOT_FOUND'
  | 'GITHUB_NETWORK_ERROR'
  | 'GITHUB_VALIDATION_ERROR';

export interface GitHubAccountSummary {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
  htmlUrl: string;
  email: string | null;
}

export interface GitHubInstallationSummary {
  id: number;
  login: string;
  type: string;
  repositorySelection: 'all' | 'selected';
  suspended: boolean;
}

export interface GitHubConnectionStatus {
  connected: boolean;
  tokenValid: boolean;
  githubOAuthConfigured: boolean;
  githubAppConfigured: boolean;
  appId?: string | null;
  appSlug?: string | null;
  hasInstallation?: boolean | null;
  installationCount?: number;
  installationAccounts?: GitHubInstallationSummary[];
  account: GitHubAccountSummary | null;
  scopes: string[];
  connectedAt: string | null;
  lastVerifiedAt: string | null;
  callbackUrl: string;
  installUrl: string | null;
  grantAccessUrl: string | null;
  errorCode?: GitHubErrorCode;
  errorMessage?: string;
}

export interface GitHubRepoItem {
  id: number;
  name: string;
  fullName: string;
  ownerLogin: string;
  ownerAvatarUrl: string;
  ownerType: 'User' | 'Organization';
  description: string | null;
  private: boolean;
  visibility: 'public' | 'private' | 'internal';
  language: string | null;
  defaultBranch: string;
  updatedAt: string;
  pushedAt: string | null;
  stargazersCount: number;
  sizeKb: number;
  archived: boolean;
  fork: boolean;
  htmlUrl: string;
  permissions: {
    admin: boolean;
    maintain?: boolean;
    push: boolean;
    triage?: boolean;
    pull: boolean;
  };
  accessStatus?: 'authorized' | 'approval_pending' | 'access_required';
}

export interface GitHubRepoListResponse {
  repos: GitHubRepoItem[];
  page: number;
  perPage: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  totalReturned: number;
  rateLimitRemaining: number | null;
  rateLimitResetAt: string | null;
  accessWarning?: {
    code: GitHubErrorCode;
    message: string;
    actionUrl?: string | null;
  } | null;
}

export interface GitHubBranchItem {
  name: string;
  protected: boolean;
  commitSha: string;
}

export interface GitHubCommitItem {
  sha: string;
  shortSha: string;
  message: string;
  authorName: string;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  date: string;
  htmlUrl: string;
}

export interface GitHubRepoDetails {
  repo: GitHubRepoItem;
  branches: GitHubBranchItem[];
  commits: GitHubCommitItem[];
  latestCommit: GitHubCommitItem | null;
  privateAccessVerified: boolean;
  accessIssue?: {
    code: GitHubErrorCode;
    message: string;
    actionUrl?: string | null;
  } | null;
}

export type GitHubImportStageId =
  | 'connecting'
  | 'fetching_repo'
  | 'loading_branches'
  | 'reading_tree'
  | 'downloading_files'
  | 'building_workspace'
  | 'preparing_studio';

export interface GitHubImportProgressEvent {
  type: 'progress' | 'done' | 'error';
  stage: GitHubImportStageId;
  stageIndex: number;
  totalStages: 7;
  label: string;
  detail?: string;
  filesDiscovered: number;
  filesDownloaded: number;
  foldersCreated: number;
  skippedCount: number;
  fileErrors: Array<{ path: string; reason: string }>;
  errorCode?: GitHubErrorCode;
  actionUrl?: string | null;
  result?: {
    files: CodeProjectFile[];
    metadata: GitHubImportMetadata;
  };
}

export interface GitHubChangedFileDiff {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  previousPath?: string;
  additions: number;
  deletions: number;
  patch?: string;
  remoteContent?: string | null;
  binaryOrTooLarge?: boolean;
}

export interface GitHubSyncStatusResponse {
  owner: string;
  repo: string;
  branch: string;
  availableBranches: GitHubBranchItem[];
  importedCommitSha: string | null;
  latestCommitSha: string;
  latestCommit: GitHubCommitItem | null;
  recentCommits: GitHubCommitItem[];
  aheadByRemote: number;
  upToDate: boolean;
  compareUrl: string | null;
  changedFiles: GitHubChangedFileDiff[];
  truncatedCompare: boolean;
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
