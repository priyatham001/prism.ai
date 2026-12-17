import {
  AiServiceError,
  PRISM_AI_MODEL,
  checkAiHealth,
  createAiRequestId,
  generatePrismReply,
  getConfiguredApiKey,
  logAiDiagnostic,
} from './aiService.ts';
import {
  GroqServiceError,
  askGroq,
  getSanitizedGroqSettings,
} from './groqService.ts';
import {
  MANAGED_PROVIDERS,
  ManagedProviderId,
  resolveProviderRuntimeConfig,
} from './aiProviderRegistry.ts';

export type ExternalAiProviderId = ManagedProviderId;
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

export interface ProviderExecutionResult {
  providerId: ExternalAiProviderId;
  label: string;
  model: string;
  configured: boolean;
  status: 'completed' | 'not_configured' | 'failed';
  text?: string;
  error?: string;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

const PROVIDER_TIMEOUT_MS = 30_000;

const GROQ_MODEL = 'openai/gpt-oss-120b';
const SAMBANOVA_MODEL = 'Meta-Llama-3.1-70B-Instruct';
const OPENROUTER_MODEL = 'meta-llama/llama-3.1-8b-instruct:free';
const MISTRAL_MODEL = 'mistral-small-latest';
const CLOUDFLARE_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const NVIDIA_MODEL = 'meta/llama-3.1-70b-instruct';

export async function getAllAiProviderStatuses(
  forceGeminiCheck = false,
): Promise<AiProviderDescriptor[]> {
  const [geminiHealth, geminiRt, groqRt, sambanovaRt, openrouterRt, mistralRt, cloudflareRt, nvidiaRt] =
    await Promise.all([
      checkAiHealth({ force: forceGeminiCheck }),
      resolveProviderRuntimeConfig('gemini'),
      resolveProviderRuntimeConfig('groq'),
      resolveProviderRuntimeConfig('sambanova'),
      resolveProviderRuntimeConfig('openrouter'),
      resolveProviderRuntimeConfig('mistral'),
      resolveProviderRuntimeConfig('cloudflare'),
      resolveProviderRuntimeConfig('nvidia'),
    ]);

  const geminiConfigured = Boolean(geminiRt.apiKey);
  const groqConfigured = Boolean(groqRt.apiKey && groqRt.enabled);
  const sambaConfigured = Boolean(sambanovaRt.apiKey && sambanovaRt.enabled);
  const orConfigured = Boolean(openrouterRt.apiKey && openrouterRt.enabled);
  const mistralConfigured = Boolean(mistralRt.apiKey && mistralRt.enabled);
  const cfConfigured = Boolean(cloudflareRt.apiKey && cloudflareRt.accountId && cloudflareRt.enabled);
  const nvidiaConfigured = Boolean(nvidiaRt.apiKey && nvidiaRt.enabled);

  return [
    {
      id: 'gemini',
      label: 'Google Gemini',
      roleLabel: 'Primary',
      badgeText: geminiRt.config.badgeText,
      model: geminiRt.model || PRISM_AI_MODEL,
      configured: geminiConfigured,
      enabled: geminiRt.enabled,
      status: !geminiRt.enabled
        ? 'disabled'
        : geminiHealth.state === 'connecting'
          ? 'ready'
          : geminiHealth.state,
      message: !geminiRt.enabled
        ? 'Disabled by Super Admin (automatic backup active)'
        : geminiHealth.message,
      ...(typeof geminiHealth.latencyMs === 'number' ? { latencyMs: geminiHealth.latencyMs } : {}),
    },
    {
      id: 'groq',
      label: 'Groq',
      roleLabel: 'Backup 1',
      badgeText: groqRt.config.badgeText,
      model: groqRt.model || GROQ_MODEL,
      configured: Boolean(groqRt.apiKey),
      enabled: groqRt.enabled,
      status: !groqRt.enabled ? 'disabled' : groqConfigured ? 'ready' : 'not_configured',
      message: !groqRt.enabled
        ? 'Disabled by Super Admin in Admin Controls.'
        : groqConfigured
          ? `Ready (${groqRt.model || GROQ_MODEL})`
          : 'Add GROQ_API_KEY in .env or Admin Settings.',
    },
    {
      id: 'sambanova',
      label: 'SambaNova',
      roleLabel: 'Backup 2',
      badgeText: 'Answered by SambaNova - Llama 3.1 70B',
      model: sambanovaRt.model || SAMBANOVA_MODEL,
      configured: Boolean(sambanovaRt.apiKey),
      enabled: sambanovaRt.enabled,
      status: !sambanovaRt.enabled ? 'disabled' : sambaConfigured ? 'ready' : 'not_configured',
      message: !sambanovaRt.enabled
        ? 'Disabled by Super Admin.'
        : sambaConfigured
          ? `Ready (${sambanovaRt.model || SAMBANOVA_MODEL})`
          : 'Add SAMBANOVA_API_KEY in .env or Admin Settings.',
    },
    {
      id: 'openrouter',
      label: 'OpenRouter',
      roleLabel: 'Backup 3',
      badgeText: 'Answered by OpenRouter - Llama 3.1 Free',
      model: openrouterRt.model || OPENROUTER_MODEL,
      configured: Boolean(openrouterRt.apiKey),
      enabled: openrouterRt.enabled,
      status: !openrouterRt.enabled ? 'disabled' : orConfigured ? 'ready' : 'not_configured',
      message: !openrouterRt.enabled
        ? 'Disabled by Super Admin.'
        : orConfigured
          ? `Ready (${openrouterRt.model || OPENROUTER_MODEL})`
          : 'Add OPENROUTER_API_KEY in .env or Admin Settings.',
    },
    {
      id: 'mistral',
      label: 'Mistral',
      roleLabel: 'Backup 4',
      badgeText: 'Answered by Mistral - Small',
      model: mistralRt.model || MISTRAL_MODEL,
      configured: Boolean(mistralRt.apiKey),
      enabled: mistralRt.enabled,
      status: !mistralRt.enabled ? 'disabled' : mistralConfigured ? 'ready' : 'not_configured',
      message: !mistralRt.enabled
        ? 'Disabled by Super Admin.'
        : mistralConfigured
          ? `Ready (${mistralRt.model || MISTRAL_MODEL})`
          : 'Add MISTRAL_API_KEY in .env or Admin Settings.',
    },
    {
      id: 'cloudflare',
      label: 'Cloudflare Workers AI',
      roleLabel: 'Backup 5',
      badgeText: 'Answered by Cloudflare - Llama 3.1',
      model: cloudflareRt.model || CLOUDFLARE_MODEL,
      configured: Boolean(cloudflareRt.apiKey && cloudflareRt.accountId),
      enabled: cloudflareRt.enabled,
      status: !cloudflareRt.enabled ? 'disabled' : cfConfigured ? 'ready' : 'not_configured',
      message: !cloudflareRt.enabled
        ? 'Disabled by Super Admin.'
        : cfConfigured
          ? `Ready (${cloudflareRt.model || CLOUDFLARE_MODEL})`
          : 'Add CLOUDFLARE_API_KEY and CLOUDFLARE_ACCOUNT_ID to enable.',
    },
    {
      id: 'nvidia',
      label: 'NVIDIA NIM',
      roleLabel: 'Backup 6',
      badgeText: 'Answered by NVIDIA - Llama 3.1 70B',
      model: nvidiaRt.model || NVIDIA_MODEL,
      configured: Boolean(nvidiaRt.apiKey),
      enabled: nvidiaRt.enabled,
      status: !nvidiaRt.enabled ? 'disabled' : nvidiaConfigured ? 'ready' : 'not_configured',
      message: !nvidiaRt.enabled
        ? 'Disabled by Super Admin.'
        : nvidiaConfigured
          ? `Ready (${nvidiaRt.model || NVIDIA_MODEL})`
          : 'Add NVIDIA_API_KEY in .env or Admin Settings.',
    },
  ];
}

async function callOpenAiCompatibleProvider(params: {
  providerId: 'groq' | 'sambanova' | 'openrouter' | 'mistral' | 'nvidia';
  label: string;
  endpoint: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  extraHeaders?: Record<string, string>;
  signal?: AbortSignal;
}): Promise<ProviderExecutionResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('Provider timeout')), PROVIDER_TIMEOUT_MS);
  timer.unref?.();

  try {
    const messages = [
      { role: 'system', content: params.systemPrompt },
      ...params.history.slice(-10).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 6000),
      })),
      { role: 'user', content: params.userPrompt },
    ];

    const resp = await fetch(params.endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
        ...(params.extraHeaders || {}),
      },
      body: JSON.stringify({
        model: params.model,
        messages,
        temperature: 0.25,
        max_tokens: 1400,
      }),
    });

    const durationMs = Date.now() - startedAt;
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const cleanErr =
        resp.status === 401 || resp.status === 403
          ? `${params.label} API key is invalid or unauthorized.`
          : resp.status === 429
            ? `${params.label} rate limit exceeded. Please wait and retry.`
            : `${params.label} returned HTTP ${resp.status}${errText ? '.' : '.'}`;
      return {
        providerId: params.providerId,
        label: params.label,
        model: params.model,
        configured: true,
        status: 'failed',
        error: cleanErr,
        durationMs,
      };
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    if (!text) {
      return {
        providerId: params.providerId,
        label: params.label,
        model: params.model,
        configured: true,
        status: 'failed',
        error: `${params.label} returned an empty response.`,
        durationMs,
      };
    }
    const inputTokens = typeof data.usage?.prompt_tokens === 'number' ? data.usage.prompt_tokens : 0;
    const outputTokens =
      typeof data.usage?.completion_tokens === 'number' ? data.usage.completion_tokens : 0;
    const totalTokens =
      typeof data.usage?.total_tokens === 'number'
        ? data.usage.total_tokens
        : inputTokens + outputTokens;

    return {
      providerId: params.providerId,
      label: params.label,
      model: params.model,
      configured: true,
      status: 'completed',
      text,
      durationMs,
      inputTokens,
      outputTokens,
      totalTokens,
    };
  } catch (err) {
    return {
      providerId: params.providerId,
      label: params.label,
      model: params.model,
      configured: true,
      status: 'failed',
      error:
        err instanceof Error && err.name === 'AbortError'
          ? `${params.label} request timed out.`
          : `${params.label} service temporarily unavailable.`,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onCallerAbort);
  }
}

