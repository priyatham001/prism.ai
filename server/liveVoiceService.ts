import { GoogleGenAI, Modality } from '@google/genai';
import { AiServiceError, getConfiguredApiKey, mapProviderError } from './aiService.ts';
import type { GeminiLiveTokenResponse } from '../src/types/contracts.ts';

export const GEMINI_LIVE_MODEL = 'gemini-3.1-flash-live-preview';

/**
 * Mints a single-use short-lived ephemeral token for browser-to-Gemini Live API
 * WebSocket audio streaming, keeping GEMINI_API_KEY strictly server-side.
 */
export async function createLiveVoiceEphemeralToken(params?: {
  studioContextSummary?: string;
}): Promise<GeminiLiveTokenResponse> {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    throw new AiServiceError(
      'Real-time Gemini Live voice requires GEMINI_API_KEY on the server.',
      422,
      'MISSING_API_KEY',
    );
  }

  const contextHint = params?.studioContextSummary?.trim().slice(0, 2000) || '';
  const systemText = [
    'You are PRISM AI in real-time voice conversation mode. Speak naturally, warmly, and concisely in 2 to 4 sentences per turn unless asked for deeper technical analysis.',
    contextHint ? `\nActive Workspace Context:\n${contextHint}` : '',
  ].join('');

  const expireTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const newSessionExpireTime = new Date(Date.now() + 2 * 60 * 1000).toISOString();

  try {
    const client = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });

    const authToken = await client.authTokens.create({
      config: {
        uses: 1,
        expireTime,
        newSessionExpireTime,
        liveConnectConstraints: {
          model: GEMINI_LIVE_MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            sessionResumption: {},
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: {
              parts: [{ text: systemText }],
            },
          },
        },
      },
    });

    const tokenValue = (authToken.name || '').trim();
    if (!tokenValue) {
      throw new AiServiceError(
        'Gemini Live provisioning did not return an ephemeral token.',
        502,
        'LIVE_TOKEN_ERROR',
      );
    }

    return {
      ok: true,
      token: tokenValue,
      model: GEMINI_LIVE_MODEL,
      expiresAt: expireTime,
    };
  } catch (err) {
    if (err instanceof AiServiceError) throw err;
    throw mapProviderError(err);
  }
}
