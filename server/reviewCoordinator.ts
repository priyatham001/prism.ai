import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  AgentCollaborationEvent,
  AgentExecutionPhaseState,
  AgentExecutionRunSnapshot,
  AgentTaskDetails,
  ImportedFileEntry,
  ImportedWorkspaceDetail,
  ReviewAgentId,
  ReviewAgentRunStatus,
  ReviewFinding,
  ReviewNodeId,
  ReviewReport,
  ReviewSeverity,
} from '../src/types/contracts.ts';
import { recordAgentExecutionDiagnosticLog } from './adminDiagnostics.ts';
import { recalculateReviewSummary } from './importStore.ts';
import { redactSecretsInText } from './teamUtils.ts';
import { runStaticAnalyzers, type StaticCandidateFinding } from './staticAnalyzers.ts';
import {
  type BoundedAgentContext,
  buildBoundedAgentContext,
  buildWorkspaceAnalysisContext,
  type WorkspaceAnalysisContext,
} from './review/contextEngine.ts';
import {
  type AgentStructuredRequestParams,
  hasAnyConfiguredAiProvider,
  requestStructuredAgentAnalysis,
} from './review/aiGateway.ts';

interface AiRawFinding {
  title: string;
  category: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  evidence: string;
  explanation: string;
  severity: string;
  confidence: number;
  suggestedFix: string;
}

interface AiAgentResponse {
  findings: AiRawFinding[];
}

export interface CoordinatorHooks {
  requestAi?: <T>(params: AgentStructuredRequestParams) => Promise<ReturnType<typeof requestStructuredAgentAnalysis<T>> extends Promise<infer R> ? R : never>;
  hasAiProvider?: () => Promise<boolean>;
}

const AGENT_LABELS: Record<ReviewNodeId, { displayName: string; subtitle: string; defaultTask: string }> = {
  security: {
    displayName: 'Security Agent',
    subtitle: 'Investigating security risks',
    defaultTask:
      'Audit authentication, authorization, input validation, injection sinks, secret exposure, and dependency security.',
  },
  performance: {
    displayName: 'Performance Agent',
    subtitle: 'Analyzing performance',
    defaultTask:
      'Analyze algorithmic complexity, expensive loops, N+1 queries, memory/resource leaks, and unnecessary network calls.',
  },
  quality: {
    displayName: 'Code Quality Agent',
    subtitle: 'Reviewing code structure',
    defaultTask:
      'Evaluate maintainability, readability, code duplication, type safety, error handling, and language best practices.',
  },
  coordinator: {
    displayName: 'Coordinator',
    subtitle: 'Coordinating intelligence',
    defaultTask:
      'Build bounded project context, assign specialist tasks, coordinate cross-agent checks, validate evidence, and consolidate findings.',
  },
};

const AGENT_PROMPTS: Record<ReviewAgentId, { roleName: string; focus: string }> = {
  security: {
    roleName: 'Security Agent',
    focus:
      'Focus strictly on real security defects: injection (SQL/command/XSS), authentication or session bypasses, missing authorization checks, exposed secrets, unsafe file operations/path traversal, SSRF, and insecure cryptography. Do not invent speculative warnings without exact code evidence.',
  },
  performance: {
    roleName: 'Performance Agent',
    focus:
      'Focus strictly on real performance bottlenecks: O(n^2) nested loops, N+1 awaited DB/API queries in loops, blocking synchronous I/O in handlers, unbounded memory growth, layout thrashing in rAF/scroll handlers, missing AbortController/pagination. Cite exact lines.',
  },
  quality: {
    roleName: 'Code Quality Agent',
    focus:
      'Focus strictly on real maintainability and reliability defects: duplicate logic, silent catch blocks, unhandled edge cases/nulls, overly complex functions, weak input validation, misleading error propagation, and race conditions. Cite exact lines.',
  },
};

const SEVERITY_RANK: Record<ReviewSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const COLLAB_TIMEOUT_MS = 8_000;

/* -------------------------------------------------------------------------- */
/* Real-time Run Store & Cancellation Registry                                */
/* -------------------------------------------------------------------------- */

interface ActiveRunEntry {
  snapshot: AgentExecutionRunSnapshot;
  emitter: EventEmitter;
  abortController: AbortController;
  report?: ReviewReport;
}

const globalRuns = globalThis as typeof globalThis & {
  __prismReviewRuns?: Map<string, ActiveRunEntry>;
};

