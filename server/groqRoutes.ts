import type { Express, NextFunction, Request, Response } from 'express';
import { PublicUser, checkRateLimit } from './authStore.ts';
import { AiAttachmentInput } from './aiService.ts';
import {
  appendConversationExchange,
  getUserConversation,
  getUserProject,
  syncWorkspaceFromRemote,
} from './workspaceStore.ts';
import { isCloudSqlConfigured } from '../src/db/index.ts';
import type * as WorkspaceRepoModule from '../src/db/workspaceRepository.ts';
import {
  GROQ_RATE_LIMIT_PER_MIN,
  isValidGroqModel,
} from './config/groq.ts';
import {
  GroqServiceError,
  askGroq,
  getSanitizedGroqSettings,
  resolveEffectiveGroqConfig,
  streamGroq,
  testGroqConnection,
  updateGroqAdminSettings,
} from './groqService.ts';
import {
  appendTeamAuditLog,
  archiveSubmittedAiPrompt,
  finalizeArchivedAiPrompt,
  resolveTeamMemberIdentity,
} from './teamService.ts';

interface RouteDeps {
  requireAuth: (req: Request, res: Response, next: NextFunction) => Promise<void>;
  requireSameOrigin: (req: Request, res: Response, next: NextFunction) => void;
  getSqlRepo: () => Promise<typeof WorkspaceRepoModule>;
}

