import {
  AiAttachmentInput,
  AiHistoryTurn,
  AiServiceError,
  AiSpeedMode,
  AiWorkspaceMode,
  ProjectContextInput,
  createAiRequestId,
  logAiDiagnostic,
} from './aiService.ts';
import {
  MANAGED_PROVIDERS,
  ManagedProviderId,
  recordProviderRuntimeOutcome,
  resolveProviderRuntimeConfig,
} from './aiProviderRegistry.ts';
import {
  recordInternalAiRequest,
  recordInternalFallbackEvent,
} from './agentDiagnosticsStore.ts';

export type ChatProviderChoice = 'auto' | ManagedProviderId;

export interface FallbackChatResult {
  text: string;
  thoughts?: string;
  providerId: ManagedProviderId;
  providerLabel: string;
  badgeText: string;
  model: string;
  durationMs: number;
  tokensUsed: number;
  switchedFromProvider: ManagedProviderId | null;
  fallbackEvents: string[];
  requestId: string;
}

const IS_VERCEL_SERVERLESS = process.env['VERCEL'] === '1';
const TOTAL_CHAIN_BUDGET_MS = IS_VERCEL_SERVERLESS ? 48_000 : 90_000;
const SINGLE_PROVIDER_TIMEOUT_MS = IS_VERCEL_SERVERLESS ? 18_000 : 30_000;

const MODE_SYSTEM_INSTRUCTIONS: Record<AiWorkspaceMode, string> = {
  general:
    'You are PRISM AI, a crisp, helpful AI assistant inside PRISM AI Studio. Answer directly and accurately in Markdown.',
  code:
    'You are PRISM AI in Code Review & Engineering mode. Give exact, production-safe code fixes and concise explanations using labeled Markdown code fences.',
  writing:
    'You are PRISM AI in Writing mode. Write crisp, clear, natural prose with strong structure.',
  analyze:
    'You are PRISM AI in Analyze mode. Break down complex problems, codebases, and comparisons cleanly with concrete insights.',
};

function buildPromptWithAttachments(params: {
  prompt: string;
  attachments?: AiAttachmentInput[];
  projectContext?: ProjectContextInput | null;
}): string {
  const parts: string[] = [];
  if (params.projectContext) {
    parts.push(
      `[Workspace Context: ${params.projectContext.name}]\n${params.projectContext.description}\n${params.projectContext.notes}`.trim(),
    );
  }
  if (params.attachments && params.attachments.length > 0) {
    for (const att of params.attachments.slice(0, 4)) {
      parts.push(`[Attached file: ${att.name}]\n${att.content.slice(0, 14_000)}`);
    }
  }
  parts.push(params.prompt);
  return parts.join('\n\n');
}

function buildChainOrder(preferred?: ChatProviderChoice): ManagedProviderId[] {
  const defaultOrder: ManagedProviderId[] = [
    'gemini',
    'groq',
    'sambanova',
    'openrouter',
    'mistral',
    'cloudflare',
    'nvidia',
  ];
  if (!preferred || preferred === 'auto') {
    return defaultOrder;
  }
  return [preferred, ...defaultOrder.filter((id) => id !== preferred)];
}

