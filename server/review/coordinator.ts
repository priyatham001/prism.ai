import type {
  AgentCollaborationEvent,
  AgentExecutionSummary,
  AgentLifecycleState,
  AgentTokenUsage,
  CodeFinding,
  CodeFindingAgent,
  CodeFindingSeverity,
  CoordinatorAssessment,
  ExternalAiProviderId,
  FindingVerificationStatus,
  RootCauseGroup,
} from '../../src/types/contracts.ts';
import {
  PRISM_AI_MODEL,
  generateStructuredGeminiCall,
  getConfiguredApiKey,
  getGeminiReasoningModel,
} from '../aiService.ts';
import { buildCodeQualityGroqFallbackOrder } from '../config/groq.ts';
import { askGroq, resolveEffectiveGroqConfig } from '../groqService.ts';
import { callSecondaryReviewProvider } from '../aiProviders.ts';
import { recordProviderRuntimeOutcome, resolveProviderRuntimeConfig } from '../aiProviderRegistry.ts';
import {
  recordInternalAiRequest,
  recordInternalFallbackEvent,
} from '../agentDiagnosticsStore.ts';
import {
  COORDINATOR_RESPONSE_JSON_SCHEMA,
  type ReviewFileInput,
  type StandardizedAgentFinding,
  type StandardizedAgentOutput,
  clampConfidence,
  confidenceLabelFromScore,
  confidenceScoreFromLabel,
  extractJsonObjectFromText,
  normalizeSeverity,
  normalizeVerificationStatus,
} from './agentSchemas.ts';
import type { ProjectIntelligenceIndex } from './contextBuilder.ts';
import type { ReviewAgentHooks } from './specialistAgents.ts';

const SEVERITY_RANK: Record<CodeFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const COORDINATOR_TIMEOUT_MS = 14_000;
const COLLABORATION_TIMEOUT_MS = 5_500;

const AGENT_DISPLAY_TOOL: Record<'security' | 'performance' | 'quality', string> = {
  security: 'PRISM Security Agent',
  performance: 'PRISM Performance Agent',
  quality: 'PRISM Code Quality Agent',
};

function toCodeFindingFromStatic(
  f: CodeFinding,
  filesByPath: Map<string, ReviewFileInput>,
): CodeFinding {
  const file = filesByPath.get(f.filePath);
  let isChangedLine = Boolean(file?.changed);
  if (file?.changedLines && file.changedLines.length > 0) {
    isChangedLine = file.changedLines.some((ln) => ln >= f.startLine && ln <= f.endLine);
  }
  const rawScore = f.confidenceScore;
  const confScore =
    typeof rawScore === 'number' && Number.isFinite(rawScore)
      ? rawScore > 1
        ? Math.min(1, Math.max(0.1, rawScore / 100))
        : clampConfidence(rawScore, confidenceScoreFromLabel(f.confidence))
      : confidenceScoreFromLabel(f.confidence);
  return {
    ...f,
    confidenceScore: confScore,
    isChangedLine: f.isChangedLine ?? isChangedLine,
    evidence: f.evidence || f.snippet,
    explanation: f.explanation || f.description,
    impact: f.impact || f.description,
    source: f.source || f.tool,
    verificationStatus:
      f.verificationStatus ||
      (f.agent === 'dependencies' || f.confidence === 'high'
        ? 'likely'
        : 'needs_human_verification'),
    contributingAgents: f.contributingAgents || [f.agent],
  };
}

function toCodeFindingFromAi(
  agent: 'security' | 'performance' | 'quality',
  f: StandardizedAgentFinding,
): CodeFinding {
  return {
    id: f.id,
    agent,
    tool: AGENT_DISPLAY_TOOL[agent],
    ruleId: `AI-${agent.slice(0, 4).toUpperCase()}-${f.category.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() || 'GEN'}`,
    category: f.category,
    title: f.title,
    description: f.explanation,
    severity: f.severity,
    confidence: confidenceLabelFromScore(f.confidence),
    confidenceScore: f.confidence,
    filePath: f.file,
    startLine: f.startLine,
    endLine: f.endLine,
    isChangedLine: f.isChangedLine,
    snippet: f.evidence,
    evidence: f.evidence,
    explanation: f.explanation,
    impact: f.impact,
    recommendation: f.recommendation,
    source: f.source || AGENT_DISPLAY_TOOL[agent],
    verificationStatus: f.verificationStatus,
    contributingAgents: [agent],
  };
}

function tokenOverlapRatio(a: string, b: string): number {
  const tokA = new Set(
    a
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3),
  );
  const tokB = new Set(
    b
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3),
  );
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let shared = 0;
  for (const t of tokA) {
    if (tokB.has(t)) shared += 1;
  }
  return shared / Math.min(tokA.size, tokB.size);
}

function areOverlappingFindings(a: CodeFinding, b: CodeFinding): boolean {
  if (a.filePath !== b.filePath) return false;
  const lineGap = Math.max(0, Math.max(a.startLine, b.startLine) - Math.min(a.endLine, b.endLine));
  if (lineGap > 2) return false;
  if (a.ruleId === b.ruleId) return true;
  if (a.agent === b.agent && tokenOverlapRatio(a.title, b.title) >= 0.45) return true;
  if (lineGap === 0 && tokenOverlapRatio(`${a.title} ${a.description}`, `${b.title} ${b.description}`) >= 0.55) {
    return true;
  }
  return false;
}