export function registerGroqRoutes(app: Express, deps: RouteDeps): void {
  const { requireAuth, requireSameOrigin, getSqlRepo } = deps;

  app.get('/api/groq/settings', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const identity = await resolveTeamMemberIdentity(user);
      if (!identity.isSuperAdmin) {
        res.status(403).json({
          error: 'Only Super Admin can access internal provider settings.',
          code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
        });
        return;
      }
      const settings = await getSanitizedGroqSettings(identity.isSuperAdmin);
      res.json({ ok: true, settings });
    } catch (err) {
      console.error('Fetch Groq settings error:', err);
      res.status(500).json({ error: 'Unable to load provider settings.' });
    }
  });

  app.patch('/api/groq/settings', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const identity = await resolveTeamMemberIdentity(user);
      if (!identity.isSuperAdmin) {
        res.status(403).json({
          error: 'Only Super Admin (Priyatham) can configure Groq AI settings.',
          code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
        });
        return;
      }

      const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined;
      const defaultModel =
        typeof req.body?.defaultModel === 'string' && isValidGroqModel(req.body.defaultModel)
          ? req.body.defaultModel
          : undefined;
      const temperature =
        typeof req.body?.temperature === 'number' && Number.isFinite(req.body.temperature)
          ? req.body.temperature
          : undefined;
      const maxTokens =
        typeof req.body?.maxTokens === 'number' && Number.isFinite(req.body.maxTokens)
          ? req.body.maxTokens
          : undefined;
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
      const clearApiKey = req.body?.clearApiKey === true;

      const updated = await updateGroqAdminSettings({
        enabled,
        defaultModel,
        temperature,
        maxTokens,
        apiKey,
        clearApiKey,
        actorName: identity.displayName || user.name,
      });

      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: 'groq_settings_updated',
        targetType: 'groq_settings',
        targetId: 'default',
        targetMemberKey: null,
        summary: `Updated Groq settings (enabled=${updated.enabled}, model=${updated.defaultModel}, temp=${updated.temperature}, maxTokens=${updated.maxTokens}${apiKey ? ', key updated' : clearApiKey ? ', key cleared' : ''})`,
      });

      res.json({ ok: true, settings: updated });
    } catch (err) {
      if (err instanceof GroqServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('Update Groq settings error:', err);
      res.status(500).json({ error: 'Unable to update Groq settings.' });
    }
  });

  app.post('/api/groq/test', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const identity = await resolveTeamMemberIdentity(user);
      if (!identity.isSuperAdmin) {
        res.status(403).json({
          error: 'Only Super Admin (Priyatham) can test Groq AI credentials.',
          code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
        });
        return;
      }

      const apiKeyOverride =
        typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()
          ? req.body.apiKey.trim()
          : undefined;
      const result = await testGroqConnection(apiKeyOverride);
      res.json({ ok: true, result });
    } catch (err) {
      if (err instanceof GroqServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('Test Groq connection error:', err);
      res.status(503).json({ error: 'Unable to reach Groq API right now.' });
    }
  });

  app.post('/api/groq/chat', requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const identity = await resolveTeamMemberIdentity(user);
    if (!identity.isSuperAdmin) {
      res.status(403).json({
        error: 'Direct provider endpoints are restricted to administrators.',
        code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
      });
      return;
    }

    // Per-member rate limit: max 30 requests per minute
    const rateKey = `groq_chat:${identity.memberKey || user.id}`;
    if (!checkRateLimit(rateKey, GROQ_RATE_LIMIT_PER_MIN, 60_000)) {
      res.status(429).json({
        error: 'Groq rate limit exceeded (max 30 requests per minute per member). Please pause briefly.',
        code: 'GROQ_RATE_LIMIT_EXCEEDED',
        retryable: true,
      });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a message before sending.', code: 'EMPTY_PROMPT' });
      return;
    }
    if (prompt.length > 16_000) {
      res.status(400).json({ error: 'Prompt is too long (maximum 16,000 characters).' });
      return;
    }

    const requestedModel =
      typeof req.body?.model === 'string' && isValidGroqModel(req.body.model)
        ? req.body.model
        : undefined;
    const wantsStream = req.body?.stream !== false;
    const conversationId =
      typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
        ? req.body.conversationId.trim()
        : null;
    const replaceFromMessageId =
      typeof req.body?.replaceFromMessageId === 'string' && req.body.replaceFromMessageId.trim()
        ? req.body.replaceFromMessageId.trim()
        : null;
    const projectId =
      typeof req.body?.projectId === 'string' && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : null;
    const taskId =
      typeof req.body?.taskId === 'string' && req.body.taskId.trim()
        ? req.body.taskId.trim().slice(0, 80)
        : null;
    const conversationTitle =
      typeof req.body?.conversationTitle === 'string' ? req.body.conversationTitle.trim() : undefined;

    // Fast pre-flight key & enabled check before opening stream
    const cfg = await resolveEffectiveGroqConfig();
    if (!cfg.stored.enabled) {
      res.status(403).json({
        error: 'Groq AI is currently disabled. Ask Priyatham to enable Groq in Settings.',
        code: 'GROQ_DISABLED',
        retryable: false,
      });
      return;
    }
    if (!cfg.apiKey) {
      res.status(422).json({
        error: 'Groq API Key not configured. Ask Priyatham to add key in Settings.',
        code: 'GROQ_NOT_CONFIGURED',
        retryable: false,
      });
      return;
    }

    let existingConv = null;
    if (conversationId) {
      existingConv = useSql
        ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId)
        : getUserConversation(user.id, conversationId);
      if (!existingConv && useSql) {
        res.status(404).json({ error: 'Conversation not found.', code: 'CONVERSATION_NOT_FOUND' });
        return;
      }
    }

    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    let projectNote = '';
    if (resolvedProjectId) {
      const proj = useSql
        ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId)
        : getUserProject(user.id, resolvedProjectId);
      if (proj) {
        projectNote = `\nActive Project: ${proj.name}${proj.description ? ` — ${proj.description}` : ''}${proj.notes ? `\nNotes:\n${proj.notes.slice(0, 3000)}` : ''}`;
      }
    }

    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments: AiAttachmentInput[] = [];
    let totalAttachChars = 0;
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const rec = raw as Record<string, unknown>;
      const name = typeof rec['name'] === 'string' ? rec['name'].trim().slice(0, 120) : '';
      const content = typeof rec['content'] === 'string' ? rec['content'] : '';
      const mimeType = typeof rec['mimeType'] === 'string' ? rec['mimeType'].slice(0, 80) : 'text/plain';
      if (!name || !content) continue;
      totalAttachChars += content.length;
      if (totalAttachChars > 130_000) break;
      attachments.push({ name, mimeType, size: content.length, content });
    }

    const rawClientHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const clientHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const item of rawClientHistory.slice(-24)) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      const role = rec['role'] === 'user' || rec['role'] === 'assistant' ? rec['role'] : null;
      const content = typeof rec['content'] === 'string' ? rec['content'].trim() : '';
      if (role && content) clientHistory.push({ role, content: content.slice(0, 12_000) });
    }

    let history = existingConv
      ? existingConv.messages.map((m) => ({ role: m.role, content: m.content }))
      : clientHistory;
    if (existingConv && replaceFromMessageId) {
      const cutIdx = existingConv.messages.findIndex((m) => m.id === replaceFromMessageId);
      if (cutIdx >= 0) {
        history = existingConv.messages
          .slice(0, cutIdx)
          .map((m) => ({ role: m.role, content: m.content }));
      }
    }

    const attachmentContext =
      attachments.length > 0
        ? `\n\nAttached Workspace / Code Files:\n${attachments
            .map((a) => `### ${a.name}\n${a.content.slice(0, 18000)}`)
            .join('\n\n')}`
        : '';

    const systemPrompt = `You are PRISM AI powered by Groq high-speed inference inside an integrated software engineering workspace.${projectNote}${attachmentContext}`;
    const initialModel = requestedModel || cfg.stored.defaultModel;

    // Auto-archive verbatim redacted prompt into member's Prompts/ folder
    const promptArchiveId = await archiveSubmittedAiPrompt({
      user,
      rawPrompt: prompt,
      provider: 'groq',
      model: initialModel,
      projectId: resolvedProjectId,
      taskId,
    });

    if (!wantsStream) {
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      try {
        const result = await askGroq(prompt, {
          model: initialModel,
          history,
          systemPrompt,
          memberId: identity.memberKey || user.id,
          taskId,
          signal: abortController.signal,
        });

        const modelTag = `groq:${result.modelUsed}`;
        const saved = useSql
          ? await (await getSqlRepo()).sqlAppendConversationExchange({
              uid: user.id,
              conversationId: existingConv?.id ?? null,
              replaceFromMessageId,
              projectId: resolvedProjectId,
              mode: 'code',
              userPrompt: prompt,
              attachmentNames: attachments.map((a) => a.name),
              assistantReply: result.text,
              model: modelTag,
              durationMs: result.durationMs,
              tokensUsed: result.tokensUsed,
            })
          : await appendConversationExchange({
              userId: user.id,
              conversationId: existingConv?.id ?? conversationId ?? null,
              conversationTitle,
              priorMessages: existingConv ? undefined : clientHistory,
              replaceFromMessageId,
              projectId: resolvedProjectId,
              mode: 'code',
              userPrompt: prompt,
              attachmentNames: attachments.map((a) => a.name),
              assistantReply: result.text,
              model: modelTag,
              durationMs: result.durationMs,
              tokensUsed: result.tokensUsed,
            });

        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Completed',
          provider: 'groq',
          model: result.modelUsed,
          conversationId: saved.conversation.id,
          assistantMessageId: saved.assistantMessage.id,
          responseText: result.text,
          durationMs: result.durationMs,
          tokensUsed: result.tokensUsed,
          switchedFromModel: result.switchedFromModel,
        });

        res.json({
          ok: true,
          modelUsed: result.modelUsed,
          modelLabel: result.modelLabel,
          tokensUsed: result.tokensUsed,
          durationMs: result.durationMs,
          switchedFromModel: result.switchedFromModel,
          fallbackEvents: result.fallbackEvents,
          reply: result.text,
          conversation: saved.conversation,
          userMessage: saved.userMessage,
          assistantMessage: saved.assistantMessage,
        });
      } catch (err) {
        if (abortController.signal.aborted) {
          await finalizeArchivedAiPrompt(promptArchiveId, {
            executionStatus: 'Cancelled',
            errorMessage: 'Cancelled by user.',
          });
          if (!res.writableEnded) res.end();
          return;
        }
        const message = err instanceof Error ? err.message : 'Groq AI request failed.';
        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Failed',
          errorMessage: message,
        });
        if (err instanceof GroqServiceError) {
          res.status(err.status).json({ error: err.message, code: err.code, retryable: err.retryable });
          return;
        }
        console.error('Groq chat error:', err);
        res.status(503).json({ error: 'Groq AI service is temporarily unavailable. Please retry.' });
      }
      return;
    }

    // Streaming SSE response
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let streamClosed = false;

    const sendSse = (payload: Record<string, unknown>) => {
      if (streamClosed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const heartbeatTimer = setInterval(() => {
      if (streamClosed || res.writableEnded) {
        clearInterval(heartbeatTimer);
        return;
      }
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeatTimer);
      }
    }, 8_000);
    heartbeatTimer.unref?.();

    res.on('close', () => {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) {
        streamClosed = true;
        abortController.abort();
      }
    });

    try {
      const result = await streamGroq(
        prompt,
        {
          model: initialModel,
          history,
          systemPrompt,
          memberId: identity.memberKey || user.id,
          taskId,
          signal: abortController.signal,
        },
        (ev) => sendSse(ev as unknown as Record<string, unknown>),
      );

      if (result.text && !result.aborted) {
        const modelTag = `groq:${result.modelUsed}`;
        const saved = useSql
          ? await (await getSqlRepo()).sqlAppendConversationExchange({
              uid: user.id,
              conversationId: existingConv?.id ?? null,
              replaceFromMessageId,
              projectId: resolvedProjectId,
              mode: 'code',
              userPrompt: prompt,
              attachmentNames: attachments.map((a) => a.name),
              assistantReply: result.text,
              model: modelTag,
              durationMs: result.durationMs,
              tokensUsed: result.tokensUsed,
            })
          : await appendConversationExchange({
              userId: user.id,
              conversationId: existingConv?.id ?? conversationId ?? null,
              conversationTitle,
              priorMessages: existingConv ? undefined : clientHistory,
              replaceFromMessageId,
              projectId: resolvedProjectId,
              mode: 'code',
              userPrompt: prompt,
              attachmentNames: attachments.map((a) => a.name),
              assistantReply: result.text,
              model: modelTag,
              durationMs: result.durationMs,
              tokensUsed: result.tokensUsed,
            });

        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Completed',
          provider: 'groq',
          model: result.modelUsed,
          conversationId: saved.conversation.id,
          assistantMessageId: saved.assistantMessage.id,
          responseText: result.text,
          durationMs: result.durationMs,
          tokensUsed: result.tokensUsed,
          switchedFromModel: result.switchedFromModel,
        });

        sendSse({
          type: 'done',
          aborted: false,
          modelUsed: result.modelUsed,
          modelLabel: result.modelLabel,
          tokensUsed: result.tokensUsed,
          durationMs: result.durationMs,
          switchedFromModel: result.switchedFromModel,
          fallbackEvents: result.fallbackEvents,
          conversation: saved.conversation,
          userMessage: saved.userMessage,
          assistantMessage: saved.assistantMessage,
        });
      } else if (result.aborted) {
        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Cancelled',
          provider: 'groq',
          model: result.modelUsed,
          durationMs: result.durationMs,
          tokensUsed: result.tokensUsed || null,
          errorMessage: 'Generation stopped by user.',
        });
        sendSse({
          type: 'done',
          aborted: true,
          durationMs: result.durationMs,
          modelUsed: result.modelUsed,
          tokensUsed: result.tokensUsed,
        });
      } else {
        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Failed',
          errorMessage: 'Empty Groq response.',
        });
        sendSse({
          type: 'error',
          error: 'Groq returned an empty response. Please retry.',
          code: 'INVALID_AI_RESPONSE',
          status: 502,
          retryable: true,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Groq AI service temporarily unavailable.';
      await finalizeArchivedAiPrompt(promptArchiveId, {
        executionStatus: 'Failed',
        provider: 'groq',
        errorMessage: msg,
      });

      if (err instanceof GroqServiceError) {
        sendSse({
          type: 'error',
          error: err.message,
          code: err.code,
          status: err.status,
          retryable: err.retryable,
        });
      } else {
        console.error('Groq stream error:', err);
        sendSse({
          type: 'error',
          error: 'Groq AI service temporarily unavailable. Please retry.',
          code: 'GROQ_UNAVAILABLE',
          status: 503,
          retryable: true,
        });
      }
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) res.end();
    }
  });
}