async function callSingleProvider(params: {
  providerId: ManagedProviderId;
  systemPrompt: string;
  userPrompt: string;
  history: AiHistoryTurn[];
  speed?: AiSpeedMode;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<{ text: string; model: string; tokensUsed: number; durationMs: number }> {
  const runtime = await resolveProviderRuntimeConfig(params.providerId);
  if (!runtime.enabled) {
    throw new AiServiceError(
      `${runtime.config.name} is disabled by administrator.`,
      503,
      'PROVIDER_DISABLED',
      { retryable: true },
    );
  }
  if (!runtime.apiKey) {
    throw new AiServiceError(
      `${runtime.config.envVar} is not configured.`,
      422,
      'MISSING_API_KEY',
      { retryable: true },
    );
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(params.signal?.reason);
  if (params.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  params.signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(`${runtime.config.name} timeout`)), params.timeoutMs);
  timer.unref?.();

  try {
    if (params.providerId === 'gemini') {
      const { GoogleGenAI } = await import('@google/genai');
      const ai = new GoogleGenAI({
        apiKey: runtime.apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const contents = [
        ...params.history.slice(-16).map((h) => ({
          role: h.role === 'assistant' ? ('model' as const) : ('user' as const),
          parts: [{ text: h.content.slice(0, 8000) }],
        })),
        { role: 'user' as const, parts: [{ text: params.userPrompt }] },
      ];

      const response = await ai.models.generateContent({
        model: runtime.model,
        contents,
        config: {
          systemInstruction: params.systemPrompt,
          abortSignal: controller.signal,
        },
      });

      const text = (response.text || '').trim();
      if (!text) {
        throw new AiServiceError('Gemini returned an empty response.', 502, 'EMPTY_RESPONSE', {
          retryable: true,
        });
      }
      const usage = response.usageMetadata;
      const tokensUsed =
        (usage?.totalTokenCount as number | undefined) ||
        Math.ceil((params.userPrompt.length + text.length) / 4);
      const durationMs = Date.now() - startedAt;
      recordProviderRuntimeOutcome('gemini', { ok: true, latencyMs: durationMs });
      return { text, model: runtime.model, tokensUsed, durationMs };
    }

    if (params.providerId === 'cloudflare') {
      const accountId = runtime.accountId;
      if (!accountId) {
        throw new AiServiceError('CLOUDFLARE_ACCOUNT_ID is not configured.', 422, 'MISSING_API_KEY', {
          retryable: true,
        });
      }
      const messages = [
        { role: 'system', content: params.systemPrompt },
        ...params.history.slice(-10).map((m) => ({
          role: m.role,
          content: m.content.slice(0, 4500),
        })),
        { role: 'user', content: params.userPrompt },
      ];
      const cfResp = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${runtime.model}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${runtime.apiKey}`,
          },
          body: JSON.stringify({ messages }),
        },
      );
      const durationMs = Date.now() - startedAt;
      if (!cfResp.ok) {
        const errText = await cfResp.text().catch(() => '');
        const cleanErr = `${runtime.config.name} HTTP ${cfResp.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`;
        recordProviderRuntimeOutcome('cloudflare', { ok: false, latencyMs: durationMs, error: cleanErr });
        throw new AiServiceError(cleanErr, cfResp.status, `UPSTREAM_${cfResp.status}`, { retryable: true });
      }
      const cfJson = (await cfResp.json()) as { success?: boolean; result?: { response?: string } };
      const text = (cfJson.result?.response || '').trim();
      if (!text) {
        recordProviderRuntimeOutcome('cloudflare', { ok: false, latencyMs: durationMs, error: 'Empty response' });
        throw new AiServiceError('Cloudflare Workers AI returned an empty response.', 502, 'EMPTY_RESPONSE', {
          retryable: true,
        });
      }
      const tokensUsed = Math.ceil((params.userPrompt.length + text.length) / 4);
      recordProviderRuntimeOutcome('cloudflare', { ok: true, latencyMs: durationMs });
      return { text, model: runtime.model, tokensUsed, durationMs };
    }

    const endpoint = runtime.config.endpoint!;
    const messages = [
      { role: 'system', content: params.systemPrompt },
      ...params.history.slice(-12).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 6000),
      })),
      { role: 'user', content: params.userPrompt },
    ];

    const resp = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtime.apiKey}`,
        ...(params.providerId === 'openrouter' ? { 'X-Title': 'PRISM AI Studio' } : {}),
      },
      body: JSON.stringify({
        model: runtime.model,
        messages,
        temperature: params.speed === 'deep' ? 0.25 : 0.4,
        max_tokens: 2048,
      }),
    });

    const durationMs = Date.now() - startedAt;
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const cleanErr = `${runtime.config.name} HTTP ${resp.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`;
      recordProviderRuntimeOutcome(params.providerId, { ok: false, latencyMs: durationMs, error: cleanErr });
      throw new AiServiceError(cleanErr, resp.status, `UPSTREAM_${resp.status}`, {
        retryable: true,
      });
    }

    const json = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { total_tokens?: number };
    };
    const text = (json.choices?.[0]?.message?.content || '').trim();
    if (!text) {
      recordProviderRuntimeOutcome(params.providerId, {
        ok: false,
        latencyMs: durationMs,
        error: 'Empty response',
      });
      throw new AiServiceError(`${runtime.config.name} returned an empty response.`, 502, 'EMPTY_RESPONSE', {
        retryable: true,
      });
    }

    const tokensUsed =
      (json.usage?.total_tokens as number | undefined) ||
      Math.ceil((params.userPrompt.length + text.length) / 4);
    recordProviderRuntimeOutcome(params.providerId, { ok: true, latencyMs: durationMs });
    return { text, model: runtime.model, tokensUsed, durationMs };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError' && params.signal?.aborted) {
      throw err;
    }
    const durationMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : `${runtime.config.name} failed`;
    if (!(err instanceof AiServiceError)) {
      recordProviderRuntimeOutcome(params.providerId, { ok: false, latencyMs: durationMs, error: msg });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onCallerAbort);
  }
}