function getRunStore(): Map<string, ActiveRunEntry> {
  if (!globalRuns.__prismReviewRuns) {
    globalRuns.__prismReviewRuns = new Map();
  }
  return globalRuns.__prismReviewRuns;
}

function pruneOldRuns(): void {
  const store = getRunStore();
  if (store.size <= 40) return;
  const oldestKeys = Array.from(store.keys()).slice(0, store.size - 40);
  for (const key of oldestKeys) {
    store.delete(key);
  }
}

export function getReviewRunSnapshot(runId: string): {
  snapshot: AgentExecutionRunSnapshot;
  report?: ReviewReport;
} | null {
  const entry = getRunStore().get(runId);
  if (!entry) return null;
  return {
    snapshot: structuredClone(entry.snapshot),
    report: entry.report,
  };
}

export function subscribeToReviewRun(
  runId: string,
  listener: (snapshot: AgentExecutionRunSnapshot, report?: ReviewReport) => void,
): (() => void) | null {
  const entry = getRunStore().get(runId);
  if (!entry) return null;
  const handler = (snap: AgentExecutionRunSnapshot, report?: ReviewReport) => {
    listener(structuredClone(snap), report);
  };
  entry.emitter.on('update', handler);
  return () => {
    entry.emitter.off('update', handler);
  };
}