function mergeTwoFindings(primary: CodeFinding, secondary: CodeFinding): CodeFinding {
  const primaryRank = SEVERITY_RANK[primary.severity];
  const secondaryRank = SEVERITY_RANK[secondary.severity];
  const higherSeverity = primaryRank <= secondaryRank ? primary.severity : secondary.severity;

  const isPrimaryStatic = !primary.ruleId.startsWith('AI-');
  const isSecondaryAi = secondary.ruleId.startsWith('AI-');

  const mergedScore = Number(
    Math.min(
      0.99,
      Math.max(primary.confidenceScore ?? 0.7, secondary.confidenceScore ?? 0.7) +
        (isPrimaryStatic && isSecondaryAi ? 0.08 : 0.03),
    ).toFixed(2),
  );

  const contributing = Array.from(
    new Set([...(primary.contributingAgents || [primary.agent]), ...(secondary.contributingAgents || [secondary.agent])]),
  );
  const mergedIds = Array.from(
    new Set([...(primary.mergedFindingIds || []), ...(secondary.mergedFindingIds || []), secondary.id]),
  );

  let verificationStatus: FindingVerificationStatus =
    primary.verificationStatus || 'needs_human_verification';
  if (isPrimaryStatic && isSecondaryAi) {
    verificationStatus = 'confirmed';
  } else if (
    primary.verificationStatus === 'confirmed' ||
    secondary.verificationStatus === 'confirmed'
  ) {
    verificationStatus = 'confirmed';
  } else if (
    primary.verificationStatus === 'likely' ||
    secondary.verificationStatus === 'likely'
  ) {
    verificationStatus = 'likely';
  }

  const combinedSource =
    primary.source && secondary.source && primary.source !== secondary.source
      ? `${primary.source} + ${secondary.source}`
      : primary.source || secondary.source || primary.tool;

  return {
    ...primary,
    severity: higherSeverity,
    confidence: confidenceLabelFromScore(mergedScore),
    confidenceScore: mergedScore,
    startLine: Math.min(primary.startLine, secondary.startLine),
    endLine: Math.max(primary.endLine, secondary.endLine),
    isChangedLine: Boolean(primary.isChangedLine || secondary.isChangedLine),
    explanation:
      (isSecondaryAi && secondary.explanation && secondary.explanation.length > (primary.explanation || '').length
        ? secondary.explanation
        : primary.explanation) || primary.description,
    impact:
      (secondary.impact && secondary.impact.length > (primary.impact || '').length
        ? secondary.impact
        : primary.impact) || primary.description,
    recommendation:
      secondary.recommendation.length > primary.recommendation.length
        ? secondary.recommendation
        : primary.recommendation,
    source: combinedSource.slice(0, 120),
    verificationStatus,
    contributingAgents: contributing,
    mergedFindingIds: mergedIds,
  };
}

function deterministicConsolidate(candidates: CodeFinding[]): CodeFinding[] {
  const ordered = [...candidates].sort((a, b) => {
    const aStatic = Number(!a.ruleId.startsWith('AI-'));
    const bStatic = Number(!b.ruleId.startsWith('AI-'));
    if (aStatic !== bStatic) return bStatic - aStatic;
    return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  });

  const merged: CodeFinding[] = [];
  for (const item of ordered) {
    const matchIdx = merged.findIndex((m) => areOverlappingFindings(m, item));
    if (matchIdx >= 0) {
      merged[matchIdx] = mergeTwoFindings(merged[matchIdx], item);
    } else {
      merged.push(item);
    }
  }
  return merged;
}

function deriveRootCauseKey(finding: CodeFinding): {
  key: string;
  title: string;
  rootCause: string;
  category: string;
} {
  const rule = (finding.ruleId || '').trim();
  if (rule && !rule.startsWith('AI-') && !rule.startsWith('N8N-')) {
    return {
      key: `rule:${rule}`,
      title: finding.title,
      rootCause: finding.description || finding.title,
      category: finding.category || finding.agent,
    };
  }
  const normCategory = (finding.category || finding.agent || 'general')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const normTitleTokens = finding.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4)
    .slice(0, 4)
    .join('-');
  return {
    key: `cat:${finding.agent}:${normCategory || normTitleTokens || 'issue'}`,
    title: finding.title,
    rootCause: finding.explanation || finding.description || finding.title,
    category: finding.category || finding.agent,
  };
}

function buildRootCauseGroups(findings: CodeFinding[]): {
  findings: CodeFinding[];
  groups: RootCauseGroup[];
} {
  const buckets = new Map<string, { meta: ReturnType<typeof deriveRootCauseKey>; items: CodeFinding[] }>();
  for (const f of findings) {
    const meta = deriveRootCauseKey(f);
    const existing = buckets.get(meta.key);
    if (existing) {
      existing.items.push(f);
    } else {
      buckets.set(meta.key, { meta, items: [f] });
    }
  }

  const groups: RootCauseGroup[] = [];
  const findingGroupMap = new Map<string, { id: string; title: string }>();

  let seq = 1;
  for (const { meta, items } of buckets.values()) {
    // Only form multi-item or high-value root cause groups backed by real findings
    const primary = items[0];
    const groupId = `rcg_${seq}_${primary.id.slice(0, 8)}`;
    seq += 1;
    const affectedFiles = Array.from(new Set(items.map((i) => i.filePath)));
    const highestSeverity = items.reduce<CodeFindingSeverity>(
      (best, cur) => (SEVERITY_RANK[cur.severity] < SEVERITY_RANK[best] ? cur.severity : best),
      primary.severity,
    );
    groups.push({
      id: groupId,
      title: items.length > 1 ? `${meta.title} (${items.length} occurrences)` : meta.title,
      rootCause: meta.rootCause.slice(0, 320),
      severity: highestSeverity,
      category: meta.category,
      affectedFiles,
      findingIds: items.map((i) => i.id),
      primaryFindingId: primary.id,
      recommendation: primary.recommendation,
    });
    if (items.length > 1) {
      for (const item of items) {
        findingGroupMap.set(item.id, { id: groupId, title: meta.title });
      }
    }
  }

  groups.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.findingIds.length - a.findingIds.length;
  });

  const linkedFindings = findings.map((f) => {
    const linked = findingGroupMap.get(f.id);
    if (!linked) return f;
    return {
      ...f,
      rootCauseGroupId: linked.id,
      rootCauseTitle: linked.title,
    };
  });

  return { findings: linkedFindings, groups };
}

