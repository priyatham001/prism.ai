import crypto from 'node:crypto';
import type {
  AgentExecutionStatus,
  CodeFinding,
  CodeFindingConfidence,
  CodeFindingSeverity,
  ExternalAiProviderId,
  FindingVerificationStatus,
  ReviewAgentRole,
} from '../../src/types/contracts.ts';
import { redactSecretsInText } from '../teamUtils.ts';
import {
  formatDomainIntelligenceHeader,
  scoreFileForAgentDomain,
  type ProjectIntelligenceIndex,
} from './contextBuilder.ts';

export interface ReviewFileInput {
  path: string;
  content: string;
  language: string;
  sha256: string;
  changed: boolean;
  changedLines?: number[];
}

export interface AgentUsageRecord {
  provider: ExternalAiProviderId | 'osv' | 'static' | 'none';
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface StandardizedAgentFinding {
  id: string;
  title: string;
  category: string;
  severity: CodeFindingSeverity;
  confidence: number;
  file: string;
  startLine: number;
  endLine: number;
  isChangedLine: boolean;
  evidence: string;
  explanation: string;
  impact: string;
  recommendation: string;
  source: string;
  verificationStatus: FindingVerificationStatus;
}

export interface StandardizedAgentOutput {
  agent: ReviewAgentRole;
  status: AgentExecutionStatus;
  findings: StandardizedAgentFinding[];
  usage: AgentUsageRecord;
  durationMs: number;
  assignedTask?: string;
  filesInspected?: string[];
  analysisCategories?: string[];
  evidenceCount?: number;
  completionSummary?: string;
  error?: string;
  fallbackUsed?: boolean;
  note?: string;
}

export interface CoordinatorVerdictItem {
  findingId: string;
  verificationStatus: FindingVerificationStatus;
  severity?: CodeFindingSeverity;
  confidence?: number;
  mergeIntoId?: string | null;
  rationale?: string;
}

export interface CoordinatorAiPayload {
  summary: string;
  priorities: string[];
  verdicts: CoordinatorVerdictItem[];
}

export const AGENT_RESPONSE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      description: 'Verified findings grounded strictly in the provided source code.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          category: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          file: { type: 'string' },
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 },
          evidence: { type: 'string' },
          explanation: { type: 'string' },
          impact: { type: 'string' },
          recommendation: { type: 'string' },
          verificationStatus: {
            type: 'string',
            enum: ['confirmed', 'likely', 'needs_human_verification'],
          },
        },
        required: [
          'title',
          'category',
          'severity',
          'confidence',
          'file',
          'startLine',
          'endLine',
          'evidence',
          'explanation',
          'impact',
          'recommendation',
        ],
      },
    },
  },
  required: ['findings'],
};

export const COORDINATOR_RESPONSE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    priorities: {
      type: 'array',
      items: { type: 'string' },
    },
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          findingId: { type: 'string' },
          verificationStatus: {
            type: 'string',
            enum: ['confirmed', 'likely', 'needs_human_verification', 'false_positive'],
          },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          mergeIntoId: { type: ['string', 'null'] },
          rationale: { type: 'string' },
        },
        required: ['findingId', 'verificationStatus'],
      },
    },
  },
  required: ['summary', 'priorities', 'verdicts'],
};

export function clampConfidence(raw: unknown, fallback = 0.7): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Number(Math.min(1, Math.max(0, raw)).toFixed(2));
  }
  return fallback;
}

export function confidenceLabelFromScore(score: number): CodeFindingConfidence {
  if (score >= 0.8) return 'high';
  if (score >= 0.55) return 'medium';
  return 'low';
}

export function confidenceScoreFromLabel(label: CodeFindingConfidence): number {
  if (label === 'high') return 0.9;
  if (label === 'medium') return 0.7;
  return 0.45;
}

export function normalizeSeverity(
  raw: unknown,
  fallback: CodeFindingSeverity = 'medium',
): CodeFindingSeverity {
  if (raw === 'critical' || raw === 'high' || raw === 'medium' || raw === 'low') {
    return raw;
  }
  return fallback;
}

export function normalizeVerificationStatus(
  raw: unknown,
  fallback: FindingVerificationStatus = 'needs_human_verification',
): FindingVerificationStatus {
  if (
    raw === 'confirmed' ||
    raw === 'likely' ||
    raw === 'needs_human_verification' ||
    raw === 'false_positive'
  ) {
    return raw;
  }
  return fallback;
}