export function cancelReviewRun(runId: string): boolean {
  const entry = getRunStore().get(runId);
  if (!entry || entry.snapshot.status !== 'running') return false;
  entry.abortController.abort(new Error('Analysis cancelled by user.'));
  entry.snapshot.status = 'cancelled';
  entry.snapshot.completedAt = new Date().toISOString();
  for (const node of ['security', 'performance', 'quality', 'coordinator'] as ReviewNodeId[]) {
    const ag = entry.snapshot.agents[node];
    if (ag.status === 'idle' || ag.status === 'initializing' || ag.status === 'analyzing' || ag.status === 'investigating_context' || ag.status === 'validating_findings') {
      ag.status = 'skipped';
      ag.completionSummary = 'Cancelled before completion.';
    }
  }
  entry.snapshot.events.push({
    id: `evt_${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    agent: 'coordinator',
    state: 'skipped',
    message: 'Analysis cancelled by user.',
  });
  entry.emitter.emit('update', entry.snapshot, entry.report);
  return true;
}

function createInitialAgentDetails(node: ReviewNodeId): AgentTaskDetails {
  const meta = AGENT_LABELS[node];
  return {
    agent: node,
    displayName: meta.displayName,
    subtitle: meta.subtitle,
    status: 'idle',
    assignedTask: meta.defaultTask,
    filesInspected: [],
    analysisCategories: [],
    findingsCount: 0,
    evidenceCollected: [],
    completionSummary: '',
    durationMs: 0,
    staticFindingsCount: 0,
    aiFindingsCount: 0,
    collaborationNotes: [],
  };
}

function createRunEntry(params: {
  runId: string;
  importDetail: ImportedWorkspaceDetail;
}): ActiveRunEntry {
  pruneOldRuns();
  const snapshot: AgentExecutionRunSnapshot = {
    runId: params.runId,
    importId: params.importDetail.id,
    sourceLabel: params.importDetail.label,
    status: 'running',
    startedAt: new Date().toISOString(),
    contextSummary: {
      detectedLanguages: [],
      totalFiles: params.importDetail.files.length,
      selectedFiles: 0,
      dependencyEdges: 0,
      testFilesCount: 0,
      modules: [],
    },
    agents: {
      security: createInitialAgentDetails('security'),
      performance: createInitialAgentDetails('performance'),
      quality: createInitialAgentDetails('quality'),
      coordinator: createInitialAgentDetails('coordinator'),
    },
    events: [],
    collaborationEvents: [],
  };

  const entry: ActiveRunEntry = {
    snapshot,
    emitter: new EventEmitter(),
    abortController: new AbortController(),
  };
  getRunStore().set(params.runId, entry);
  return entry;
}

function emitAgentUpdate(
  entry: ActiveRunEntry,
  agent: ReviewNodeId,
  state: AgentExecutionPhaseState,
  message: string,
  patch?: Partial<AgentTaskDetails>,
): void {
  const current = entry.snapshot.agents[agent];
  entry.snapshot.agents[agent] = {
    ...current,
    ...patch,
    status: state,
  };
  entry.snapshot.events.push({
    id: `evt_${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    agent,
    state,
    message,
  });
  if (entry.snapshot.events.length > 80) {
    entry.snapshot.events.shift();
  }
  entry.emitter.emit('update', entry.snapshot, entry.report);
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function normalizeSeverity(raw: string | undefined): ReviewSeverity {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low') return s;
  if (s === 'severe' || s === 'blocker') return 'critical';
  if (s === 'warning' || s === 'moderate') return 'medium';
  if (s === 'info' || s === 'minor' || s === 'nit') return 'low';
  return 'medium';
}

function normalizeConfidence(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0.72;
  const scaled = n > 1 && n <= 100 ? n / 100 : n;
  return Number(Math.max(0.15, Math.min(0.99, scaled)).toFixed(2));
}

function validateAiCandidates(
  rawFindings: AiRawFinding[] | undefined,
  agent: ReviewAgentId,
  fileMap: Map<string, ImportedFileEntry>,
  roleName: string,
): Array<StaticCandidateFinding & { source: 'ai' }> {
  const validated: Array<StaticCandidateFinding & { source: 'ai' }> = [];
  for (const raw of rawFindings || []) {
    const targetFile = fileMap.get(raw.file);
    if (!targetFile) continue; // Reject hallucinated file paths
    const maxLine = Math.max(1, targetFile.lines || targetFile.content.split('\n').length);
    const lineStart = Math.max(1, Math.min(maxLine, Math.floor(raw.lineStart || 1)));
    const lineEnd = Math.max(lineStart, Math.min(maxLine, Math.floor(raw.lineEnd || lineStart)));
    if (!raw.title?.trim() || !raw.explanation?.trim()) continue;

    const lineText = targetFile.content.split('\n')[lineStart - 1]?.trim() || '';
    const evidence = redactSecretsInText((raw.evidence || '').trim() || lineText || targetFile.path).text.slice(0, 260);
    if (!evidence) continue;

    validated.push({
      agent,
      ruleId: `AI-${agent.toUpperCase()}`,
      category: raw.category?.trim() || roleName,
      title: raw.title.trim().slice(0, 160),
      file: targetFile.path,
      lineStart,
      lineEnd,
      evidence,
      explanation: raw.explanation.trim().slice(0, 1200),
      severity: normalizeSeverity(raw.severity),
      confidence: normalizeConfidence(raw.confidence),
      suggestedFix: (raw.suggestedFix || 'Review and refactor this block cleanly.').trim().slice(0, 900),
      source: 'ai',
    });
  }
  return validated;
}

/* -------------------------------------------------------------------------- */
/* Specialist Agent Execution                                                 */
/* -------------------------------------------------------------------------- */

async function runSingleSpecialistAgent(params: {
  runId: string;
  entry: ActiveRunEntry;
  agent: ReviewAgentId;
  bounded: BoundedAgentContext;
  staticHits: Array<StaticCandidateFinding & { source: 'static' }>;
  fileMap: Map<string, ImportedFileEntry>;
  aiAvailable: boolean;
  signal: AbortSignal;
  hooks?: CoordinatorHooks;
}): Promise<{
  status: ReviewAgentRunStatus;
  candidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }>;
}> {
  const startedAt = Date.now();
  const { agent, bounded, staticHits, entry, runId } = params;

  if (params.signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (bounded.files.length === 0) {
    const durationMs = Math.max(1, Date.now() - startedAt);
    emitAgentUpdate(entry, agent, 'skipped', `${AGENT_LABELS[agent].displayName} skipped (no relevant files).`, {
      assignedTask: bounded.assignedTask,
      analysisCategories: bounded.analysisCategories,
      filesInspected: [],
      durationMs,
      completionSummary: 'No relevant source files matched this agent’s scope.',
    });
    recordAgentExecutionDiagnosticLog({
      runId,
      agent,
      status: 'skipped',
      durationMs,
      providerUsed: 'none',
      modelUsed: 'none',
      tokensUsed: 0,
      findingsCount: 0,
      fallbackUsed: false,
      note: 'No relevant files in bounded context.',
    });
    return {
      candidates: [],
      status: {
        agent,
        status: 'skipped',
        staticFindingsCount: 0,
        aiFindingsCount: 0,
        durationMs,
        message: 'No relevant source files matched this agent’s scope.',
      },
    };
  }

  emitAgentUpdate(entry, agent, 'initializing', `${AGENT_LABELS[agent].displayName} initializing context...`, {
    assignedTask: bounded.assignedTask,
    analysisCategories: bounded.analysisCategories,
    filesInspected: bounded.files.map((f) => f.path),
  });

  emitAgentUpdate(entry, agent, 'analyzing', `${AGENT_LABELS[agent].displayName} working on ${bounded.files.length} files...`);

  if (!params.aiAvailable) {
    const durationMs = Math.max(1, Date.now() - startedAt);
    const evidenceSample = staticHits.slice(0, 6).map((h) => `${h.file}:${h.lineStart} — ${h.evidence.slice(0, 90)}`);
    const msg = `Completed deterministic static analysis across ${bounded.files.length} files (${staticHits.length} findings). Deep AI-assisted reasoning unavailable.`;
    emitAgentUpdate(entry, agent, 'completed', `${AGENT_LABELS[agent].displayName} completed static analysis.`, {
      findingsCount: staticHits.length,
      staticFindingsCount: staticHits.length,
      aiFindingsCount: 0,
      evidenceCollected: evidenceSample,
      durationMs,
      completionSummary: msg,
    });
    recordAgentExecutionDiagnosticLog({
      runId,
      agent,
      status: 'completed',
      durationMs,
      providerUsed: 'static',
      modelUsed: 'deterministic',
      tokensUsed: 0,
      findingsCount: staticHits.length,
      fallbackUsed: false,
      note: 'Static analysis completed (no AI provider configured).',
    });
    return {
      candidates: staticHits,
      status: {
        agent,
        status: 'partial',
        staticFindingsCount: staticHits.length,
        aiFindingsCount: 0,
        durationMs,
        message: msg,
      },
    };
  }

  const promptSpec = AGENT_PROMPTS[agent];
  const existingHints = staticHits
    .slice(0, 12)
    .map((h) => `- ${h.file}:${h.lineStart} [${h.ruleId}] ${h.title}`)
    .join('\n');

  const userPrompt = [
    `Inspect the bounded repository context below as the ${promptSpec.roleName}.`,
    'Return STRICT JSON ONLY: {"findings":[{"title","category","file","lineStart","lineEnd","evidence","explanation","severity","confidence","suggestedFix"}]}.',
    'Return ONLY verified findings supported directly by the numbered lines shown below. Never fabricate file names or findings if the code looks clean (return {"findings":[]}).',
    bounded.astDigest.length ? `\nDetected symbols & languages:\n${bounded.astDigest.join('\n')}` : '',
    bounded.dependencyDigest.length ? `\nModule dependencies:\n${bounded.dependencyDigest.join('\n')}` : '',
    bounded.testFiles.length ? `\nRelated test files:\n${bounded.testFiles.join(', ')}` : '',
    existingHints ? `\nStatic analyzer pre-hits already flagged (avoid duplicates unless adding deeper insight):\n${existingHints}` : '',
    '\nBounded codebase context:\n',
    bounded.numberedCodeContext,
  ]
    .filter(Boolean)
    .join('\n');

  const callAi = params.hooks?.requestAi ?? requestStructuredAgentAnalysis;
  const aiResp = await callAi<AiAgentResponse>({
    agent,
    systemPrompt: `You are PRISM AI ${promptSpec.roleName}. ${promptSpec.focus}`,
    userPrompt,
    timeoutBudgetMs: 22_000,
    signal: params.signal,
  });

  if (aiResp.unavailableReason === 'aborted') {
    throw new DOMException('Aborted', 'AbortError');
  }

  const durationMs = Math.max(1, Date.now() - startedAt);

  if (!aiResp.ok || !aiResp.data) {
    const evidenceSample = staticHits.slice(0, 6).map((h) => `${h.file}:${h.lineStart} — ${h.evidence.slice(0, 90)}`);
    const statusLabel = staticHits.length > 0 ? 'partial' : 'completed';
    const msg = `Completed deterministic static analysis across ${bounded.files.length} files (${staticHits.length} findings). Deep AI-assisted checks were unavailable for this pass.`;
    emitAgentUpdate(entry, agent, 'completed', `${AGENT_LABELS[agent].displayName} completed with static analysis.`, {
      findingsCount: staticHits.length,
      staticFindingsCount: staticHits.length,
      aiFindingsCount: 0,
      evidenceCollected: evidenceSample,
      durationMs,
      completionSummary: msg,
    });
    recordAgentExecutionDiagnosticLog({
      runId,
      agent,
      status: 'completed',
      durationMs,
      providerUsed: aiResp.providerUsed,
      modelUsed: aiResp.modelUsed,
      tokensUsed: aiResp.tokensUsed,
      findingsCount: staticHits.length,
      fallbackUsed: aiResp.fallbackUsed,
      note: aiResp.internalNote,
    });
    return {
      candidates: staticHits,
      status: {
        agent,
        status: statusLabel,
        staticFindingsCount: staticHits.length,
        aiFindingsCount: 0,
        durationMs,
        message: msg,
      },
    };
  }

  const validatedAiHits = validateAiCandidates(
    aiResp.data.findings,
    agent,
    params.fileMap,
    promptSpec.roleName,
  );
  const combined = [...staticHits, ...validatedAiHits];
  const evidenceSample = combined
    .slice(0, 6)
    .map((h) => `${h.file}:${h.lineStart} — ${h.evidence.slice(0, 90)}`);
  const msg = `Analyzed ${bounded.files.length} files (${staticHits.length} static + ${validatedAiHits.length} deep analysis findings).`;

  emitAgentUpdate(entry, agent, 'validating_findings', `${AGENT_LABELS[agent].displayName} validating ${combined.length} findings...`);
  emitAgentUpdate(entry, agent, 'completed', `${AGENT_LABELS[agent].displayName} analysis completed.`, {
    findingsCount: combined.length,
    staticFindingsCount: staticHits.length,
    aiFindingsCount: validatedAiHits.length,
    evidenceCollected: evidenceSample,
    durationMs,
    completionSummary: msg,
  });

  recordAgentExecutionDiagnosticLog({
    runId,
    agent,
    status: 'completed',
    durationMs,
    providerUsed: aiResp.providerUsed,
    modelUsed: aiResp.modelUsed,
    tokensUsed: aiResp.tokensUsed,
    findingsCount: combined.length,
    fallbackUsed: aiResp.fallbackUsed,
    note: msg,
  });

  return {
    candidates: combined,
    status: {
      agent,
      status: 'completed',
      staticFindingsCount: staticHits.length,
      aiFindingsCount: validatedAiHits.length,
      durationMs,
      message: msg,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Bounded Agent Collaboration (Phase 4)                                      */
/* -------------------------------------------------------------------------- */

async function runBoundedCollaborationRound(params: {
  runId: string;
  entry: ActiveRunEntry;
  workspace: WorkspaceAnalysisContext;
  candidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }>;
  fileMap: Map<string, ImportedFileEntry>;
  activeAgents: ReviewAgentId[];
  aiAvailable: boolean;
  signal: AbortSignal;
  hooks?: CoordinatorHooks;
}): Promise<{
  extraCandidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }>;
  collaborationEvents: AgentCollaborationEvent[];
}> {
  const collaborationEvents: AgentCollaborationEvent[] = [];
  const extraCandidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }> = [];

  if (params.signal.aborted || params.activeAgents.length < 2) {
    return { extraCandidates, collaborationEvents };
  }

  // Trigger 1: Security Agent found an unsafe input-handling / injection / auth issue -> ask Code Quality Agent to inspect validation/error handling in the same or dependent files
  const secTrigger = params.candidates.find(
    (c) =>
      c.agent === 'security' &&
      /sql|xss|injection|input|auth|command|traversal/i.test(`${c.category} ${c.title}`),
  );
  if (secTrigger && params.activeAgents.includes('quality')) {
    const deps = params.workspace.fileMetadata.get(secTrigger.file)?.resolvedDependencies || [];
    const targetFiles = Array.from(new Set([secTrigger.file, ...deps.slice(0, 2)])).filter((p) =>
      params.fileMap.has(p),
    );
    if (targetFiles.length > 0) {
      const evt: AgentCollaborationEvent = {
        id: `collab_${crypto.randomUUID().slice(0, 8)}`,
        from: 'security',
        to: 'quality',
        reason: `Security Agent flagged "${secTrigger.title}" in ${secTrigger.file}; Coordinator asked Code Quality Agent to inspect input validation and error handling.`,
        targetFiles,
        timestamp: new Date().toISOString(),
      };
      collaborationEvents.push(evt);
      params.entry.snapshot.collaborationEvents.push(evt);
      emitAgentUpdate(
        params.entry,
        'quality',
        'investigating_context',
        `Code Quality Agent investigating validation context for ${secTrigger.file}...`,
        {
          collaborationNotes: [
            ...(params.entry.snapshot.agents.quality.collaborationNotes || []),
            evt.reason,
          ],
        },
      );

      if (params.aiAvailable) {
        const callAi = params.hooks?.requestAi ?? requestStructuredAgentAnalysis;
        const filesToCheck = targetFiles
          .map((p) => params.fileMap.get(p))
          .filter((f): f is ImportedFileEntry => Boolean(f));
        const snippetBlock = filesToCheck
          .map(
            (f) =>
              `=== FILE: ${f.path} ===\n${f.content
                .split('\n')
                .slice(0, 180)
                .map((l, i) => `${i + 1}: ${l}`)
                .join('\n')}`,
          )
          .join('\n\n');

        const followUp = await callAi<AiAgentResponse>({
          agent: 'quality',
          systemPrompt: `You are PRISM AI Code Quality Agent performing a targeted follow-up requested by the Coordinator. Inspect input validation, boundary checks, and error handling around "${secTrigger.title}". Return STRICT JSON: {"findings":[...]}. Return {"findings":[]} if validation is already sound.`,
          userPrompt: snippetBlock,
          timeoutBudgetMs: COLLAB_TIMEOUT_MS,
          signal: params.signal,
        });
        if (followUp.ok && followUp.data) {
          extraCandidates.push(
            ...validateAiCandidates(followUp.data.findings, 'quality', params.fileMap, 'Code Quality Agent'),
          );
        }
      }

      emitAgentUpdate(params.entry, 'quality', 'completed', 'Code Quality Agent completed cross-agent context check.');
    }
  }

  // Trigger 2: Performance Agent found a repeated DB/network query or loop bottleneck -> Coordinator traces dependency chain
  const perfTrigger = params.candidates.find(
    (c) =>
      c.agent === 'performance' &&
      /loop|query|n\+1|network|memory|leak|blocking/i.test(`${c.category} ${c.title}`),
  );
  if (perfTrigger) {
    const callers = params.workspace.reverseDependencyMap.get(perfTrigger.file) || [];
    const deps = params.workspace.fileMetadata.get(perfTrigger.file)?.resolvedDependencies || [];
    const chainFiles = Array.from(new Set([perfTrigger.file, ...callers.slice(0, 2), ...deps.slice(0, 2)]));
    const evt: AgentCollaborationEvent = {
      id: `collab_${crypto.randomUUID().slice(0, 8)}`,
      from: 'performance',
      to: 'coordinator',
      reason: `Performance Agent flagged "${perfTrigger.title}" in ${perfTrigger.file}; Coordinator traced dependency chain (${chainFiles.join(' -> ')}).`,
      targetFiles: chainFiles,
      timestamp: new Date().toISOString(),
    };
    collaborationEvents.push(evt);
    params.entry.snapshot.collaborationEvents.push(evt);
    emitAgentUpdate(
      params.entry,
      'coordinator',
      'investigating_context',
      `Coordinator tracing dependency chain for ${perfTrigger.file}...`,
      {
        collaborationNotes: [
          ...(params.entry.snapshot.agents.coordinator.collaborationNotes || []),
          evt.reason,
        ],
      },
    );
  }

  return { extraCandidates, collaborationEvents };
}

/* -------------------------------------------------------------------------- */
/* Central Multi-Agent Coordinator                                            */
/* -------------------------------------------------------------------------- */

export async function runMultiAgentCoordinator(params: {
  userId: string;
  importDetail: ImportedWorkspaceDetail;
  selectedPaths?: string[];
  requestedAgents?: ReviewAgentId[];
  runId?: string;
  hooks?: CoordinatorHooks;
}): Promise<ReviewReport> {
  const coordinatorStart = Date.now();
  const runId = params.runId || `run_${crypto.randomUUID().slice(0, 12)}`;
  const entry = getRunStore().get(runId) || createRunEntry({ runId, importDetail: params.importDetail });
  const signal = entry.abortController.signal;

  try {
    emitAgentUpdate(entry, 'coordinator', 'initializing', 'Coordinator analyzing repository structure and language context...');

    const workspace = buildWorkspaceAnalysisContext(params.importDetail.files, params.selectedPaths);
    entry.snapshot.contextSummary = workspace.summary;

    const fileMap = new Map<string, ImportedFileEntry>(workspace.allFiles.map((f) => [f.path, f]));
    const checkAi = params.hooks?.hasAiProvider ?? hasAnyConfiguredAiProvider;
    const aiAvailable = await checkAi();

    const activeAgents: ReviewAgentId[] =
      params.requestedAgents && params.requestedAgents.length > 0
        ? params.requestedAgents
        : ['security', 'performance', 'quality'];

    // Mark unrequested agents as skipped honestly
    for (const candidateAgent of ['security', 'performance', 'quality'] as ReviewAgentId[]) {
      if (!activeAgents.includes(candidateAgent)) {
        emitAgentUpdate(entry, candidateAgent, 'skipped', `${AGENT_LABELS[candidateAgent].displayName} skipped (not selected for this run).`, {
          completionSummary: 'Not selected for this analysis run.',
        });
      }
    }

    emitAgentUpdate(
      entry,
      'coordinator',
      'analyzing',
      `Coordinator assigned bounded context across ${workspace.summary.selectedFiles} files (${workspace.summary.detectedLanguages.join(', ') || 'source'}).`,
      {
        filesInspected: workspace.allFiles.slice(0, 24).map((f) => f.path),
        analysisCategories: ['Context Partitioning', 'Cross-Agent Coordination', 'Evidence Validation', 'Deduplication'],
      },
    );

    const settled = await Promise.all(
      activeAgents.map((agent) => {
        const staticHits = runStaticAnalyzers(workspace.allFiles, agent).map((item) => ({
          ...item,
          source: 'static' as const,
        }));
        const bounded = buildBoundedAgentContext({
          workspace,
          agent,
          staticHits,
        });
        return runSingleSpecialistAgent({
          runId,
          entry,
          agent,
          bounded,
          staticHits,
          fileMap,
          aiAvailable,
          signal,
          hooks: params.hooks,
        });
      }),
    );

    const agentStatuses: ReviewAgentRunStatus[] = [];
    const allCandidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }> = [];
    for (const outcome of settled) {
      agentStatuses.push(outcome.status);
      allCandidates.push(...outcome.candidates);
    }

    // Controlled, bounded agent collaboration round
    emitAgentUpdate(entry, 'coordinator', 'investigating_context', 'Coordinator evaluating cross-agent collaboration signals...');
    const collab = await runBoundedCollaborationRound({
      runId,
      entry,
      workspace,
      candidates: allCandidates,
      fileMap,
      activeAgents,
      aiAvailable,
      signal,
      hooks: params.hooks,
    });
    allCandidates.push(...collab.extraCandidates);

    // Coordinator Validation & Deduplication
    emitAgentUpdate(entry, 'coordinator', 'validating_findings', 'Coordinator validating evidence and deduplicating findings...');

    const deduped: ReviewFinding[] = [];
    const now = new Date().toISOString();

    for (const cand of allCandidates) {
      // Evidence guard: every finding must point to a real file and have non-empty evidence
      if (!fileMap.has(cand.file) || !cand.evidence.trim()) continue;

      const match = deduped.find((existing) => {
        if (existing.file !== cand.file) return false;
        const linesClose =
          Math.abs(existing.lineStart - cand.lineStart) <= 3 ||
          (cand.lineStart >= existing.lineStart && cand.lineStart <= existing.lineEnd);
        if (!linesClose) return false;
        const sameRuleOrCat =
          (existing.ruleId && cand.ruleId && existing.ruleId === cand.ruleId) ||
          existing.category.toLowerCase() === cand.category.toLowerCase() ||
          existing.title.toLowerCase() === cand.title.toLowerCase();
        return sameRuleOrCat;
      });

      if (match) {
        if (!match.contributingAgents.includes(cand.agent)) {
          match.contributingAgents.push(cand.agent);
        }
        if (match.source !== cand.source) {
          match.source = 'hybrid';
        }
        if (SEVERITY_RANK[cand.severity] > SEVERITY_RANK[match.severity]) {
          match.severity = cand.severity;
          match.agent = cand.agent;
        }
        match.confidence = Number(Math.min(0.99, Math.max(match.confidence, cand.confidence) + 0.04).toFixed(2));
        if (cand.explanation.length > match.explanation.length) {
          match.explanation = cand.explanation;
        }
        if (cand.suggestedFix.length > match.suggestedFix.length) {
          match.suggestedFix = cand.suggestedFix;
        }
        continue;
      }

      deduped.push({
        id: `fnd_${crypto.randomUUID().slice(0, 12)}`,
        agent: cand.agent,
        contributingAgents: [cand.agent],
        title: cand.title,
        category: cand.category,
        file: cand.file,
        lineStart: cand.lineStart,
        lineEnd: cand.lineEnd,
        evidence: redactSecretsInText(cand.evidence).text,
        explanation: cand.explanation,
        severity: cand.severity,
        confidence: normalizeConfidence(cand.confidence),
        suggestedFix: cand.suggestedFix,
        ruleId: cand.ruleId,
        source: cand.source,
        humanDecision: 'pending',
        reviewerNotes: '',
        updatedAt: now,
      });
    }

    deduped.sort((a, b) => {
      const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sevDiff !== 0) return sevDiff;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return a.file.localeCompare(b.file) || a.lineStart - b.lineStart;
    });

    const summary = recalculateReviewSummary(deduped);
    const langsLabel =
      workspace.summary.detectedLanguages.length > 0
        ? workspace.summary.detectedLanguages.join(', ')
        : 'source code';
    const overallAssessment =
      deduped.length === 0
        ? `PRISM AI inspected ${workspace.summary.selectedFiles} ${langsLabel} files across ${activeAgents.length} specialist agents and found no verified security, performance, or code quality issues.`
        : `PRISM AI inspected ${workspace.summary.selectedFiles} ${langsLabel} files and validated ${deduped.length} findings (${summary.critical} critical, ${summary.high} high, ${summary.medium} medium, ${summary.low} low) across Security, Performance, and Code Quality.`;

    const coordDuration = Math.max(1, Date.now() - coordinatorStart);
    emitAgentUpdate(entry, 'coordinator', 'completed', 'Agent validation completed.', {
      findingsCount: deduped.length,
      durationMs: coordDuration,
      evidenceCollected: deduped.slice(0, 6).map((f) => `${f.file}:${f.lineStart} [${f.severity}] ${f.title}`),
      completionSummary: overallAssessment,
    });

    recordAgentExecutionDiagnosticLog({
      runId,
      agent: 'coordinator',
      status: 'completed',
      durationMs: coordDuration,
      providerUsed: aiAvailable ? 'multi-agent' : 'static',
      modelUsed: 'coordinator-v2',
      tokensUsed: 0,
      findingsCount: deduped.length,
      fallbackUsed: false,
      note: overallAssessment,
    });

    const report: ReviewReport = {
      id: `rev_${crypto.randomUUID()}`,
      userId: params.userId,
      importId: params.importDetail.id,
      sourceLabel: params.importDetail.label,
      sourceType: params.importDetail.sourceType,
      repoFullName: params.importDetail.repoFullName,
      branch: params.importDetail.branch,
      commitSha: params.importDetail.commitSha,
      prNumber: params.importDetail.prNumber,
      analyzedFilesCount: workspace.summary.selectedFiles,
      analyzedFilePaths: workspace.allFiles.map((f) => f.path),
      engineMode: aiAvailable ? 'static+ai' : 'static-only',
      diagnosticNote: aiAvailable
        ? undefined
        : 'AI-assisted deep reasoning is currently unavailable; report contains verified deterministic static-analysis findings.',
      runId,
      detectedLanguages: workspace.summary.detectedLanguages,
      overallAssessment,
      contextSummary: workspace.summary,
      agentDetails: structuredClone(entry.snapshot.agents),
      collaborationEvents: [...collab.collaborationEvents],
      agentStatuses,
      summary,
      findings: deduped,
      publishedComments: [],
      createdAt: now,
      updatedAt: now,
    };

    entry.snapshot.status = 'completed';
    entry.snapshot.completedAt = now;
    entry.snapshot.reportId = report.id;
    entry.report = report;
    entry.emitter.emit('update', entry.snapshot, report);

    return report;
  } catch (err) {
    if (
      signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      entry.snapshot.status = 'cancelled';
      entry.snapshot.completedAt = new Date().toISOString();
      entry.emitter.emit('update', entry.snapshot, undefined);
      throw err;
    }

    const msg = err instanceof Error ? err.message : 'Agent orchestration failed.';
    entry.snapshot.status = 'failed';
    entry.snapshot.completedAt = new Date().toISOString();
    entry.snapshot.error = 'Analysis could not be completed.';
    emitAgentUpdate(entry, 'coordinator', 'failed', 'Coordinator encountered an execution error.', {
      completionSummary: msg,
    });
    throw err;
  }
}

export function startAsyncMultiAgentReview(params: {
  userId: string;
  importDetail: ImportedWorkspaceDetail;
  selectedPaths?: string[];
  requestedAgents?: ReviewAgentId[];
  onCompleted?: (report: ReviewReport) => Promise<void>;
}): { runId: string; snapshot: AgentExecutionRunSnapshot } {
  const runId = `run_${crypto.randomUUID().slice(0, 12)}`;
  const entry = createRunEntry({ runId, importDetail: params.importDetail });

  void (async () => {
    try {
      const report = await runMultiAgentCoordinator({
        ...params,
        runId,
      });
      if (params.onCompleted) {
        await params.onCompleted(report);
      }
    } catch {
      // Snapshot already updated in runMultiAgentCoordinator
    }
  })();

  return {
    runId,
    snapshot: structuredClone(entry.snapshot),
  };
}
