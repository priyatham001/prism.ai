import crypto from 'node:crypto';
import { Type, type Schema } from '@google/genai';
import {
  AiServiceError,
  generateStructuredAiJson,
  getConfiguredApiKey,
} from './aiService.ts';
import { runStaticAnalyzers, type StaticCandidateFinding } from './staticAnalyzers.ts';
import type {
  ImportedFileEntry,
  ImportedWorkspaceDetail,
  ReviewAgentId,
  ReviewAgentRunStatus,
  ReviewFinding,
  ReviewReport,
  ReviewSeverity,
} from '../src/types/contracts.ts';
import { recalculateReviewSummary } from './importStore.ts';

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

const AI_AGENT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    findings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          category: { type: Type.STRING },
          file: { type: Type.STRING },
          lineStart: { type: Type.INTEGER },
          lineEnd: { type: Type.INTEGER },
          evidence: { type: Type.STRING },
          explanation: { type: Type.STRING },
          severity: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          suggestedFix: { type: Type.STRING },
        },
        required: [
          'title',
          'category',
          'file',
          'lineStart',
          'lineEnd',
          'evidence',
          'explanation',
          'severity',
          'confidence',
          'suggestedFix',
        ],
      },
    },
  },
  required: ['findings'],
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

function prepareAnalysisFiles(
  imp: ImportedWorkspaceDetail,
  selectedPaths?: string[],
): ImportedFileEntry[] {
  const pool = selectedPaths?.length
    ? imp.files.filter((f) => selectedPaths.includes(f.path))
    : imp.files;

  // Prioritize changed files (PRs/diffs) cleanly, up to 24 files per coordinator run
  const statusWeight = (status?: ImportedFileEntry['status']) =>
    status === 'added' || status === 'modified' ? 0 : 1;

  return [...pool]
    .sort((a, b) => statusWeight(a.status) - statusWeight(b.status))
    .slice(0, 24);
}

function buildCompactContextForAgents(files: ImportedFileEntry[]): string {
  const chunks: string[] = [];
  let charBudget = 44000;

  for (const file of files) {
    if (charBudget <= 600) break;
    const numberedLines = file.content
      .split('\n')
      .slice(0, 320)
      .map((line, i) => `${i + 1}: ${line}`)
      .join('\n');

    const header = `=== FILE: ${file.path} (${file.language}, ${file.lines} lines, status=${file.status || 'unchanged'}) ===`;
    const patchNote = file.patch ? `--- Diff Patch ---\n${file.patch.slice(0, 3000)}\n--- Source ---` : '';
    const block = [header, patchNote, numberedLines].filter(Boolean).join('\n');
    const clipped = block.slice(0, Math.min(block.length, charBudget));
    chunks.push(clipped);
    charBudget -= clipped.length + 4;
  }

  return chunks.join('\n\n');
}

async function runSingleSpecializedAgent(params: {
  agent: ReviewAgentId;
  files: ImportedFileEntry[];
  numberedContext: string;
  fileMap: Map<string, ImportedFileEntry>;
  geminiConfigured: boolean;
}): Promise<{
  status: ReviewAgentRunStatus;
  candidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }>;
}> {
  const startedAt = Date.now();
  const staticHits = runStaticAnalyzers(params.files, params.agent).map((item) => ({
    ...item,
    source: 'static' as const,
  }));

  if (!params.geminiConfigured) {
    return {
      candidates: staticHits,
      status: {
        agent: params.agent,
        status: 'partial',
        staticFindingsCount: staticHits.length,
        aiFindingsCount: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        message: 'Static rules completed; Gemini deep reasoning skipped (GEMINI_API_KEY not configured).',
      },
    };
  }

  const promptSpec = AGENT_PROMPTS[params.agent];
  const existingHints = staticHits
    .slice(0, 12)
    .map((h) => `- ${h.file}:${h.lineStart} [${h.ruleId}] ${h.title}`)
    .join('\n');

  const prompt = [
    `Inspect the following imported repository/diff files as the ${promptSpec.roleName}.`,
    'Return ONLY verified findings supported directly by the numbered lines shown below. Never fabricate file names or findings if the code looks clean (return an empty array).',
    existingHints ? `\nStatic analyzer pre-hits already flagged (avoid duplicates unless adding deeper insight):\n${existingHints}` : '',
    '\nCodebase context:\n',
    params.numberedContext,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const aiResp = await generateStructuredAiJson<AiAgentResponse>({
      systemInstruction: `You are PRISM AI ${promptSpec.roleName}. ${promptSpec.focus}`,
      prompt,
      responseSchema: AI_AGENT_SCHEMA,
    });

    const validatedAiHits: Array<StaticCandidateFinding & { source: 'ai' }> = [];
    for (const raw of aiResp.findings || []) {
      const targetFile = params.fileMap.get(raw.file);
      if (!targetFile) continue; // Guard against hallucinated file paths
      const maxLine = Math.max(1, targetFile.lines);
      const lineStart = Math.max(1, Math.min(maxLine, Math.floor(raw.lineStart || 1)));
      const lineEnd = Math.max(lineStart, Math.min(maxLine, Math.floor(raw.lineEnd || lineStart)));
      if (!raw.title?.trim() || !raw.explanation?.trim()) continue;

      validatedAiHits.push({
        agent: params.agent,
        ruleId: `AI-${params.agent.toUpperCase()}`,
        category: raw.category?.trim() || promptSpec.roleName,
        title: raw.title.trim().slice(0, 160),
        file: targetFile.path,
        lineStart,
        lineEnd,
        evidence: (raw.evidence || '').trim().slice(0, 260) ||
          targetFile.content.split('\n')[lineStart - 1]?.trim().slice(0, 220) ||
          targetFile.path,
        explanation: raw.explanation.trim().slice(0, 1200),
        severity: normalizeSeverity(raw.severity),
        confidence: normalizeConfidence(raw.confidence),
        suggestedFix: (raw.suggestedFix || 'Review and refactor this block cleanly.').trim().slice(0, 900),
        source: 'ai',
      });
    }

    return {
      candidates: [...staticHits, ...validatedAiHits],
      status: {
        agent: params.agent,
        status: 'completed',
        staticFindingsCount: staticHits.length,
        aiFindingsCount: validatedAiHits.length,
        durationMs: Math.max(1, Date.now() - startedAt),
        message: `Analyzed ${params.files.length} files (${staticHits.length} static + ${validatedAiHits.length} AI findings).`,
      },
    };
  } catch (err) {
    const errMsg =
      err instanceof AiServiceError
        ? `${err.message} (${err.code})`
        : err instanceof Error
          ? err.message
          : 'AI agent execution failed.';

    return {
      candidates: staticHits,
      status: {
        agent: params.agent,
        status: staticHits.length > 0 ? 'partial' : 'failed',
        staticFindingsCount: staticHits.length,
        aiFindingsCount: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        message: `AI pass failed: ${errMsg}`,
      },
    };
  }
}

