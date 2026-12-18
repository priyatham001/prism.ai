import type { ReviewNodeId } from '../../src/types/contracts.ts';
import { executeChatWithFallbackChain } from '../aiProviderChain.ts';
import { listManagedProvidersPublic } from '../aiProviderRegistry.ts';
import { extractJsonObjectFromText } from './agentSchemas.ts';

export interface AgentStructuredRequestParams {
  agent: ReviewNodeId;
  systemPrompt: string;
  userPrompt: string;
  timeoutBudgetMs?: number;
  signal?: AbortSignal;
  callChain?: typeof executeChatWithFallbackChain;
  checkConfigured?: () => Promise<boolean>;
}

export interface AgentStructuredResponse<T> {
  ok: boolean;
  data: T | null;
  unavailableReason?: 'unconfigured' | 'provider_failed' | 'invalid_output' | 'aborted';
  providerUsed: string;
  modelUsed: string;
  tokensUsed: number;
  durationMs: number;
  fallbackUsed: boolean;
  internalNote: string;
}

export async function hasAnyConfiguredAiProvider(): Promise<boolean> {
  try {
    const providers = await listManagedProvidersPublic();
    return providers.some((p) => p.enabled && p.configured);
  } catch {
    return false;
  }
}

/**
 * Provider-independent AI gateway for PRISM AI agents.
 * Handles provider selection, fallback, rate limiting, timeouts, and structured JSON parsing
 * without coupling agent business logic to any specific AI vendor.
 */
export async function requestStructuredAgentAnalysis<T>(
  params: AgentStructuredRequestParams,
): Promise<AgentStructuredResponse<T>> {
  const startedAt = Date.now();
  if (params.signal?.aborted) {
    return {
      ok: false,
      data: null,
      unavailableReason: 'aborted',
      providerUsed: 'none',
      modelUsed: 'none',
      tokensUsed: 0,
      durationMs: 0,
      fallbackUsed: false,
      internalNote: 'Execution cancelled by user.',
    };
  }

  const checkConfigured = params.checkConfigured ?? hasAnyConfiguredAiProvider;
  const anyConfigured = await checkConfigured();
  if (!anyConfigured) {
    return {
      ok: false,
      data: null,
      unavailableReason: 'unconfigured',
      providerUsed: 'none',
      modelUsed: 'none',
      tokensUsed: 0,
      durationMs: Date.now() - startedAt,
      fallbackUsed: false,
      internalNote: 'No AI provider credentials configured; static analysis only.',
    };
  }

  const runChain = params.callChain ?? executeChatWithFallbackChain;
  try {
    const result = await runChain({
      prompt: params.userPrompt,
      systemPromptOverride: params.systemPrompt,
      mode: 'analyze',
      speed: 'fast',
      timeoutBudgetMs: params.timeoutBudgetMs ?? 24_000,
      signal: params.signal,
      endpoint: `/api/reviews/agent/${params.agent}`,
    });

    const parsed = extractJsonObjectFromText(result.text) as T | null;
    if (!parsed) {
      return {
        ok: false,
        data: null,
        unavailableReason: 'invalid_output',
        providerUsed: result.providerId,
        modelUsed: result.model,
        tokensUsed: result.tokensUsed,
        durationMs: result.durationMs,
        fallbackUsed: Boolean(result.switchedFromProvider),
        internalNote: 'Structured output validation failed.',
      };
    }

    return {
      ok: true,
      data: parsed,
      providerUsed: result.providerId,
      modelUsed: result.model,
      tokensUsed: result.tokensUsed,
      durationMs: result.durationMs,
      fallbackUsed: Boolean(result.switchedFromProvider),
      internalNote: 'AI-assisted analysis completed.',
    };
  } catch (err) {
    if (
      params.signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      return {
        ok: false,
        data: null,
        unavailableReason: 'aborted',
        providerUsed: 'none',
        modelUsed: 'none',
        tokensUsed: 0,
        durationMs: Date.now() - startedAt,
        fallbackUsed: false,
        internalNote: 'Execution cancelled.',
      };
    }

    return {
      ok: false,
      data: null,
      unavailableReason: 'provider_failed',
      providerUsed: 'none',
      modelUsed: 'none',
      tokensUsed: 0,
      durationMs: Date.now() - startedAt,
      fallbackUsed: false,
      internalNote: err instanceof Error ? err.message.slice(0, 180) : 'AI gateway error.',
    };
  }
}
