import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';

export type AiWorkspaceMode = 'general' | 'code' | 'writing' | 'analyze';
export type AiSpeedMode = 'fast' | 'deep';

export interface AiProcessStep {
  id: string;
  label: string;
  detail?: string;
  status: 'running' | 'done';
  durationMs?: number;
}

export interface AiEngineStatus {
  configured: boolean;
  provider: string;
  model: string;
  problemStatementLoaded: boolean;
  message: string;
}

export interface AiAttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  content: string;
}

export interface AiHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ProjectContextInput {
  name: string;
  description: string;
  notes: string;
}

export type AiStreamEvent =
  | { type: 'step'; step: AiProcessStep }
  | { type: 'thought'; text: string }
  | { type: 'delta'; text: string };

export class AiServiceError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
    this.code = code;
  }
}

export const PRISM_AI_MODEL = 'gemini-3.5-flash-lite';

const MODE_INSTRUCTIONS: Record<AiWorkspaceMode, string> = {
  general:
    'You are PRISM AI, a principal software architect, security engineer, and AI developer assistant. You understand general programming questions, repository architectures, Git commits, pull requests, unified diffs, security vulnerabilities, performance bottlenecks, code quality, and debugging. Give direct, evidence-based answers referencing exact file paths and lines when repository context is provided.',
  code:
    'You are PRISM AI in Code & Architecture mode. Provide production-ready fixes, security remediations, performance optimizations, and clear explanations referencing exact files, symbols, and line numbers from attached repositories, PRs, or diffs.',
  writing:
    'You are PRISM AI in Writing mode. Produce crisp, natural, audience-appropriate technical documentation, PR summaries, or edits with strong clarity and flow.',
  analyze:
    'You are PRISM AI in Deep Analysis mode. Audit codebases, pull requests, unified diffs, and logs thoroughly for bugs, security risks, performance bottlenecks, and architectural trade-offs with concrete evidence.',
};

const VOICE_ADDENDUM =
  '\n\nVoice conversation mode is active: reply naturally, warmly, and concisely in 2 to 4 crisp spoken sentences unless the user explicitly asks for a long explanation. Avoid markdown tables, raw URLs, or code fences unless requested.';

// Reuse a single SDK client per API key to avoid per-request instantiation overhead
let cachedClient: { apiKey: string; ai: GoogleGenAI } | null = null;

export function getConfiguredApiKey(): string | null {
  const key = (process.env['GEMINI_API_KEY'] || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return key;
}

export function getGenAiClient(): GoogleGenAI {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    throw new AiServiceError(
      'AI responses require GEMINI_API_KEY in your server environment variables.',
      422,
      'MISSING_API_KEY',
    );
  }
  if (!cachedClient || cachedClient.apiKey !== apiKey) {
    cachedClient = {
      apiKey,
      ai: new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      }),
    };
  }
  return cachedClient.ai;
}

export function getAiEngineStatus(): AiEngineStatus {
  const configured = Boolean(getConfiguredApiKey());
  return {
    configured,
    provider: 'Google Gemini',
    model: PRISM_AI_MODEL,
    problemStatementLoaded: true,
    message: configured
      ? `Connected to ${PRISM_AI_MODEL}`
      : 'GEMINI_API_KEY is not configured on the server yet.',
  };
}

export function isValidWorkspaceMode(value: unknown): value is AiWorkspaceMode {
  return value === 'general' || value === 'code' || value === 'writing' || value === 'analyze';
}

export function isValidSpeedMode(value: unknown): value is AiSpeedMode {
  return value === 'fast' || value === 'deep';
}

function buildSystemInstruction(
  mode: AiWorkspaceMode,
  projectContext?: ProjectContextInput | null,
  voiceMode?: boolean,
): string {
  const base = (MODE_INSTRUCTIONS[mode] || MODE_INSTRUCTIONS.general) + (voiceMode ? VOICE_ADDENDUM : '');
  if (!projectContext) return base;

  const lines = [
    base,
    '',
    'Active user project context:',
    `Project Name: ${projectContext.name}`,
  ];
  if (projectContext.description.trim()) {
    lines.push(`Description: ${projectContext.description.trim().slice(0, 600)}`);
  }
  if (projectContext.notes.trim()) {
    lines.push(`Notes:\n${projectContext.notes.trim().slice(0, 3000)}`);
  }
  return lines.join('\n');
}