async function callCloudflareProvider(params: {
  accountId: string;
  apiToken: string;
  systemPrompt: string;
  userPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  signal?: AbortSignal;
}): Promise<ProviderExecutionResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('Cloudflare timeout')), PROVIDER_TIMEOUT_MS);
  timer.unref?.();

  try {
    const messages = [
      { role: 'system', content: params.systemPrompt },
      ...params.history.slice(-8).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 4000),
      })),
      { role: 'user', content: params.userPrompt },
    ];

    const resp = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(params.accountId)}/ai/run/${CLOUDFLARE_MODEL}`,
      {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiToken}`,
        },
        body: JSON.stringify({ messages }),
      },
    );

    const durationMs = Date.now() - startedAt;
    if (!resp.ok) {
      return {
        providerId: 'cloudflare',
        label: 'Cloudflare Workers AI',
        model: CLOUDFLARE_MODEL,
        configured: true,
        status: 'failed',
        error:
          resp.status === 401 || resp.status === 403
            ? 'Cloudflare API token is invalid or lacks Workers AI permission.'
            : `Cloudflare Workers AI returned HTTP ${resp.status}.`,
        durationMs,
      };
    }

    const data = (await resp.json()) as {
      success?: boolean;
      result?: { response?: string };
    };
    const text = data.result?.response?.trim() || '';
    if (!text) {
      return {
        providerId: 'cloudflare',
        label: 'Cloudflare Workers AI',
        model: CLOUDFLARE_MODEL,
        configured: true,
        status: 'failed',
        error: 'Cloudflare Workers AI returned an empty response.',
        durationMs,
      };
    }

    return {
      providerId: 'cloudflare',
      label: 'Cloudflare Workers AI',
      model: CLOUDFLARE_MODEL,
      configured: true,
      status: 'completed',
      text,
      durationMs,
    };
  } catch (err) {
    return {
      providerId: 'cloudflare',
      label: 'Cloudflare Workers AI',
      model: CLOUDFLARE_MODEL,
      configured: true,
      status: 'failed',
      error:
        err instanceof Error && err.name === 'AbortError'
          ? 'Cloudflare Workers AI request timed out.'
          : 'Cloudflare Workers AI temporarily unavailable.',
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onCallerAbort);
  }
}

