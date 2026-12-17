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

const PROVIDER_TIMEOUT_MS = 22_000;

const GROQ_MODEL = 'llama-3.3-70b-versatile';
const OPENROUTER_MODEL = 'meta-llama/llama-3.3-70b-instruct:free';
const CLOUDFLARE_MODEL = '@cf/meta/llama-3.1-8b-instruct';

function hasValidEnvToken(name: string): string | null {
  const val = process.env[name];
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length < 10) return null;
  return trimmed;
}

export async function getAllAiProviderStatuses(forceGeminiCheck = false): Promise<AiProviderDescriptor[]> {
  const [geminiHealth, groqInfo] = await Promise.all([
    checkAiHealth({ force: forceGeminiCheck }),
    getSanitizedGroqSettings(false).catch(() => null),
  ]);
  const openRouterKey = hasValidEnvToken('OPENROUTER_API_KEY');
  const cfToken = hasValidEnvToken('CLOUDFLARE_API_TOKEN');
  const cfAccount = hasValidEnvToken('CLOUDFLARE_ACCOUNT_ID');
  const groqConfigured = Boolean(groqInfo?.configured && groqInfo?.enabled);
  const groqModel = groqInfo?.defaultModel || GROQ_MODEL;

  return [
    {
      id: 'gemini',
      label: 'Google Gemini',
      model: PRISM_AI_MODEL,
      configured: geminiHealth.configured,
      status: geminiHealth.state === 'connecting' ? 'ready' : geminiHealth.state,
      message: geminiHealth.message,
      ...(typeof geminiHealth.latencyMs === 'number' ? { latencyMs: geminiHealth.latencyMs } : {}),
    },
    {
      id: 'groq',
      label: 'Groq',
      model: groqModel,
      configured: groqConfigured,
      status: groqConfigured ? 'ready' : 'not_configured',
      message: !groqInfo?.enabled
        ? 'Groq is disabled by Super Admin in Settings.'
        : groqConfigured
          ? `Ready (${groqModel})`
          : 'Groq API Key not configured. Ask Priyatham to add key in Settings.',
    },
    {
      id: 'openrouter',
      label: 'OpenRouter',
      model: OPENROUTER_MODEL,
      configured: Boolean(openRouterKey),
      status: openRouterKey ? 'ready' : 'not_configured',
      message: openRouterKey
        ? `Ready (${OPENROUTER_MODEL})`
        : 'Add OPENROUTER_API_KEY on server to enable OpenRouter.',
    },
    {
      id: 'cloudflare',
      label: 'Cloudflare Workers AI',
      model: CLOUDFLARE_MODEL,
      configured: Boolean(cfToken && cfAccount),
      status: cfToken && cfAccount ? 'ready' : 'not_configured',
      message:
        cfToken && cfAccount
          ? `Ready (${CLOUDFLARE_MODEL})`
          : 'Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on server to enable Cloudflare AI.',
    },
  ];
}

async function callOpenAiCompatibleProvider(params: {
  providerId: 'groq' | 'openrouter';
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

    return {
      providerId: params.providerId,
      label: params.label,
      model: params.model,
      configured: true,
      status: 'completed',
      text,
      durationMs,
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

  const geminiKey = getConfiguredApiKey();
  const groqInfo = await getSanitizedGroqSettings(false).catch(() => null);
  const openRouterKey = hasValidEnvToken('OPENROUTER_API_KEY');
  const cfToken = hasValidEnvToken('CLOUDFLARE_API_TOKEN');
  const cfAccount = hasValidEnvToken('CLOUDFLARE_ACCOUNT_ID');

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
          : 'Groq API Key not configured. Ask Priyatham to add key in Settings.',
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
        configured: err instanceof GroqServiceError && err.code === 'GROQ_NOT_CONFIGURED' ? false : true,
        status:
          err instanceof GroqServiceError && err.code === 'GROQ_NOT_CONFIGURED'
            ? 'not_configured'
            : 'failed',
        error: err instanceof Error ? err.message : 'Groq execution failed.',
        durationMs: 0,
      };
    }
  };

  const runOpenRouter = async (): Promise<ProviderExecutionResult> => {
    if (!openRouterKey) {
      return {
        providerId: 'openrouter',
        label: 'OpenRouter',
        model: OPENROUTER_MODEL,
        configured: false,
        status: 'not_configured',
        error: 'Add OPENROUTER_API_KEY on server to enable OpenRouter.',
        durationMs: 0,
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: 'openrouter',
      label: 'OpenRouter',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: openRouterKey,
      model: OPENROUTER_MODEL,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      extraHeaders: {
        'X-Title': 'PRISM AI Workspace',
      },
      signal: params.signal,
    });
  };

  const runCloudflare = async (): Promise<ProviderExecutionResult> => {
    if (!cfToken || !cfAccount) {
      return {
        providerId: 'cloudflare',
        label: 'Cloudflare Workers AI',
        model: CLOUDFLARE_MODEL,
        configured: false,
        status: 'not_configured',
        error: 'Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on server to enable Cloudflare AI.',
        durationMs: 0,
      };
    }
    return callCloudflareProvider({
      accountId: cfAccount,
      apiToken: cfToken,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal,
    });
  };

  let results: ProviderExecutionResult[] = [];
  if (params.mode === 'all') {
    results = await Promise.all([runGemini(), runGroq(), runOpenRouter(), runCloudflare()]);
  } else if (params.mode === 'gemini') {
    results = [await runGemini()];
  } else if (params.mode === 'groq') {
    results = [await runGroq()];
  } else if (params.mode === 'openrouter') {
    results = [await runOpenRouter()];
  } else {
    results = [await runCloudflare()];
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
      const synthesisPrompt = `Consolidate the insights from ${completed.length} AI models answering the same engineering prompt into one clear, accurate, non-redundant answer.\n\nOriginal request:\n${params.prompt.slice(0, 3000)}\n\n${completed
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
      // Fall back to primary completed provider text cleanly
    }
  }

  const durationMs = Date.now() - startedAt;
  logAiDiagnostic({
    requestId,
    timestamp: new Date().toISOString(),
    endpoint: '/api/ai/providers/orchestrate',
    model: params.mode === 'all' ? `all(${completed.map((c) => c.providerId).join(',')})` : completed[0].model,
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