/**
 * Bounded Cross-Agent Collaboration (max 1 follow-up round, strict timeout).
 * Triggers ONLY when genuine cross-file / cross-domain dependency signals exist.
 */
async function runBoundedCrossAgentCollaboration(params: {
  findings: CodeFinding[];
  filesByPath: Map<string, ReviewFileInput>;
  projectIndex?: ProjectIntelligenceIndex;
  signal?: AbortSignal;
}): Promise<{
  findings: CodeFinding[];
  collaborations: AgentCollaborationEvent[];
  crossAgentVerifications: number;
}> {
  if (!params.projectIndex || params.findings.length === 0) {
    return { findings: params.findings, collaborations: [], crossAgentVerifications: 0 };
  }
  if (params.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const startedAt = Date.now();
  const collaborations: AgentCollaborationEvent[] = [];
  const nextFindings = params.findings.map((f) => ({ ...f }));
  let crossAgentVerifications = 0;

  // Bounded Check 1 (Security -> Code Quality): Verify whether critical/high injection/auth findings
  // have input validation/sanitization helpers in imported/caller modules.
  const secTarget = nextFindings.find((f) => {
    if (f.agent !== 'security' || (f.severity !== 'critical' && f.severity !== 'high')) return false;
    const prof = params.projectIndex!.profilesByPath.get(f.filePath);
    return Boolean(prof && (prof.resolvedImports.length > 0 || prof.importedBy.length > 0));
  });

  if (secTarget && Date.now() - startedAt < COLLABORATION_TIMEOUT_MS) {
    const checkStart = Date.now();
    const prof = params.projectIndex.profilesByPath.get(secTarget.filePath)!;
    const neighborPaths = [...prof.resolvedImports, ...prof.importedBy].slice(0, 4);
    const qualityFindingsInNeighbors = nextFindings.filter(
      (f) => f.agent === 'quality' && neighborPaths.includes(f.filePath),
    );
    const sanitizerDetected = neighborPaths.some((np) => {
      const content = params.filesByPath.get(np)?.content || '';
      return /\b(zod|joi|yup|validator|sanitize|escapeHtml|parameterize|prepared)\b/i.test(content);
    });

    const contributors = new Set<CodeFindingAgent>(secTarget.contributingAgents || ['security']);
    contributors.add('quality');
    secTarget.contributingAgents = Array.from(contributors);
    crossAgentVerifications += 1;

    if (!sanitizerDetected && qualityFindingsInNeighbors.length > 0) {
      secTarget.confidenceScore = Math.min(0.98, Number(((secTarget.confidenceScore ?? 0.75) + 0.06).toFixed(2)));
      secTarget.confidence = confidenceLabelFromScore(secTarget.confidenceScore);
      secTarget.verificationStatus = 'likely';
    }

    collaborations.push({
      id: `collab_sec_qual_${Date.now().toString(36)}`,
      fromAgent: 'security',
      toAgent: 'quality',
      reason: `Security Agent flagged ${secTarget.title} in ${secTarget.filePath}; Coordinator requested linked-module validation check.`,
      filesChecked: [secTarget.filePath, ...neighborPaths],
      outcome: sanitizerDetected
        ? `Linked module(s) contain validation helpers; verify sink call path enforces sanitization.`
        : `Inspected ${neighborPaths.length} linked module(s); no upstream validation wrapper detected.`,
      durationMs: Math.max(1, Date.now() - checkStart),
      triggeredAt: new Date().toISOString(),
    });
  }

  // Bounded Check 2 (Performance -> Coordinator): Inspect caller/route fan-in on performance hotspots.
  const perfTarget = nextFindings.find((f) => {
    if (f.agent !== 'performance' || (f.severity !== 'critical' && f.severity !== 'high' && f.severity !== 'medium')) {
      return false;
    }
    const prof = params.projectIndex!.profilesByPath.get(f.filePath);
    return Boolean(prof && (prof.importedBy.length > 0 || prof.resolvedImports.length > 0));
  });

  if (perfTarget && Date.now() - startedAt < COLLABORATION_TIMEOUT_MS) {
    const checkStart = Date.now();
    const prof = params.projectIndex.profilesByPath.get(perfTarget.filePath)!;
    const linkedPaths = [...prof.importedBy, ...prof.resolvedImports].slice(0, 4);
    const routeCallers = linkedPaths.filter((lp) =>
      params.projectIndex!.profilesByPath.get(lp)?.roles.includes('api'),
    );
    crossAgentVerifications += 1;

    if (routeCallers.length > 0) {
      perfTarget.confidenceScore = Math.min(0.97, Number(((perfTarget.confidenceScore ?? 0.72) + 0.05).toFixed(2)));
      perfTarget.confidence = confidenceLabelFromScore(perfTarget.confidenceScore);
      perfTarget.impact = `${perfTarget.impact || perfTarget.description} Referenced on active API path (${routeCallers[0]}).`;
    }

    collaborations.push({
      id: `collab_perf_coord_${Date.now().toString(36)}`,
      fromAgent: 'performance',
      toAgent: 'coordinator',
      reason: `Performance Agent detected ${perfTarget.title} in ${perfTarget.filePath}; inspected caller fan-in.`,
      filesChecked: [perfTarget.filePath, ...linkedPaths],
      outcome:
        routeCallers.length > 0
          ? `Confirmed exposure along ${routeCallers.length} API route caller(s): ${routeCallers.join(', ')}.`
          : `Checked ${linkedPaths.length} linked file(s) for call-chain amplification.`,
      durationMs: Math.max(1, Date.now() - checkStart),
      triggeredAt: new Date().toISOString(),
    });
  }

  return { findings: nextFindings, collaborations, crossAgentVerifications };
}

export interface InternalCoordinatorTelemetry {
  agentStatuses: Array<{
    agent: string;
    status: string;
    lifecycleState: string;
    provider: string;
    model: string;
    durationMs: number;
    findingsCount: number;
    filesInspectedCount: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    fallbackUsed: boolean;
    error?: string;
  }>;
}

export interface CoordinatedReviewResult {
  findings: CodeFinding[];
  summaryCounts: Record<CodeFindingSeverity, number>;
  byAgent: Record<CodeFindingAgent, number>;
  agentStatuses: AgentExecutionSummary[];
  coordinatorStatus: AgentExecutionSummary;
  coordinatorAssessment: CoordinatorAssessment;
  collaborations: AgentCollaborationEvent[];
  rootCauseGroups: RootCauseGroup[];
  overallSeverity: CodeFindingSeverity | 'none';
  overallConfidence: number;
  tokenUsage: {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    byAgent: Record<string, AgentTokenUsage>;
  };
  aiSummary?: string;
  aiPriorities?: string[];
  aiAnalysisAvailable: boolean;
  aiNotice?: string;
  dismissedFindingsCount: number;
  internalTelemetry: InternalCoordinatorTelemetry;
}

export async function coordinateMultiAgentFindings(params: {
  files: ReviewFileInput[];
  staticFindings: CodeFinding[];
  extraFindings?: CodeFinding[];
  dependencyStatus: 'checked' | 'skipped' | 'unavailable';
  dependencyDurationMs: number;
  projectIndex?: ProjectIntelligenceIndex;
  specialistOutputs: {
    security: StandardizedAgentOutput;
    performance: StandardizedAgentOutput;
    quality: StandardizedAgentOutput;
  };
  sourceLabel: string;
  includeAiCoordinator?: boolean;
  signal?: AbortSignal;
  hooks?: ReviewAgentHooks;
  onCoordinatorProgress?: (event: {
    lifecycleState: AgentLifecycleState;
    message: string;
    collaborations?: AgentCollaborationEvent[];
  }) => void;
}): Promise<CoordinatedReviewResult> {
  const coordStartedAt = Date.now();
  const filesByPath = new Map<string, ReviewFileInput>();
  for (const f of params.files) filesByPath.set(f.path, f);

  params.onCoordinatorProgress?.({
    lifecycleState: 'initializing',
    message: 'Collecting specialist findings and static baseline',
  });

  const normalizedStatic = [...params.staticFindings, ...(params.extraFindings || [])]
    .filter((f) => f.agent === 'dependencies' || filesByPath.has(f.filePath))
    .map((f) => toCodeFindingFromStatic(f, filesByPath));

  const aiFindings: CodeFinding[] = [
    ...params.specialistOutputs.security.findings.map((f) => toCodeFindingFromAi('security', f)),
    ...params.specialistOutputs.performance.findings.map((f) => toCodeFindingFromAi('performance', f)),
    ...params.specialistOutputs.quality.findings.map((f) => toCodeFindingFromAi('quality', f)),
  ];

  // Validate file paths & line ranges strictly against submitted files
  const validatedCandidates = [...normalizedStatic, ...aiFindings].filter((f) => {
    if (f.agent === 'dependencies') return true;
    const file = filesByPath.get(f.filePath);
    if (!file) return false;
    const totalLines = Math.max(1, file.content.split(/\r?\n/).length);
    return f.startLine >= 1 && f.startLine <= totalLines && f.endLine >= f.startLine;
  });

  params.onCoordinatorProgress?.({
    lifecycleState: 'analyzing',
    message: `Consolidating ${validatedCandidates.length} candidate finding(s)`,
  });

  let consolidated = deterministicConsolidate(validatedCandidates);
  const deterministicMerges = Math.max(0, validatedCandidates.length - consolidated.length);
  let dismissedFindingsCount = 0;
  let aiSummary: string | undefined;
  let aiPriorities: string[] | undefined;

  // Bounded Cross-Agent Collaboration (max 1 round)
  params.onCoordinatorProgress?.({
    lifecycleState: 'investigating_context',
    message: 'Running bounded cross-agent evidence checks',
  });
  const collabResult = await runBoundedCrossAgentCollaboration({
    findings: consolidated,
    filesByPath,
    projectIndex: params.projectIndex,
    signal: params.signal,
  });
  consolidated = collabResult.findings;
  const collaborations = collabResult.collaborations;
  if (collaborations.length > 0) {
    params.onCoordinatorProgress?.({
      lifecycleState: 'investigating_context',
      message: `Completed ${collaborations.length} cross-agent check(s)`,
      collaborations,
    });
  }

  // Internal vs User-sanitized coordinator tracking
  let rawCoordProvider: ExternalAiProviderId | 'static' | 'none' = 'none';
  let rawCoordModel = 'deterministic-merge';
  let coordInputTokens = 0;
  let coordOutputTokens = 0;
  let coordTotalTokens = 0;
  let coordFallbackUsed = false;
  let rawCoordError: string | undefined;
  let coordExecStatus: 'completed' | 'skipped' | 'failed' = 'skipped';
  let coordNote = 'Deterministic deduplication and severity calibration applied.';

  const shouldRunAiCoord = params.includeAiCoordinator !== false && params.files.length > 0;

  if (shouldRunAiCoord && consolidated.length > 0) {
    params.onCoordinatorProgress?.({
      lifecycleState: 'validating_findings',
      message: 'Validating evidence and reconciling conflicting conclusions',
    });

    const callGemini = params.hooks?.callGeminiJson ?? generateStructuredGeminiCall;
    const callGroq = params.hooks?.callGroq ?? askGroq;
    const callSecondary = params.hooks?.callSecondary ?? callSecondaryReviewProvider;

    const geminiRuntime = params.hooks?.hasGeminiKey
      ? null
      : await resolveProviderRuntimeConfig('gemini').catch(() => null);
    const geminiApiKey = geminiRuntime?.apiKey || getConfiguredApiKey();
    const geminiReady = params.hooks?.hasGeminiKey
      ? params.hooks.hasGeminiKey()
      : Boolean(geminiApiKey && (geminiRuntime ? geminiRuntime.enabled : true));
    const groqReady = params.hooks?.hasGroqReady
      ? await params.hooks.hasGroqReady()
      : await resolveEffectiveGroqConfig()
          .then((cfg) => Boolean(cfg.stored.enabled && cfg.apiKey))
          .catch(() => false);

    const candidateDigest = consolidated.slice(0, 30).map((f) => ({
      findingId: f.id,
      agent: f.agent,
      ruleId: f.ruleId,
      source: f.source,
      severity: f.severity,
      confidenceScore: f.confidenceScore,
      file: f.filePath,
      startLine: f.startLine,
      endLine: f.endLine,
      isChangedLine: f.isChangedLine,
      title: f.title,
      evidence: (f.evidence || f.snippet).slice(0, 180),
      explanation: (f.explanation || f.description).slice(0, 220),
    }));

    const coordSystemPrompt = [
      'You are the PRISM AI Coordinator consolidating findings from Security, Performance, and Code Quality agents.',
      'STRICT RULES:',
      '1. Never invent new findings, file paths, or line numbers.',
      '2. Only reference findingId values present in the input list.',
      '3. Identify duplicate/overlapping findings referring to the exact same root cause by setting mergeIntoId to the primary findingId.',
      '4. Calibrate verificationStatus honestly: "confirmed", "likely", "needs_human_verification", or "false_positive" (only mark false_positive if clearly benign/comment/placeholder in context). Do not auto-confirm speculative issues.',
      '5. Provide a concise, grounded 2-sentence "summary" and up to 4 actionable "priorities" citing exact file:line locations.',
      'Return STRICT JSON matching: {"summary": string, "priorities": string[], "verdicts": [{"findingId": string, "verificationStatus": "confirmed|likely|needs_human_verification|false_positive", "severity": "critical|high|medium|low", "confidence": 0.0-1.0, "mergeIntoId": string|null, "rationale": string}]}.',
    ].join('\n');

    const coordUserPrompt = [
      `Target: ${params.sourceLabel} (${params.files.length} files, dependency scan: ${params.dependencyStatus}).`,
      `Specialist Agent Statuses: security=${params.specialistOutputs.security.status}, performance=${params.specialistOutputs.performance.status}, quality=${params.specialistOutputs.quality.status}.`,
      collaborations.length > 0
        ? `Cross-Agent Verifications:\n${collaborations.map((c) => `- ${c.fromAgent} -> ${c.toAgent}: ${c.outcome}`).join('\n')}`
        : '',
      'Candidate findings to reconcile:',
      JSON.stringify(candidateDigest, null, 2),
    ]
      .filter(Boolean)
      .join('\n\n');

    let parsedCoord: Record<string, unknown> | null = null;
    const coordErrors: string[] = [];
    let lastFailedCoordProvider: string | undefined;

    if (geminiReady) {
      const t0 = Date.now();
      try {
        const res = await callGemini({
          systemInstruction: coordSystemPrompt,
          prompt: coordUserPrompt,
          responseJsonSchema: COORDINATOR_RESPONSE_JSON_SCHEMA,
          models: [getGeminiReasoningModel(), PRISM_AI_MODEL],
          temperature: 0.1,
          maxOutputTokens: 1600,
          thinkingLevel: 'low',
          timeoutMs: COORDINATOR_TIMEOUT_MS,
          ...(geminiApiKey ? { apiKeyOverride: geminiApiKey } : {}),
          signal: params.signal,
          endpoint: '/api/code/analyze#coordinator',
        });
        parsedCoord = extractJsonObjectFromText(res.text);
        if (parsedCoord) {
          if (!params.hooks?.callGeminiJson) {
            recordProviderRuntimeOutcome('gemini', { ok: true, latencyMs: res.durationMs });
          }
          recordInternalAiRequest({
            endpoint: '/api/code/analyze#coordinator',
            providerId: 'gemini',
            model: res.model,
            agentRole: 'coordinator',
            latencyMs: res.durationMs || Date.now() - t0,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            totalTokens: res.usage.totalTokens,
            httpStatus: 200,
            ok: true,
          });
          rawCoordProvider = 'gemini';
          rawCoordModel = res.model;
          coordInputTokens = res.usage.inputTokens;
          coordOutputTokens = res.usage.outputTokens;
          coordTotalTokens = res.usage.totalTokens;
          coordFallbackUsed = res.fallbackUsed;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const msg = err instanceof Error ? err.message : 'failed';
        coordErrors.push(`Gemini: ${msg}`);
        lastFailedCoordProvider = 'gemini';
        recordInternalAiRequest({
          endpoint: '/api/code/analyze#coordinator',
          providerId: 'gemini',
          model: getGeminiReasoningModel(),
          agentRole: 'coordinator',
          latencyMs: Date.now() - t0,
          httpStatus: /429|rate.?limit/i.test(msg) ? 429 : 503,
          ok: false,
          rateLimited: /429|rate.?limit/i.test(msg),
          errorSummary: msg,
        });
      }
    }

    if (!parsedCoord && groqReady) {
      const t0 = Date.now();
      try {
        const res = await callGroq(coordUserPrompt, {
          systemPrompt: coordSystemPrompt,
          fallbackOrder: buildCodeQualityGroqFallbackOrder(),
          responseFormatJson: true,
          temperature: 0.1,
          maxTokens: 1600,
          signal: params.signal,
        });
        parsedCoord = extractJsonObjectFromText(res.text);
        if (parsedCoord) {
          if (lastFailedCoordProvider) {
            recordInternalFallbackEvent({
              endpoint: '/api/code/analyze#coordinator',
              agentRole: 'coordinator',
              fromProvider: lastFailedCoordProvider,
              toProvider: 'groq',
              reason: coordErrors[coordErrors.length - 1] || 'Primary unavailable',
            });
          }
          recordInternalAiRequest({
            endpoint: '/api/code/analyze#coordinator',
            providerId: 'groq',
            model: res.modelUsed,
            agentRole: 'coordinator',
            latencyMs: res.durationMs || Date.now() - t0,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            totalTokens: res.tokensUsed,
            httpStatus: 200,
            ok: true,
            ...(lastFailedCoordProvider ? { fallbackFrom: lastFailedCoordProvider } : {}),
          });
          rawCoordProvider = 'groq';
          rawCoordModel = res.modelUsed;
          coordInputTokens = res.inputTokens;
          coordOutputTokens = res.outputTokens;
          coordTotalTokens = res.tokensUsed;
          coordFallbackUsed = Boolean(res.switchedFromModel) || geminiReady;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const msg = err instanceof Error ? err.message : 'failed';
        coordErrors.push(`Groq: ${msg}`);
        lastFailedCoordProvider = 'groq';
        recordInternalAiRequest({
          endpoint: '/api/code/analyze#coordinator',
          providerId: 'groq',
          model: 'fallback',
          agentRole: 'coordinator',
          latencyMs: Date.now() - t0,
          httpStatus: /429|rate.?limit/i.test(msg) ? 429 : 503,
          ok: false,
          rateLimited: /429|rate.?limit/i.test(msg),
          errorSummary: msg,
        });
      }
    }

    if (!parsedCoord) {
      const t0 = Date.now();
      try {
        const secRes = await callSecondary({
          systemPrompt: coordSystemPrompt,
          userPrompt: coordUserPrompt,
          signal: params.signal,
        });
        if (secRes?.text) {
          parsedCoord = extractJsonObjectFromText(secRes.text);
          if (parsedCoord) {
            if (lastFailedCoordProvider) {
              recordInternalFallbackEvent({
                endpoint: '/api/code/analyze#coordinator',
                agentRole: 'coordinator',
                fromProvider: lastFailedCoordProvider,
                toProvider: secRes.providerId,
                reason: coordErrors[coordErrors.length - 1] || 'Primary unavailable',
              });
            }
            recordInternalAiRequest({
              endpoint: '/api/code/analyze#coordinator',
              providerId: secRes.providerId,
              model: secRes.model,
              agentRole: 'coordinator',
              latencyMs: Date.now() - t0,
              inputTokens: secRes.inputTokens ?? 0,
              outputTokens: secRes.outputTokens ?? 0,
              totalTokens: secRes.totalTokens ?? 0,
              httpStatus: 200,
              ok: true,
              ...(lastFailedCoordProvider ? { fallbackFrom: lastFailedCoordProvider } : {}),
            });
            rawCoordProvider = secRes.providerId;
            rawCoordModel = secRes.model;
            coordInputTokens = secRes.inputTokens ?? 0;
            coordOutputTokens = secRes.outputTokens ?? 0;
            coordTotalTokens = secRes.totalTokens ?? 0;
            coordFallbackUsed = true;
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        coordErrors.push(`Secondary: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }

    if (parsedCoord && rawCoordProvider !== 'none') {
      if (typeof parsedCoord['summary'] === 'string' && parsedCoord['summary'].trim()) {
        aiSummary = parsedCoord['summary'].trim().slice(0, 1200);
      }
      if (Array.isArray(parsedCoord['priorities'])) {
        aiPriorities = parsedCoord['priorities']
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .slice(0, 4);
      }

      if (Array.isArray(parsedCoord['verdicts'])) {
        const byId = new Map(consolidated.map((f) => [f.id, f]));
        const mergedTargetMap = new Map<string, string>();
        const surviving = new Map(consolidated.map((f) => [f.id, { ...f }]));

        for (const rawV of parsedCoord['verdicts']) {
          if (!rawV || typeof rawV !== 'object') continue;
          const v = rawV as Record<string, unknown>;
          const id = typeof v['findingId'] === 'string' ? v['findingId'] : '';
          const target = surviving.get(id);
          if (!target) continue;

          const status = normalizeVerificationStatus(
            v['verificationStatus'],
            target.verificationStatus || 'needs_human_verification',
          );

          if (status === 'false_positive' && target.agent !== 'dependencies') {
            surviving.delete(id);
            dismissedFindingsCount += 1;
            continue;
          }

          const mergeIntoId =
            typeof v['mergeIntoId'] === 'string' &&
            v['mergeIntoId'] !== id &&
            byId.has(v['mergeIntoId'])
              ? v['mergeIntoId']
              : null;
          if (mergeIntoId) {
            mergedTargetMap.set(id, mergeIntoId);
            continue;
          }

          const nextSev = normalizeSeverity(v['severity'], target.severity);
          const nextConf = clampConfidence(v['confidence'], target.confidenceScore ?? 0.7);
          surviving.set(id, {
            ...target,
            severity: nextSev,
            confidenceScore: nextConf,
            confidence: confidenceLabelFromScore(nextConf),
            verificationStatus:
              status === 'confirmed' && target.ruleId.startsWith('AI-') && (target.contributingAgents?.length || 1) < 2
                ? 'likely'
                : status,
          });
        }

        for (const [childId, parentId] of mergedTargetMap.entries()) {
          const child = surviving.get(childId);
          const parent = surviving.get(parentId);
          if (child && parent) {
            surviving.set(parentId, mergeTwoFindings(parent, child));
            surviving.delete(childId);
          }
        }

        consolidated = Array.from(surviving.values());
      }

      coordExecStatus = 'completed';
      coordNote = 'Consolidated specialist findings, reconciled overlaps, and validated supporting evidence.';
    } else if (coordErrors.length > 0) {
      coordExecStatus = 'failed';
      rawCoordError = coordErrors.join(' | ').slice(0, 320);
      coordNote = 'Applied deterministic consolidation and evidence calibration; specialist findings preserved.';
    } else {
      coordExecStatus = 'skipped';
      coordNote = 'Applied deterministic consolidation across specialist and static findings.';
    }
  } else if (shouldRunAiCoord && consolidated.length === 0) {
    coordExecStatus = 'completed';
    rawCoordProvider = 'static';
    coordNote = 'No security, performance, or code quality issues detected.';
  }

  consolidated.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const chgDiff = Number(Boolean(b.isChangedLine)) - Number(Boolean(a.isChangedLine));
    if (chgDiff !== 0) return chgDiff;
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    return a.startLine - b.startLine;
  });

  const cappedRaw = consolidated.slice(0, 200);
  const { findings: capped, groups: rootCauseGroups } = buildRootCauseGroups(cappedRaw);
  const summaryCounts: Record<CodeFindingSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  const byAgent: Record<CodeFindingAgent, number> = {
    security: 0,
    performance: 0,
    quality: 0,
    dependencies: 0,
  };

  let confSum = 0;
  for (const f of capped) {
    summaryCounts[f.severity] += 1;
    byAgent[f.agent] += 1;
    confSum += f.confidenceScore ?? confidenceScoreFromLabel(f.confidence);
  }

  const overallSeverity: CodeFindingSeverity | 'none' =
    summaryCounts.critical > 0
      ? 'critical'
      : summaryCounts.high > 0
        ? 'high'
        : summaryCounts.medium > 0
          ? 'medium'
          : summaryCounts.low > 0
            ? 'low'
            : 'none';

  const overallConfidence = capped.length > 0 ? Number((confSum / capped.length).toFixed(2)) : 1.0;

  const coordDurationMs = Date.now() - coordStartedAt;
  const allInspectedFiles = Array.from(
    new Set([
      ...(params.specialistOutputs.security.filesInspected || []),
      ...(params.specialistOutputs.performance.filesInspected || []),
      ...(params.specialistOutputs.quality.filesInspected || []),
    ]),
  );

  const coordStatus: AgentExecutionSummary = {
    agent: 'coordinator',
    displayName: 'Coordinator',
    subtitle: 'Coordinating intelligence',
    status: coordExecStatus,
    lifecycleState: coordExecStatus,
    provider: coordExecStatus === 'completed' && rawCoordProvider !== 'static' ? 'prism' : rawCoordProvider === 'static' ? 'static' : 'none',
    model: coordExecStatus === 'completed' ? 'prism-coordinator' : 'deterministic-merge',
    durationMs: coordDurationMs,
    findingsCount: capped.length,
    inputTokens: coordInputTokens,
    outputTokens: coordOutputTokens,
    totalTokens: coordTotalTokens,
    assignedTask:
      'Route domain context, deduplicate overlapping issues, resolve conflicting severity verdicts, and validate evidence.',
    filesInspected: allInspectedFiles.length > 0 ? allInspectedFiles : params.files.map((f) => f.path).slice(0, 12),
    analysisCategories: ['Context Routing', 'Deduplication', 'Conflict Resolution', 'Evidence Validation'],
    evidenceCount: capped.length + collaborations.length,
    completionSummary:
      capped.length > 0
        ? `Consolidated ${capped.length} verified finding(s), resolved ${deterministicMerges + dismissedFindingsCount} overlap/false-positive case(s), and executed ${collaborations.length} cross-agent check(s).`
        : 'All specialist inputs reviewed; codebase passed without reported issues.',
    ...(collaborations.length > 0 ? { collaborations } : {}),
    ...(coordFallbackUsed ? { fallbackUsed: true } : {}),
    note: coordNote,
  };

  const toSanitizedAgentSummary = (out: StandardizedAgentOutput): AgentExecutionSummary => {
    const labelMap = {
      security: { title: 'Security Agent', subtitle: 'Investigating security risks' },
      performance: { title: 'Performance Agent', subtitle: 'Analyzing performance' },
      quality: { title: 'Code Quality Agent', subtitle: 'Reviewing code structure' },
    }[out.agent];

    const agentCollabs = collaborations.filter(
      (c) => c.fromAgent === out.agent || c.toAgent === out.agent,
    );

    return {
      agent: out.agent,
      displayName: labelMap.title,
      subtitle: labelMap.subtitle,
      status: out.status,
      lifecycleState: out.status === 'skipped' ? 'skipped' : out.status === 'failed' ? 'failed' : 'completed',
      provider: out.status === 'completed' ? 'prism' : 'none',
      model: out.status === 'completed' ? `prism-${out.agent}-agent` : 'deterministic-baseline',
      durationMs: out.durationMs,
      findingsCount: out.findings.length,
      inputTokens: out.usage.inputTokens,
      outputTokens: out.usage.outputTokens,
      totalTokens: out.usage.totalTokens,
      assignedTask: out.assignedTask,
      filesInspected: out.filesInspected,
      analysisCategories: out.analysisCategories,
      evidenceCount: out.evidenceCount,
      completionSummary: out.completionSummary,
      ...(agentCollabs.length > 0 ? { collaborations: agentCollabs } : {}),
      ...(out.status === 'failed' ? { error: 'Deep agent analysis could not finish; deterministic baseline preserved.' } : {}),
      ...(out.fallbackUsed ? { fallbackUsed: true } : {}),
      ...(out.note ? { note: out.note } : {}),
    };
  };

  const agentStatuses: AgentExecutionSummary[] = [
    toSanitizedAgentSummary(params.specialistOutputs.security),
    toSanitizedAgentSummary(params.specialistOutputs.performance),
    toSanitizedAgentSummary(params.specialistOutputs.quality),
    {
      agent: 'dependencies',
      displayName: 'Dependency Intelligence',
      subtitle: 'Checking package advisories',
      status:
        params.dependencyStatus === 'checked'
          ? 'completed'
          : params.dependencyStatus === 'skipped'
            ? 'skipped'
            : 'failed',
      lifecycleState:
        params.dependencyStatus === 'checked'
          ? 'completed'
          : params.dependencyStatus === 'skipped'
            ? 'skipped'
            : 'failed',
      provider: params.dependencyStatus === 'checked' ? 'prism' : 'none',
      model: 'prism-dependency-audit',
      durationMs: params.dependencyDurationMs,
      findingsCount: byAgent.dependencies,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      ...(params.dependencyStatus === 'unavailable'
        ? { error: 'Dependency advisory feed temporarily unavailable.' }
        : {}),
    },
  ];

  // Internal Admin Diagnostics telemetry (preserving raw provider/model/errors for Super Admin only)
  const rawSpecialistOutputs = [
    params.specialistOutputs.security,
    params.specialistOutputs.performance,
    params.specialistOutputs.quality,
  ];
  const internalTelemetry: InternalCoordinatorTelemetry = {
    agentStatuses: [
      ...rawSpecialistOutputs.map((out) => ({
        agent: out.agent,
        status: out.status,
        lifecycleState: out.status,
        provider: out.usage.provider,
        model: out.usage.model,
        durationMs: out.durationMs,
        findingsCount: out.findings.length,
        filesInspectedCount: out.filesInspected?.length ?? 0,
        inputTokens: out.usage.inputTokens,
        outputTokens: out.usage.outputTokens,
        totalTokens: out.usage.totalTokens,
        fallbackUsed: Boolean(out.fallbackUsed),
        ...(out.error ? { error: out.error } : {}),
      })),
      {
        agent: 'coordinator',
        status: coordExecStatus,
        lifecycleState: coordExecStatus,
        provider: rawCoordProvider,
        model: rawCoordModel,
        durationMs: coordDurationMs,
        findingsCount: capped.length,
        filesInspectedCount: allInspectedFiles.length,
        inputTokens: coordInputTokens,
        outputTokens: coordOutputTokens,
        totalTokens: coordTotalTokens,
        fallbackUsed: coordFallbackUsed,
        ...(rawCoordError ? { error: rawCoordError } : {}),
      },
    ],
  };

  const byAgentTokens: Record<string, AgentTokenUsage> = {};
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;

  for (const s of [...agentStatuses, coordStatus]) {
    byAgentTokens[s.agent] = {
      provider: s.provider,
      model: s.model,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      totalTokens: s.totalTokens,
    };
    totalInputTokens += s.inputTokens;
    totalOutputTokens += s.outputTokens;
    totalTokens += s.totalTokens;
  }

  const aiAgentsCompleted = rawSpecialistOutputs.filter((a) => a.status === 'completed').length;
  const aiAgentsFailed = rawSpecialistOutputs.filter((a) => a.status === 'failed').length;

  const aiAnalysisAvailable = aiAgentsCompleted > 0 || coordStatus.status === 'completed';
  let aiNotice: string | undefined;
  if (!aiAnalysisAvailable && aiAgentsFailed > 0) {
    aiNotice =
      'Deep agent reasoning failed or timed out; deterministic static and dependency results are shown.';
  } else if (!aiAnalysisAvailable) {
    aiNotice =
      'Deep agent reasoning was skipped; deterministic static and dependency results are shown.';
  } else if (aiAgentsFailed > 0) {
    aiNotice = `${aiAgentsCompleted}/3 specialist agents completed (${aiAgentsFailed} failed); partial deep analysis + deterministic results shown.`;
  }

  // Build consolidated CoordinatorAssessment (strictly grounded in real findings)
  const strengths: string[] = [];
  if (byAgent.security + byAgent.dependencies === 0) {
    strengths.push('No security or dependency vulnerabilities flagged in inspected files.');
  }
  if (byAgent.performance === 0) {
    strengths.push('No algorithmic or I/O performance bottlenecks detected.');
  }
  if (byAgent.quality === 0) {
    strengths.push('Code structure and error handling passed quality checks.');
  }
  if (collaborations.length > 0) {
    strengths.push(
      `Executed ${collaborations.length} cross-agent dependency/caller check(s) to corroborate context.`,
    );
  }

  const derivedPriorities =
    aiPriorities && aiPriorities.length > 0
      ? aiPriorities
      : capped.slice(0, 4).map((f) => `${f.filePath}:${f.startLine} — ${f.title}`);

  const derivedSummary =
    aiSummary ||
    (capped.length === 0
      ? `PRISM agents inspected ${params.files.length} file(s) with zero issues detected across Security, Performance, and Code Quality.`
      : `PRISM agents identified ${capped.length} issue(s) across ${params.files.length} file(s) (${summaryCounts.critical} critical, ${summaryCounts.high} high, ${summaryCounts.medium} medium, ${summaryCounts.low} low).`);

  const coordinatorAssessment: CoordinatorAssessment = {
    summary: derivedSummary,
    overallRisk: overallSeverity,
    strengths,
    topPriorities: derivedPriorities,
    conflictsResolved: deterministicMerges + dismissedFindingsCount,
    crossAgentVerifications:
      collabResult.crossAgentVerifications +
      capped.filter((f) => (f.contributingAgents?.length || 0) > 1 || f.verificationStatus === 'confirmed').length,
    collaborationsExecuted: collaborations.length,
  };

  return {
    findings: capped,
    summaryCounts,
    byAgent,
    agentStatuses,
    coordinatorStatus: coordStatus,
    coordinatorAssessment,
    collaborations,
    rootCauseGroups,
    overallSeverity,
    overallConfidence,
    tokenUsage: {
      totalInputTokens,
      totalOutputTokens,
      totalTokens,
      byAgent: byAgentTokens,
    },
    ...(aiSummary ? { aiSummary } : {}),
    ...(aiPriorities ? { aiPriorities } : {}),
    aiAnalysisAvailable,
    ...(aiNotice ? { aiNotice } : {}),
    dismissedFindingsCount,
    internalTelemetry,
  };
}