export async function orchestrateAiProviders(params: {
  mode: ProviderExecutionMode;
  prompt: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  signal?: AbortSignal;
}): Promise<{
  mode: ProviderExecutionMode;
  consolidatedText: string;
  providers: ProviderExecutionResult[];
  durationMs: number;
  requestId: string;
}> {
  const startedAt = Date.now();
  const requestId = createAiRequestId();

  const [geminiKey, groqInfo, sambaRt, orRt, mistralRt, cfRt, nvidiaRt] = await Promise.all([
    Promise.resolve(getConfiguredApiKey()),
    getSanitizedGroqSettings(false).catch(() => null),
    resolveProviderRuntimeConfig('sambanova'),
    resolveProviderRuntimeConfig('openrouter'),
    resolveProviderRuntimeConfig('mistral'),
    resolveProviderRuntimeConfig('cloudflare'),
    resolveProviderRuntimeConfig('nvidia'),
  ]);

  const runGemini = async (): Promise<ProviderExecutionResult> => {
    const pStart = Date.now();
    if (!geminiKey) {
      return {
        providerId: 'gemini',
        label: 'Google Gemini',
        model: PRISM_AI_MODEL,
        configured: false,
        status: 'not_configured',
        error: 'GEMINI_API_KEY is not configured.',
        durationMs: 0,
      };
    }
    try {
      const reply = await generatePrismReply({
        prompt: `${params.systemPrompt}\n\nUser request:\n${params.prompt}`,
        mode: 'code',
        speed: 'fast',
        history: params.history,
        attachments: [],
        signal: params.signal,
        requestId: `${requestId}_gem`,
        endpoint: '/api/ai/providers/orchestrate',
      });
      return {
        providerId: 'gemini',
        label: 'Google Gemini',
        model: PRISM_AI_MODEL,
        configured: true,
        status: 'completed',
        text: reply.text,
        durationMs: reply.durationMs,
      };
    } catch (err) {
      return {
        providerId: 'gemini',
        label: 'Google Gemini',
        model: PRISM_AI_MODEL,
        configured: true,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Google Gemini request failed.',
        durationMs: Date.now() - pStart,
      };
    }
  };

  const runGroq = async (): Promise<ProviderExecutionResult> => {
    if (!groqInfo?.configured || !groqInfo?.enabled) {
      return {
        providerId: 'groq',
        label: 'Groq',
        model: groqInfo?.defaultModel || GROQ_MODEL,
        configured: false,
        status: 'not_configured',
        error: !groqInfo?.enabled
          ? 'Groq is disabled in Settings.'
          : 'Groq API Key not configured.',
        durationMs: 0,
      };
    }
    try {
      const res = await askGroq(params.prompt, {
        systemPrompt: params.systemPrompt,
        history: params.history,
        signal: params.signal,
      });
      return {
        providerId: 'groq',
        label: 'Groq',
        model: res.modelUsed,
        configured: true,
        status: 'completed',
        text: res.text,
        durationMs: res.durationMs,
      };
    } catch (err) {
      return {
        providerId: 'groq',
        label: 'Groq',
        model: groqInfo.defaultModel,
        configured: !(err instanceof GroqServiceError && err.code === 'GROQ_NOT_CONFIGURED'),
        status:
          err instanceof GroqServiceError && err.code === 'GROQ_NOT_CONFIGURED'
            ? 'not_configured'
            : 'failed',
        error: err instanceof Error ? err.message : 'Groq execution failed.',
        durationMs: 0,
      };
    }
  };

  const runSambaNova = async (): Promise<ProviderExecutionResult> => {
    if (!sambaRt.apiKey || !sambaRt.enabled) {
      return {
        providerId: 'sambanova',
        label: 'SambaNova',
        model: sambaRt.model,
        configured: false,
        status: 'not_configured',
        error: 'Add SAMBANOVA_API_KEY to enable SambaNova.',
        durationMs: 0,
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: 'sambanova',
      label: 'SambaNova',
      endpoint: MANAGED_PROVIDERS.find((p) => p.id === 'sambanova')!.endpoint!,
      apiKey: sambaRt.apiKey,
      model: sambaRt.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal,
    });
  };

  const runOpenRouter = async (): Promise<ProviderExecutionResult> => {
    if (!orRt.apiKey || !orRt.enabled) {
      return {
        providerId: 'openrouter',
        label: 'OpenRouter',
        model: orRt.model,
        configured: false,
        status: 'not_configured',
        error: 'Add OPENROUTER_API_KEY to enable OpenRouter.',
        durationMs: 0,
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: 'openrouter',
      label: 'OpenRouter',
      endpoint: MANAGED_PROVIDERS.find((p) => p.id === 'openrouter')!.endpoint!,
      apiKey: orRt.apiKey,
      model: orRt.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      extraHeaders: { 'X-Title': 'PRISM AI Workspace' },
      signal: params.signal,
    });
  };

  const runMistral = async (): Promise<ProviderExecutionResult> => {
    if (!mistralRt.apiKey || !mistralRt.enabled) {
      return {
        providerId: 'mistral',
        label: 'Mistral',
        model: mistralRt.model,
        configured: false,
        status: 'not_configured',
        error: 'Add MISTRAL_API_KEY to enable Mistral.',
        durationMs: 0,
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: 'mistral',
      label: 'Mistral',
      endpoint: MANAGED_PROVIDERS.find((p) => p.id === 'mistral')!.endpoint!,
      apiKey: mistralRt.apiKey,
      model: mistralRt.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal,
    });
  };

  const runCloudflare = async (): Promise<ProviderExecutionResult> => {
    if (!cfRt.apiKey || !cfRt.accountId || !cfRt.enabled) {
      return {
        providerId: 'cloudflare',
        label: 'Cloudflare Workers AI',
        model: cfRt.model,
        configured: false,
        status: 'not_configured',
        error: 'Add CLOUDFLARE_API_KEY and CLOUDFLARE_ACCOUNT_ID to enable Cloudflare AI.',
        durationMs: 0,
      };
    }
    return callCloudflareProvider({
      accountId: cfRt.accountId,
      apiToken: cfRt.apiKey,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal,
    });
  };

  const runNvidia = async (): Promise<ProviderExecutionResult> => {
    if (!nvidiaRt.apiKey || !nvidiaRt.enabled) {
      return {
        providerId: 'nvidia',
        label: 'NVIDIA NIM',
        model: nvidiaRt.model,
        configured: false,
        status: 'not_configured',
        error: 'Add NVIDIA_API_KEY to enable NVIDIA NIM.',
        durationMs: 0,
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: 'nvidia',
      label: 'NVIDIA NIM',
      endpoint: MANAGED_PROVIDERS.find((p) => p.id === 'nvidia')!.endpoint!,
      apiKey: nvidiaRt.apiKey,
      model: nvidiaRt.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal,
    });
  };

  let results: ProviderExecutionResult[] = [];
  if (params.mode === 'all') {
    results = await Promise.all([
      runGemini(),
      runGroq(),
      runSambaNova(),
      runOpenRouter(),
      runMistral(),
      runCloudflare(),
      runNvidia(),
    ]);
  } else if (params.mode === 'gemini' || params.mode === 'auto') {
    results = [await runGemini()];
  } else if (params.mode === 'groq') {
    results = [await runGroq()];
  } else if (params.mode === 'sambanova') {
    results = [await runSambaNova()];
  } else if (params.mode === 'openrouter') {
    results = [await runOpenRouter()];
  } else if (params.mode === 'mistral') {
    results = [await runMistral()];
  } else if (params.mode === 'cloudflare') {
    results = [await runCloudflare()];
  } else {
    results = [await runNvidia()];
  }

  const completed = results.filter((r) => r.status === 'completed' && r.text);
  if (completed.length === 0) {
    const firstErr = results.find((r) => r.status === 'failed')?.error || results[0]?.error;
    const anyConfigured = results.some((r) => r.configured);
    throw new AiServiceError(
      firstErr || 'No configured AI provider could complete this request.',
      anyConfigured ? 503 : 422,
      anyConfigured ? 'AI_UPSTREAM_UNAVAILABLE' : 'MISSING_API_KEY',
      { retryable: anyConfigured },
    );
  }

  let consolidatedText = completed[0].text!;
  if (params.mode === 'all' && completed.length > 1 && geminiKey) {
    try {
      const synthesisPrompt = `Consolidate the insights from ${completed.length} AI models answering the same engineering prompt into one clear, accurate answer.\n\nOriginal request:\n${params.prompt.slice(0, 3000)}\n\n${completed
        .map((c) => `### ${c.label} (${c.model}):\n${c.text!.slice(0, 3500)}`)
        .join('\n\n')}`;
      const synth = await generatePrismReply({
        prompt: synthesisPrompt,
        mode: 'analyze',
        speed: 'fast',
        history: [],
        attachments: [],
        signal: params.signal,
        requestId: `${requestId}_synth`,
        endpoint: '/api/ai/providers/orchestrate',
      });
      if (synth.text.trim()) {
        consolidatedText = synth.text.trim();
      }
    } catch {
      // Keep primary result
    }
  }

  const durationMs = Date.now() - startedAt;
  logAiDiagnostic({
    requestId,
    timestamp: new Date().toISOString(),
    endpoint: '/api/ai/providers/orchestrate',
    model:
      params.mode === 'all'
        ? `all(${completed.map((c) => c.providerId).join(',')})`
        : completed[0].model,
    durationMs,
    httpStatus: 200,
    retryAttempts: 0,
    errorCategory: null,
    responseReceived: true,
  });

  return {
    mode: params.mode,
    consolidatedText,
    providers: results,
    durationMs,
    requestId,
  };
}

/**
 * Secondary provider fallback (OpenRouter -> Cloudflare Workers AI) for code review agents
 * when primary Gemini / Groq providers are unavailable or rate-limited.
 */
/**
 * Routes secondary multi-agent review fallback through the unified Managed Provider Registry
 * (SambaNova, OpenRouter, Mistral, Cloudflare Workers AI, NVIDIA NIM).
 */
export async function callSecondaryReviewProvider(params: {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}): Promise<ProviderExecutionResult | null> {
  const backupOrder: Array<'sambanova' | 'openrouter' | 'mistral' | 'cloudflare' | 'nvidia'> = ['sambanova', 'openrouter', 'mistral', 'cloudflare', 'nvidia'];
  for (const providerId of backupOrder) {
    if (params.signal?.aborted) break;
    const rt = await resolveProviderRuntimeConfig(providerId).catch(() => null);
    if (!rt || !rt.enabled || !rt.apiKey) continue;
    if (providerId === 'cloudflare') {
      if (!rt.accountId) continue;
      const res = await callCloudflareProvider({
        accountId: rt.accountId,
        apiToken: rt.apiKey,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        history: [],
        signal: params.signal,
      });
      if (res.status === 'completed' && res.text) return res;
      continue;
    }
    if (!rt.config.endpoint) continue;
    const res = await callOpenAiCompatibleProvider({
      providerId,
      label: rt.config.name,
      endpoint: rt.config.endpoint,
      apiKey: rt.apiKey,
      model: rt.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      history: [],
      extraHeaders: providerId === 'openrouter' ? { 'X-Title': 'PRISM AI Code Review' } : undefined,
      signal: params.signal,
    });
    if (res.status === 'completed' && res.text) return res;
  }
  return null;
}
