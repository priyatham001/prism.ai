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
export type CodeFindingSeverity = 'critical' | 'high' | 'medium' | 'low';
export type CodeFindingConfidence = 'high' | 'medium' | 'low';

export interface CodeProjectFile {
  path: string;
  name: string;
  content: string;
  language: string;
  size: number;
  sha256?: string;
  changed?: boolean;
}

export interface CodeFinding {
  id: string;
  agent: CodeFindingAgent;
  tool: string;
  ruleId: string;
  title: string;
  description: string;
  severity: CodeFindingSeverity;
  confidence: CodeFindingConfidence;
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  recommendation: string;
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
  summaryCounts: Record<CodeFindingSeverity, number>;
  byAgent: Record<CodeFindingAgent, number>;
  findings: CodeFinding[];
  dependencyAdvisories: DependencyAdvisory[];
  aiSummary?: string;
  aiPriorities?: string[];
  dependencyCheckStatus: 'checked' | 'skipped' | 'unavailable';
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
  durationMs: number;
}

export interface GitHubImportMetadata {
  owner: string;
  repo: string;
  branch: string;
  pullNumber?: number;
  sourceUrl: string;
  totalFilesFound: number;
  importedFilesCount: number;
  changedFilesCount: number;
  truncated: boolean;
}

export type ExternalAiProviderId = 'gemini' | 'groq' | 'openrouter' | 'cloudflare';
export type ProviderExecutionMode = 'all' | ExternalAiProviderId;

export interface AiProviderDescriptor {
  id: ExternalAiProviderId;
  label: string;
  model: string;
  configured: boolean;
  status: 'connected' | 'ready' | 'not_configured' | 'temporarily_unavailable' | 'configuration_error';
  message: string;
  latencyMs?: number;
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