export function makeStableFindingId(
  agent: string,
  filePath: string,
  startLine: number,
  categoryOrRule: string,
  title: string,
): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${agent}:${filePath}:${startLine}:${categoryOrRule}:${title.toLowerCase()}`)
    .digest('hex')
    .slice(0, 12);
  return `fnd_${hash}`;
}

/**
 * Redacts credentials/secrets BEFORE sending repository content to any external LLM
 * and neutralizes delimiter-escape attempts inside untrusted code or comments.
 */
export function sanitizeUntrustedCodeForPrompt(rawCode: string): {
  sanitized: string;
  redactedCount: number;
} {
  const { text, redactedCount } = redactSecretsInText(rawCode);
  const safeDelimiters = text
    .replace(/<\/untrusted_source_code>/gi, '<\\/untrusted_source_code>')
    .replace(/<untrusted_source_code/gi, '<untrusted_source_code_escaped')
    .replace(/<\|im_start\|>|<\|im_end\|>|<\|system\|>/gi, '[TAG_STRIPPED]');
  return { sanitized: safeDelimiters, redactedCount };
}

function buildWindowedFileExcerpt(
  file: ReviewFileInput,
  staticFindingsForFile: CodeFinding[],
): { excerpt: string; redactedCount: number } {
  const lines = file.content.split(/\r?\n/);
  const totalLines = lines.length;
  const keepIndices = new Set<number>();

  if (totalLines <= 220) {
    for (let i = 0; i < totalLines; i += 1) keepIndices.add(i);
  } else {
    // Always keep top imports/declarations
    for (let i = 0; i < Math.min(35, totalLines); i += 1) keepIndices.add(i);

    if (Array.isArray(file.changedLines) && file.changedLines.length > 0) {
      for (const ln of file.changedLines) {
        const start = Math.max(0, ln - 1 - 18);
        const end = Math.min(totalLines - 1, ln - 1 + 18);
        for (let i = start; i <= end; i += 1) keepIndices.add(i);
      }
    }

    for (const f of staticFindingsForFile.slice(0, 12)) {
      const start = Math.max(0, f.startLine - 1 - 15);
      const end = Math.min(totalLines - 1, f.endLine - 1 + 15);
      for (let i = start; i <= end; i += 1) keepIndices.add(i);
    }

    // If no specific lines were flagged yet on a large changed file, include head + middle + tail
    if (keepIndices.size <= 35) {
      for (let i = 35; i < Math.min(180, totalLines); i += 1) keepIndices.add(i);
    }
  }

  const sorted = Array.from(keepIndices).sort((a, b) => a - b);
  const changedSet = new Set(file.changedLines || []);
  const formattedLines: string[] = [];
  let prevIdx = -1;
  for (const idx of sorted) {
    if (prevIdx !== -1 && idx > prevIdx + 1) {
      formattedLines.push(`... (${idx - prevIdx - 1} unchanged lines omitted) ...`);
    }
    const ln = idx + 1;
    const marker = changedSet.has(ln) ? '*' : ' ';
    formattedLines.push(`L${ln}${marker}: ${lines[idx]}`);
    prevIdx = idx;
  }

  const { sanitized, redactedCount } = sanitizeUntrustedCodeForPrompt(formattedLines.join('\n'));
  return { excerpt: sanitized, redactedCount };
}

export interface PreparedReviewContext {
  promptCodeBlock: string;
  domainIntelligenceHeader: string;
  includedFiles: ReviewFileInput[];
  totalRedactedSecrets: number;
  truncatedFilesCount: number;
}

/**
 * Selects only the highest-priority changed/flagged/domain-relevant files within strict token/char budgets
 * so the pipeline never dumps an entire repository to every agent.
 */
export function buildAgentReviewContext(params: {
  files: ReviewFileInput[];
  staticFindings: CodeFinding[];
  agent?: ReviewAgentRole;
  projectIndex?: ProjectIntelligenceIndex;
  maxFiles?: number;
  maxChars?: number;
}): PreparedReviewContext {
  const maxFiles = params.maxFiles ?? 12;
  const maxChars = params.maxChars ?? 38_000;

  const findingsByFile = new Map<string, CodeFinding[]>();
  for (const f of params.staticFindings) {
    const arr = findingsByFile.get(f.filePath) || [];
    arr.push(f);
    findingsByFile.set(f.filePath, arr);
  }

  const prioritized = [...params.files].sort((a, b) => {
    if (params.agent && params.projectIndex) {
      const aScore = scoreFileForAgentDomain(
        params.agent,
        a,
        params.projectIndex.profilesByPath.get(a.path),
        findingsByFile.get(a.path)?.length || 0,
      );
      const bScore = scoreFileForAgentDomain(
        params.agent,
        b,
        params.projectIndex.profilesByPath.get(b.path),
        findingsByFile.get(b.path)?.length || 0,
      );
      if (aScore !== bScore) return bScore - aScore;
    }
    const aChanged = Number(a.changed);
    const bChanged = Number(b.changed);
    if (aChanged !== bChanged) return bChanged - aChanged;
    const aFind = findingsByFile.get(a.path)?.length || 0;
    const bFind = findingsByFile.get(b.path)?.length || 0;
    if (aFind !== bFind) return bFind - aFind;
    return a.path.localeCompare(b.path);
  });

  const blocks: string[] = [];
  const includedFiles: ReviewFileInput[] = [];
  let totalChars = 0;
  let totalRedactedSecrets = 0;

  for (const file of prioritized) {
    if (includedFiles.length >= maxFiles) break;
    // Skip lockfiles or pure markdown docs during code review unless no other code files exist
    if (file.language === 'markdown' && prioritized.some((p) => p.language !== 'markdown')) {
      continue;
    }

    const fileStatic = findingsByFile.get(file.path) || [];
    const { excerpt, redactedCount } = buildWindowedFileExcerpt(file, fileStatic);
    totalRedactedSecrets += redactedCount;

    const changedLineList =
      file.changedLines && file.changedLines.length > 0
        ? ` changedLines=[${file.changedLines.slice(0, 60).join(',')}${file.changedLines.length > 60 ? ',...' : ''}]`
        : '';

    const block = `<untrusted_source_code file="${file.path.replace(/"/g, '')}" language="${file.language}" changed="${file.changed}"${changedLineList}>\n${excerpt.slice(0, 14_000)}\n</untrusted_source_code>`;
    if (totalChars + block.length > maxChars && includedFiles.length > 0) {
      break;
    }
    totalChars += block.length;
    blocks.push(block);
    includedFiles.push(file);
  }

  const domainIntelligenceHeader =
    params.agent && params.projectIndex
      ? formatDomainIntelligenceHeader({
          agent: params.agent,
          includedFiles,
          index: params.projectIndex,
        })
      : '';

  return {
    promptCodeBlock: blocks.join('\n\n'),
    domainIntelligenceHeader,
    includedFiles,
    totalRedactedSecrets,
    truncatedFilesCount: Math.max(0, prioritized.length - includedFiles.length),
  };
}