/**
 * Executes chat prompt across the strict Gemini-Primary 7-provider silent fallback chain:
 *   1. Gemini (gemini-2.0-flash)
 *   2. Groq (llama-3.3-70b-versatile)
 *   3. SambaNova (Meta-Llama-3.1-70B-Instruct)
 *   4. OpenRouter (meta-llama/llama-3.1-8b-instruct:free)
 *   5. Mistral (mistral-small-latest)
 *   6. Cloudflare (@cf/meta/llama-3.1-8b-instruct)
 *   7. NVIDIA (meta/llama-3.1-70b-instruct)
 * Bounded to 30 seconds per provider and 90 seconds total budget.
 */
export async function executeChatWithFallbackChain(params: {
  prompt: string;
  mode?: AiWorkspaceMode;
  speed?: AiSpeedMode;
  voiceMode?: boolean;
  history?: AiHistoryTurn[];
  attachments?: AiAttachmentInput[];
  projectContext?: ProjectContextInput | null;
  preferredProvider?: ChatProviderChoice;
  skipProviders?: ManagedProviderId[];
  timeoutBudgetMs?: number;
  systemPromptOverride?: string;
  signal?: AbortSignal;
  requestId?: string;
  endpoint?: string;
  onStatus?: (message: string, activeProvider: ManagedProviderId) => void;
}): Promise<FallbackChatResult> {
  const startedAt = Date.now();
  const requestId = params.requestId || createAiRequestId();
  const endpoint = params.endpoint || '/api/ai/chat';
  const mode = params.mode || 'general';
  const skipSet = new Set<ManagedProviderId>(params.skipProviders || []);
  const order = buildChainOrder(params.preferredProvider).filter((id) => !skipSet.has(id));
  const totalBudgetMs = Math.min(TOTAL_CHAIN_BUDGET_MS, Math.max(4_000, params.timeoutBudgetMs ?? TOTAL_CHAIN_BUDGET_MS));

  const systemPrompt =
    params.systemPromptOverride ||
    `${MODE_SYSTEM_INSTRUCTIONS[mode]}${
      params.voiceMode
        ? '\n\nVoice mode active: respond concisely in 2-4 crisp natural spoken sentences without markdown tables.'
        : ''
    }`;

  const composedPrompt = buildPromptWithAttachments({
    prompt: params.prompt,
    attachments: params.attachments,
    projectContext: params.projectContext,
  });

  const fallbackEvents: string[] = [];
  let initialTarget: ManagedProviderId | null =
    skipSet.has('gemini') ? 'gemini' : null;
  let lastError: string = 'All AI providers are unavailable or unconfigured.';

  for (let i = 0; i < order.length; i += 1) {
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const elapsed = Date.now() - startedAt;
    const remainingBudget = totalBudgetMs - elapsed;
    if (remainingBudget < 1_500) {
      break;
    }

    const providerId = order[i];
    const staticCfg = MANAGED_PROVIDERS.find((p) => p.id === providerId)!;
    const runtime = await resolveProviderRuntimeConfig(providerId);

    if (!initialTarget) initialTarget = providerId;

    if (!runtime.enabled) {
      const nextId = order[i + 1];
      const msg = `${staticCfg.shortLabel} disabled${nextId ? `... switching to ${MANAGED_PROVIDERS.find((p) => p.id === nextId)?.shortLabel}...` : '.'}`;
      fallbackEvents.push(msg);
      if (nextId) params.onStatus?.(msg, nextId);
      continue;
    }

    if (!runtime.apiKey) {
      const nextId = order[i + 1];
      const msg = `${staticCfg.shortLabel} key unavailable${nextId ? `... switching to ${MANAGED_PROVIDERS.find((p) => p.id === nextId)?.shortLabel}...` : '.'}`;
      fallbackEvents.push(msg);
      if (nextId) params.onStatus?.(msg, nextId);
      continue;
    }

    try {
      const attemptTimeout = Math.min(SINGLE_PROVIDER_TIMEOUT_MS, remainingBudget);
      const res = await callSingleProvider({
        providerId,
        systemPrompt,
        userPrompt: composedPrompt,
        history: params.history || [],
        speed: params.speed,
        timeoutMs: attemptTimeout,
        signal: params.signal,
      });

      const totalDurationMs = Date.now() - startedAt;
      const switchedFromProvider =
        initialTarget && initialTarget !== providerId ? initialTarget : null;

      console.info(
        JSON.stringify({
          event: 'prism_provider_chain_success',
          requestId,
          endpoint,
          providerUsed: providerId,
          model: res.model,
          switchedFromProvider,
          durationMs: totalDurationMs,
        }),
      );

      logAiDiagnostic({
        requestId,
        timestamp: new Date().toISOString(),
        endpoint,
        model: `${providerId}:${res.model}`,
        durationMs: totalDurationMs,
        httpStatus: 200,
        retryAttempts: fallbackEvents.length,
        errorCategory: null,
        responseReceived: true,
      });

      recordInternalAiRequest({
        endpoint,
        providerId,
        model: res.model,
        latencyMs: res.durationMs,
        totalTokens: res.tokensUsed,
        httpStatus: 200,
        ok: true,
        ...(switchedFromProvider ? { fallbackFrom: switchedFromProvider } : {}),
      });

      return {
        text: res.text,
        providerId,
        providerLabel: `${staticCfg.shortLabel} (${res.model})`,
        badgeText: staticCfg.badgeText,
        model: res.model,
        durationMs: totalDurationMs,
        tokensUsed: res.tokensUsed,
        switchedFromProvider,
        fallbackEvents,
        requestId,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError' && params.signal?.aborted) {
        throw err;
      }
      lastError = err instanceof Error ? err.message : `${staticCfg.shortLabel} failed`;
      const errStatus = err instanceof AiServiceError ? err.status : 503;
      recordInternalAiRequest({
        endpoint,
        providerId,
        model: runtime.model,
        latencyMs: Date.now() - startedAt,
        httpStatus: errStatus,
        ok: false,
        rateLimited: errStatus === 429 || /rate.?limit|429/i.test(lastError),
        errorSummary: lastError,
      });
      const nextId = order[i + 1];
      if (nextId) {
        const nextLabel = MANAGED_PROVIDERS.find((p) => p.id === nextId)?.shortLabel || nextId;
        const switchMsg = `${staticCfg.shortLabel} busy... switching to ${nextLabel}...`;
        fallbackEvents.push(switchMsg);
        recordInternalFallbackEvent({
          endpoint,
          fromProvider: providerId,
          toProvider: nextId,
          reason: lastError,
        });
        params.onStatus?.(switchMsg, nextId);
      }
    }
  }

  const totalDurationMs = Date.now() - startedAt;
  logAiDiagnostic({
    requestId,
    timestamp: new Date().toISOString(),
    endpoint,
    model: 'fallback-chain-exhausted',
    durationMs: totalDurationMs,
    httpStatus: 503,
    retryAttempts: fallbackEvents.length,
    errorCategory: 'ALL_PROVIDERS_FAILED',
    responseReceived: false,
  });

  throw new AiServiceError(
    `All AI providers failed or timed out: ${lastError}`,
    503,
    'ALL_PROVIDERS_FAILED',
    { category: 'RETRY_EXHAUSTED', retryable: true },
  );
}
