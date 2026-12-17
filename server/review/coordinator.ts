import type {
  AgentExecutionSummary,
  AgentTokenUsage,
  CodeFinding,
  CodeFindingAgent,
  CodeFindingSeverity,
  ExternalAiProviderId,
  FindingVerificationStatus,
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
import type { ReviewAgentHooks } from './specialistAgents.ts';

const SEVERITY_RANK: Record<CodeFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const COORDINATOR_TIMEOUT_MS = 14_000;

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
  model: string,
): CodeFinding {
  return {
    id: f.id,
    agent,
    tool: `PRISM AI ${agent.charAt(0).toUpperCase() + agent.slice(1)} Agent (${model})`,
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
    source: f.source,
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
  // Prefer deterministic rules first so ruleId/tool attribution anchors merged findings cleanly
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

export interface CoordinatedReviewResult {
  findings: CodeFinding[];
  summaryCounts: Record<CodeFindingSeverity, number>;
  byAgent: Record<CodeFindingAgent, number>;
  agentStatuses: AgentExecutionSummary[];
  coordinatorStatus: AgentExecutionSummary;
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
}

export async function coordinateMultiAgentFindings(params: {
  files: ReviewFileInput[];
  staticFindings: CodeFinding[];
  dependencyStatus: 'checked' | 'skipped' | 'unavailable';
  dependencyDurationMs: number;
  specialistOutputs: {
    security: StandardizedAgentOutput;
    performance: StandardizedAgentOutput;
    quality: StandardizedAgentOutput;
  };
  sourceLabel: string;
  includeAiCoordinator?: boolean;
  signal?: AbortSignal;
  hooks?: ReviewAgentHooks;
}): Promise<CoordinatedReviewResult> {
  const coordStartedAt = Date.now();
  const filesByPath = new Map<string, ReviewFileInput>();
  for (const f of params.files) filesByPath.set(f.path, f);

  const normalizedStatic = params.staticFindings
    .filter((f) => f.agent === 'dependencies' || filesByPath.has(f.filePath))
    .map((f) => toCodeFindingFromStatic(f, filesByPath));

  const aiFindings: CodeFinding[] = [
    ...params.specialistOutputs.security.findings.map((f) =>
      toCodeFindingFromAi('security', f, params.specialistOutputs.security.usage.model),
    ),
    ...params.specialistOutputs.performance.findings.map((f) =>
      toCodeFindingFromAi('performance', f, params.specialistOutputs.performance.usage.model),
    ),
    ...params.specialistOutputs.quality.findings.map((f) =>
      toCodeFindingFromAi('quality', f, params.specialistOutputs.quality.usage.model),
    ),
  ];

  // Validate file paths & line ranges strictly against submitted files
  const validatedCandidates = [...normalizedStatic, ...aiFindings].filter((f) => {
    if (f.agent === 'dependencies') return true;
    const file = filesByPath.get(f.filePath);
    if (!file) return false;
    const totalLines = Math.max(1, file.content.split(/\r?\n/).length);
    return f.startLine >= 1 && f.startLine <= totalLines && f.endLine >= f.startLine;
  });

  let consolidated = deterministicConsolidate(validatedCandidates);
  let dismissedFindingsCount = 0;
  let aiSummary: string | undefined;
  let aiPriorities: string[] | undefined;

  let coordStatus: AgentExecutionSummary = {
    agent: 'coordinator',
    status: 'skipped',
    provider: 'none',
    model: 'deterministic-merge',
    durationMs: 0,
    findingsCount: consolidated.length,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    note: 'Deterministic deduplication and severity calibration applied.',
  };

  const shouldRunAiCoord =
    params.includeAiCoordinator !== false && params.files.length > 0;

  if (shouldRunAiCoord && consolidated.length > 0) {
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
      'You are the PRISM AI Review Coordinator consolidating findings from Security, Performance, Quality, and Dependency scanners.',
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
      'Candidate findings to reconcile:',
      JSON.stringify(candidateDigest, null, 2),
    ].join('\n\n');

    let coordProvider: ExternalAiProviderId | null = null;
    let coordModel = 'deterministic-merge';
    let coordInputTokens = 0;
    let coordOutputTokens = 0;
    let coordTotalTokens = 0;
    let coordFallbackUsed = false;
    let parsedCoord: Record<string, unknown> | null = null;
    const coordErrors: string[] = [];

    if (geminiReady) {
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
          coordProvider = 'gemini';
          coordModel = res.model;
          coordInputTokens = res.usage.inputTokens;
          coordOutputTokens = res.usage.outputTokens;
          coordTotalTokens = res.usage.totalTokens;
          coordFallbackUsed = res.fallbackUsed;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        coordErrors.push(`Gemini: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }

    if (!parsedCoord && groqReady) {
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
          coordProvider = 'groq';
          coordModel = res.modelUsed;
          coordInputTokens = res.inputTokens;
          coordOutputTokens = res.outputTokens;
          coordTotalTokens = res.tokensUsed;
          coordFallbackUsed = Boolean(res.switchedFromModel) || geminiReady;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        coordErrors.push(`Groq: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }

    if (!parsedCoord) {
      try {
        const secRes = await callSecondary({
          systemPrompt: coordSystemPrompt,
          userPrompt: coordUserPrompt,
          signal: params.signal,
        });
        if (secRes?.text) {
          parsedCoord = extractJsonObjectFromText(secRes.text);
          if (parsedCoord) {
            coordProvider = secRes.providerId;
            coordModel = secRes.model;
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

    if (parsedCoord && coordProvider) {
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

          // Never let AI dismiss verified OSV dependency advisories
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

        // Apply coordinator semantic merges while preserving agent attribution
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

      coordStatus = {
        agent: 'coordinator',
        status: 'completed',
        provider: coordProvider,
        model: coordModel,
        durationMs: Date.now() - coordStartedAt,
        findingsCount: consolidated.length,
        inputTokens: coordInputTokens,
        outputTokens: coordOutputTokens,
        totalTokens: coordTotalTokens,
        fallbackUsed: coordFallbackUsed,
      };
    } else if (coordErrors.length > 0) {
      coordStatus = {
        agent: 'coordinator',
        status: 'failed',
        provider: 'none',
        model: 'deterministic-merge',
        durationMs: Date.now() - coordStartedAt,
        findingsCount: consolidated.length,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        error: coordErrors.join(' | ').slice(0, 320),
        note: 'Fell back to deterministic consolidation; specialist & static findings preserved.',
      };
    } else {
      coordStatus = {
        agent: 'coordinator',
        status: 'skipped',
        provider: 'none',
        model: 'deterministic-merge',
        durationMs: Date.now() - coordStartedAt,
        findingsCount: consolidated.length,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        note: 'No AI provider configured for coordinator; deterministic merge applied.',
      };
    }
  } else if (shouldRunAiCoord && consolidated.length === 0) {
    coordStatus = {
      agent: 'coordinator',
      status: 'completed',
      provider: 'static',
      model: 'deterministic-merge',
      durationMs: Date.now() - coordStartedAt,
      findingsCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      note: 'No security, performance, or quality issues detected.',
    };
  }

  // Final deterministic sort: severity -> changed line -> file -> startLine
  consolidated.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const chgDiff = Number(Boolean(b.isChangedLine)) - Number(Boolean(a.isChangedLine));
    if (chgDiff !== 0) return chgDiff;
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    return a.startLine - b.startLine;
  });

  const capped = consolidated.slice(0, 200);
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

  const overallConfidence =
    capped.length > 0 ? Number((confSum / capped.length).toFixed(2)) : 1.0;

  const toAgentSummary = (out: StandardizedAgentOutput): AgentExecutionSummary => ({
    agent: out.agent,
    status: out.status,
    provider: out.usage.provider,
    model: out.usage.model,
    durationMs: out.durationMs,
    findingsCount: out.findings.length,
    inputTokens: out.usage.inputTokens,
    outputTokens: out.usage.outputTokens,
    totalTokens: out.usage.totalTokens,
    ...(out.error ? { error: out.error } : {}),
    ...(out.fallbackUsed ? { fallbackUsed: true } : {}),
    ...(out.note ? { note: out.note } : {}),
  });

  const agentStatuses: AgentExecutionSummary[] = [
    toAgentSummary(params.specialistOutputs.security),
    toAgentSummary(params.specialistOutputs.performance),
    toAgentSummary(params.specialistOutputs.quality),
    {
      agent: 'dependencies',
      status:
        params.dependencyStatus === 'checked'
          ? 'completed'
          : params.dependencyStatus === 'skipped'
            ? 'skipped'
            : 'failed',
      provider: params.dependencyStatus === 'checked' ? 'osv' : 'none',
      model: 'osv.dev/v1/querybatch',
      durationMs: params.dependencyDurationMs,
      findingsCount: byAgent.dependencies,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      ...(params.dependencyStatus === 'unavailable'
        ? { error: 'OSV.dev vulnerability feed unavailable.' }
        : {}),
    },
  ];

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

  const aiAgentsCompleted = [
    params.specialistOutputs.security,
    params.specialistOutputs.performance,
    params.specialistOutputs.quality,
  ].filter((a) => a.status === 'completed').length;

  const aiAgentsFailed = [
    params.specialistOutputs.security,
    params.specialistOutputs.performance,
    params.specialistOutputs.quality,
  ].filter((a) => a.status === 'failed').length;

  const aiAnalysisAvailable = aiAgentsCompleted > 0 || coordStatus.status === 'completed';
  let aiNotice: string | undefined;
  if (!aiAnalysisAvailable && aiAgentsFailed > 0) {
    aiNotice =
      'AI providers failed or timed out; deterministic static and dependency results are shown.';
  } else if (!aiAnalysisAvailable) {
    aiNotice =
      'AI providers are not configured; deterministic static and dependency results are shown.';
  } else if (aiAgentsFailed > 0) {
    aiNotice = `${aiAgentsCompleted}/3 AI specialist agents completed (${aiAgentsFailed} failed); partial AI + deterministic results shown.`;
  }

  return {
    findings: capped,
    summaryCounts,
    byAgent,
    agentStatuses,
    coordinatorStatus: coordStatus,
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
  };
}