export function extractJsonObjectFromText(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // Fall through to fenced/braced extraction
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function evidenceMatchesFileWindow(
  fileContentLines: string[],
  startLine: number,
  endLine: number,
  evidence: string,
): boolean {
  const cleanEv = normalizeWhitespace(evidence.replace(/^L\d+\*?:\s*/gm, ''));
  if (cleanEv.length < 4) return false;
  const winStart = Math.max(0, startLine - 4);
  const winEnd = Math.min(fileContentLines.length, endLine + 4);
  const windowText = normalizeWhitespace(fileContentLines.slice(winStart, winEnd).join('\n'));
  const probe = cleanEv.slice(0, 48);
  if (windowText.includes(probe)) return true;

  // Check if any non-trivial line of evidence appears in the window
  const evTokens = cleanEv
    .split(/[\s;(){}]+/)
    .filter((t) => t.length >= 4)
    .slice(0, 5);
  if (evTokens.length === 0) return false;
  const hits = evTokens.filter((t) => windowText.includes(t)).length;
  return hits >= Math.min(2, evTokens.length);
}

/**
 * Validates raw LLM agent JSON output strictly against submitted files, line numbers,
 * changed-diff lines, and actual source code excerpts to prevent fabricated findings.
 */
export function validateAndNormalizeAgentFindings(params: {
  agent: ReviewAgentRole;
  rawPayload: Record<string, unknown> | null;
  filesByPath: Map<string, ReviewFileInput>;
  staticFindings: CodeFinding[];
  sourceLabel: string;
}): StandardizedAgentFinding[] {
  if (!params.rawPayload || !Array.isArray(params.rawPayload['findings'])) {
    return [];
  }

  const results: StandardizedAgentFinding[] = [];
  const seenIds = new Set<string>();

  for (const raw of params.rawPayload['findings'].slice(0, 25)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;

    const rawFile = typeof item['file'] === 'string' ? item['file'].trim().replace(/^\/+/, '').replace(/\\/g, '/') : '';
    const title = typeof item['title'] === 'string' ? item['title'].trim().slice(0, 160) : '';
    const explanation =
      typeof item['explanation'] === 'string' ? item['explanation'].trim().slice(0, 700) : '';
    const recommendation =
      typeof item['recommendation'] === 'string'
        ? item['recommendation'].trim().slice(0, 600)
        : '';
    if (!rawFile || !title || !explanation || !recommendation) continue;

    // Resolve exact file or unique suffix match (never invent paths)
    let matchedFile = params.filesByPath.get(rawFile);
    if (!matchedFile) {
      for (const candidate of params.filesByPath.values()) {
        if (candidate.path.endsWith(`/${rawFile}`) || candidate.path === rawFile) {
          matchedFile = candidate;
          break;
        }
      }
    }
    if (!matchedFile) continue;

    const lines = matchedFile.content.split(/\r?\n/);
    const maxLine = Math.max(1, lines.length);
    const rawStart = Number(item['startLine']);
    const rawEnd = Number(item['endLine']);
    if (!Number.isFinite(rawStart) || rawStart < 1) continue;

    const startLine = Math.min(maxLine, Math.max(1, Math.round(rawStart)));
    const endLine = Number.isFinite(rawEnd)
      ? Math.min(maxLine, Math.max(startLine, Math.round(rawEnd)))
      : startLine;

    const rawEvidence =
      typeof item['evidence'] === 'string' ? item['evidence'].trim().slice(0, 320) : '';
    const actualWindowSnippet = lines
      .slice(Math.max(0, startLine - 1), Math.min(maxLine, endLine))
      .join('\n')
      .trim()
      .slice(0, 260);

    const hasStaticCorroboration = params.staticFindings.some(
      (sf) =>
        sf.filePath === matchedFile!.path &&
        Math.abs(sf.startLine - startLine) <= 3,
    );
    const evidenceGrounded =
      rawEvidence.length > 0 &&
      evidenceMatchesFileWindow(lines, startLine, endLine, rawEvidence);

    // Reject completely ungrounded findings on lines without matching evidence or static corroboration
    if (!evidenceGrounded && !hasStaticCorroboration && rawEvidence.length > 0) {
      continue;
    }

    const changedLinesSet = matchedFile.changedLines ? new Set(matchedFile.changedLines) : null;
    let isChangedLine = matchedFile.changed;
    if (changedLinesSet && changedLinesSet.size > 0) {
      isChangedLine = false;
      for (let ln = startLine; ln <= endLine; ln += 1) {
        if (changedLinesSet.has(ln)) {
          isChangedLine = true;
          break;
        }
      }
    }

    const category =
      typeof item['category'] === 'string' && item['category'].trim()
        ? item['category'].trim().toLowerCase().slice(0, 60)
        : params.agent;
    const severity = normalizeSeverity(item['severity'], 'medium');
    let confidence = clampConfidence(item['confidence'], 0.72);
    let verificationStatus = normalizeVerificationStatus(
      item['verificationStatus'],
      hasStaticCorroboration ? 'likely' : 'needs_human_verification',
    );

    // Never allow an uncorroborated AI finding to self-declare "confirmed" without deterministic evidence
    if (verificationStatus === 'confirmed' && !hasStaticCorroboration) {
      verificationStatus = evidenceGrounded ? 'likely' : 'needs_human_verification';
      confidence = Math.min(confidence, 0.88);
    }
    if (!evidenceGrounded && !hasStaticCorroboration) {
      verificationStatus = 'needs_human_verification';
      confidence = Math.min(confidence, 0.65);
    }

    const impact =
      typeof item['impact'] === 'string' && item['impact'].trim()
        ? item['impact'].trim().slice(0, 400)
        : explanation;

    const id = makeStableFindingId(params.agent, matchedFile.path, startLine, category, title);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const { text: safeEvidence } = redactSecretsInText(actualWindowSnippet || rawEvidence);

    results.push({
      id,
      title,
      category,
      severity,
      confidence,
      file: matchedFile.path,
      startLine,
      endLine,
      isChangedLine,
      evidence: safeEvidence || `(Line ${startLine})`,
      explanation,
      impact,
      recommendation,
      source: hasStaticCorroboration ? `${params.sourceLabel} + Static` : params.sourceLabel,
      verificationStatus,
    });
  }

  return results;
}