/**
 * Central Multi-Agent Coordinator:
 * 1. Selects & prepares relevant imported files.
 * 2. Dispatches Security, Performance, and Code Quality agents in parallel.
 * 3. Validates file paths and line bounds.
 * 4. Deduplicates overlapping findings across agents & static/AI sources.
 * 5. Normalizes severity & confidence and builds a consolidated evidence-based report.
 */
export async function runMultiAgentCoordinator(params: {
  userId: string;
  importDetail: ImportedWorkspaceDetail;
  selectedPaths?: string[];
  requestedAgents?: ReviewAgentId[];
}): Promise<ReviewReport> {
  const analysisFiles = prepareAnalysisFiles(params.importDetail, params.selectedPaths);
  const fileMap = new Map<string, ImportedFileEntry>(analysisFiles.map((f) => [f.path, f]));
  const numberedContext = buildCompactContextForAgents(analysisFiles);
  const geminiConfigured = Boolean(getConfiguredApiKey());
  const activeAgents: ReviewAgentId[] =
    params.requestedAgents && params.requestedAgents.length > 0
      ? params.requestedAgents
      : ['security', 'performance', 'quality'];

  const settled = await Promise.all(
    activeAgents.map((agent) =>
      runSingleSpecializedAgent({
        agent,
        files: analysisFiles,
        numberedContext,
        fileMap,
        geminiConfigured,
      }),
    ),
  );

  const agentStatuses: ReviewAgentRunStatus[] = [];
  const allCandidates: Array<StaticCandidateFinding & { source: 'static' | 'ai' }> = [];

  for (const outcome of settled) {
    agentStatuses.push(outcome.status);
    allCandidates.push(...outcome.candidates);
  }

  // Deduplicate overlapping issues (same file + nearby lines + same category or overlapping title)
  const deduped: ReviewFinding[] = [];
  const now = new Date().toISOString();

  for (const cand of allCandidates) {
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
      evidence: cand.evidence,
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

  return {
    id: `rev_${crypto.randomUUID()}`,
    userId: params.userId,
    importId: params.importDetail.id,
    sourceLabel: params.importDetail.label,
    sourceType: params.importDetail.sourceType,
    repoFullName: params.importDetail.repoFullName,
    branch: params.importDetail.branch,
    commitSha: params.importDetail.commitSha,
    prNumber: params.importDetail.prNumber,
    analyzedFilesCount: analysisFiles.length,
    analyzedFilePaths: analysisFiles.map((f) => f.path),
    engineMode: geminiConfigured ? 'static+gemini' : 'static-only',
    diagnosticNote: geminiConfigured
      ? undefined
      : 'GEMINI_API_KEY is not configured; report contains deterministic static-analysis findings only (no simulated AI results).',
    agentStatuses,
    summary: recalculateReviewSummary(deduped),
    findings: deduped,
    publishedComments: [],
    createdAt: now,
    updatedAt: now,
  };
}