function formatCurrentPromptWithAttachments(
  prompt: string,
  attachments: AiAttachmentInput[],
): string {
  if (!attachments.length) return prompt;
  const blocks = attachments.map((file, idx) => {
    const safeName = file.name.replace(/[\r\n`]/g, '').slice(0, 120) || `attachment-${idx + 1}.txt`;
    return `--- Attached File ${idx + 1}: ${safeName} ---\n${file.content}\n--- End of ${safeName} ---`;
  });
  return `${prompt}\n\n${blocks.join('\n\n')}`;
}

function buildContents(
  history: AiHistoryTurn[],
  prompt: string,
  attachments: AiAttachmentInput[],
) {
  const recentHistory = history.slice(-14).map((turn) => ({
    role: turn.role === 'assistant' ? ('model' as const) : ('user' as const),
    parts: [{ text: turn.content }],
  }));

  const currentUserText = formatCurrentPromptWithAttachments(prompt, attachments);
  return [
    ...recentHistory,
    {
      role: 'user' as const,
      parts: [{ text: currentUserText }],
    },
  ];
}

function mapProviderError(err: unknown): AiServiceError {
  if (err instanceof AiServiceError) return err;

  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('api key') ||
    lower.includes('permission denied') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return new AiServiceError(
      'The configured GEMINI_API_KEY was rejected by the AI provider. Verify the key in your environment settings.',
      422,
      'API_KEY_INVALID',
    );
  }
  if (
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted')
  ) {
    return new AiServiceError(
      'AI request limit reached briefly. Please wait a moment and try again.',
      429,
      'RATE_LIMITED',
    );
  }

  console.error('PRISM AI generation error:', err);
  return new AiServiceError(
    'PRISM AI could not complete that request right now. Please try again shortly.',
    500,
    'AI_UPSTREAM_ERROR',
  );
}

/**
 * Low-latency non-streaming reply (uses ThinkingLevel.LOW by default).
 */
export async function generatePrismReply(params: {
  prompt: string;
  mode: AiWorkspaceMode;
  speed?: AiSpeedMode;
  history: AiHistoryTurn[];
  attachments: AiAttachmentInput[];
  projectContext?: ProjectContextInput | null;
}): Promise<{ text: string; model: string; durationMs: number }> {
  const ai = getGenAiClient();
  const startedAt = Date.now();
  const speed = params.speed ?? 'fast';
  const contents = buildContents(params.history, params.prompt, params.attachments);

  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents,
      config: {
        systemInstruction: buildSystemInstruction(params.mode, params.projectContext),
        ...(speed === 'deep'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
          : {}),
      },
    });

    const text = (response.text || '').trim();
    if (!text) {
      throw new AiServiceError(
        'PRISM AI did not return a text response for that prompt. Please rephrase and try again.',
        500,
        'EMPTY_RESPONSE',
      );
    }

    return {
      text,
      model: PRISM_AI_MODEL,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    throw mapProviderError(err);
  }
}

/**
 * Ultra-fast token-by-token streaming reply with real server process step telemetry
 * and optional Deep Reasoning thought stream.
 */
export async function streamPrismReply(params: {
  prompt: string;
  mode: AiWorkspaceMode;
  speed?: AiSpeedMode;
  voiceMode?: boolean;
  history: AiHistoryTurn[];
  attachments: AiAttachmentInput[];
  projectContext?: ProjectContextInput | null;
  signal?: AbortSignal;
  onEvent: (event: AiStreamEvent) => void;
}): Promise<{
  text: string;
  thoughts: string;
  model: string;
  processSteps: AiProcessStep[];
  durationMs: number;
  aborted: boolean;
}> {
  const ai = getGenAiClient();
  const startedAt = Date.now();
  const speed = params.speed ?? 'fast';
  const steps: AiProcessStep[] = [];

  const emitStep = (step: AiProcessStep) => {
    const existingIdx = steps.findIndex((s) => s.id === step.id);
    if (existingIdx >= 0) {
      steps[existingIdx] = step;
    } else {
      steps.push(step);
    }
    params.onEvent({ type: 'step', step });
  };

  // Step 1: Real context & request preparation
  const prepStart = Date.now();
  const modeLabel =
    params.mode === 'code'
      ? 'Code mode'
      : params.mode === 'writing'
        ? 'Writing mode'
        : params.mode === 'analyze'
          ? 'Analyze mode'
          : params.voiceMode
            ? 'Voice conversation'
            : 'General assistant';

  const contextParts: string[] = [modeLabel];
  if (params.history.length > 0) {
    const turns = Math.min(params.history.length, 14);
    contextParts.push(`${turns} prior ${turns === 1 ? 'message' : 'messages'}`);
  }
  if (params.projectContext) {
    contextParts.push(`Project: ${params.projectContext.name}`);
  }
  if (params.attachments.length > 0) {
    contextParts.push(
      `${params.attachments.length} ${params.attachments.length === 1 ? 'file' : 'files'}`,
    );
  }

  const contents = buildContents(params.history, params.prompt, params.attachments);
  const systemInstruction = buildSystemInstruction(
    params.mode,
    params.projectContext,
    params.voiceMode,
  );

  emitStep({
    id: 'prepare',
    label: 'Prepared prompt & context',
    detail: contextParts.join(' · '),
    status: 'done',
    durationMs: Math.max(1, Date.now() - prepStart),
  });

  // Step 2: Reasoning / Connection to Gemini stream
  const thinkStart = Date.now();
  const isDeep = speed === 'deep';
  emitStep({
    id: 'reason',
    label: isDeep ? 'Reasoning deeply with Gemini' : 'Analyzing with Gemini Fast',
    detail: isDeep ? 'Balanced thinking depth' : 'Low-latency instant path',
    status: 'running',
  });

  let fullText = '';
  let fullThoughts = '';
  let firstTextReceived = false;
  let streamStart = 0;
  let aborted = false;

  try {
    const stream = await ai.models.generateContentStream({
      model: PRISM_AI_MODEL,
      contents,
      config: {
        systemInstruction,
        ...(isDeep
          ? {
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.MEDIUM,
                includeThoughts: true,
              },
            }
          : {}),
        ...(params.signal ? { abortSignal: params.signal } : {}),
      },
    });

    for await (const chunk of stream) {
      if (params.signal?.aborted) {
        aborted = true;
        break;
      }

      // Extract any native model thought parts and visible text parts
      const parts = chunk.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts) && parts.length > 0) {
        for (const part of parts) {
          const partText = typeof part.text === 'string' ? part.text : '';
          if (!partText) continue;

          if (part.thought) {
            fullThoughts += partText;
            params.onEvent({ type: 'thought', text: partText });
          } else {
            if (!firstTextReceived) {
              firstTextReceived = true;
              streamStart = Date.now();
              emitStep({
                id: 'reason',
                label: isDeep ? 'Reasoned through prompt' : 'Analyzed prompt',
                detail: isDeep ? 'Deep reasoning ready' : 'Fast path ready',
                status: 'done',
                durationMs: Date.now() - thinkStart,
              });
              emitStep({
                id: 'generate',
                label: 'Streaming response',
                status: 'running',
              });
            }
            fullText += partText;
            params.onEvent({ type: 'delta', text: partText });
          }
        }
      } else if (typeof chunk.text === 'string' && chunk.text.length > 0) {
        if (!firstTextReceived) {
          firstTextReceived = true;
          streamStart = Date.now();
          emitStep({
            id: 'reason',
            label: isDeep ? 'Reasoned through prompt' : 'Analyzed prompt',
            detail: isDeep ? 'Deep reasoning ready' : 'Fast path ready',
            status: 'done',
            durationMs: Date.now() - thinkStart,
          });
          emitStep({
            id: 'generate',
            label: 'Streaming response',
            status: 'running',
          });
        }
        fullText += chunk.text;
        params.onEvent({ type: 'delta', text: chunk.text });
      }
    }

    const totalMs = Date.now() - startedAt;

    if (!firstTextReceived) {
      emitStep({
        id: 'reason',
        label: isDeep ? 'Reasoned through prompt' : 'Analyzed prompt',
        status: 'done',
        durationMs: Date.now() - thinkStart,
      });
    } else {
      emitStep({
        id: 'generate',
        label: aborted ? 'Response stopped early' : 'Generated response',
        detail: `${Math.max(1, fullText.trim().split(/\s+/).length)} words`,
        status: 'done',
        durationMs: Math.max(1, Date.now() - streamStart),
      });
    }

    const trimmedText = fullText.trim();
    if (!trimmedText && !aborted) {
      throw new AiServiceError(
        'PRISM AI did not return a text response for that prompt. Please rephrase and try again.',
        500,
        'EMPTY_RESPONSE',
      );
    }

    return {
      text: trimmedText,
      thoughts: fullThoughts.trim(),
      model: PRISM_AI_MODEL,
      processSteps: steps,
      durationMs: totalMs,
      aborted,
    };
  } catch (err) {
    if (params.signal?.aborted) {
      const totalMs = Date.now() - startedAt;
      if (firstTextReceived) {
        emitStep({
          id: 'generate',
          label: 'Response stopped',
          status: 'done',
          durationMs: Math.max(1, Date.now() - streamStart),
        });
      }
      return {
        text: fullText.trim(),
        thoughts: fullThoughts.trim(),
        model: PRISM_AI_MODEL,
        processSteps: steps,
        durationMs: totalMs,
        aborted: true,
      };
    }
    throw mapProviderError(err);
  }
}

/**
 * Runs a structured JSON Gemini call for specialized code-review agents.
 */
export async function generateStructuredAiJson<T>(params: {
  systemInstruction: string;
  prompt: string;
  responseSchema: Schema;
}): Promise<T> {
  const ai = getGenAiClient();
  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: params.responseSchema,
        temperature: 0.15,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
      },
    });
    const raw = (response.text || '').trim();
    if (!raw) {
      throw new AiServiceError('Empty structured AI output.', 500, 'EMPTY_RESPONSE');
    }
    return JSON.parse(raw) as T;
  } catch (err) {
    throw mapProviderError(err);
  }
}

/**
 * Explains a single validated finding and proposes a clean patch using Gemini.
 */
export async function explainReviewFindingWithAi(params: {
  filePath: string;
  lineStart: number;
  lineEnd: number;
  title: string;
  evidence: string;
  explanation: string;
  suggestedFix: string;
  fileSnippet: string;
  reviewerQuestion?: string;
}): Promise<string> {
  const ai = getGenAiClient();
  const prompt = [
    `Finding: ${params.title}`,
    `Location: ${params.filePath} lines ${params.lineStart}-${params.lineEnd}`,
    `Current summary: ${params.explanation}`,
    `Current fix hint: ${params.suggestedFix}`,
    params.reviewerQuestion ? `Reviewer question: ${params.reviewerQuestion}` : '',
    '',
    'Relevant code context:',
    '```',
    params.fileSnippet.slice(0, 6000),
    '```',
    '',
    'Provide a concise engineering explanation of why this issue matters, edge cases, and a concrete corrected code snippet.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are PRISM AI Principal Reviewer. Explain code findings clearly using verified context only, and provide an actionable minimal fix.',
        temperature: 0.25,
      },
    });
    const text = (response.text || '').trim();
    if (!text) {
      throw new AiServiceError('AI did not generate an explanation.', 500, 'EMPTY_RESPONSE');
    }
    return text;
  } catch (err) {
    throw mapProviderError(err);
  }
}
