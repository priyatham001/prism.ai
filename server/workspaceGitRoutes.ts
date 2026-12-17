import type { Express, NextFunction, Request, Response } from 'express';
import { Type, type Schema } from '@google/genai';
import { type PublicUser, checkRateLimit } from './authStore.ts';
import {
  AiServiceError,
  PRISM_AI_MODEL,
  generateStructuredAiJson,
} from './aiService.ts';
import {
  commitChangesToGitHubBranch,
  createGitHubBranch,
  createGitHubPullRequest,
} from './githubService.ts';
import {
  computeWorkspaceDiff,
  createSimpleUnifiedDiff,
  getUserImport,
  updateImportedWorkspaceFiles,
} from './importStore.ts';
import {
  ImportValidationError,
  checkFileExclusionReason,
  sanitizeArchivePath,
} from './zipImportService.ts';
import { analyzeImportedFramework } from './frameworkAnalyzer.ts';
import { analyzeUploadedDocument } from './documentAnalyzer.ts';
import { createLiveVoiceEphemeralToken } from './liveVoiceService.ts';
import type {
  MultiFilePatchItem,
  MultiFilePatchPlan,
  WorkspaceFileMutationOp,
} from '../src/types/contracts.ts';

interface WorkspaceGitRouteDeps {
  requireAuth: (req: Request, res: Response, next: NextFunction) => Promise<void>;
  requireSameOrigin: (req: Request, res: Response, next: NextFunction) => void;
}

interface RawAiPatchPlan {
  summary: string;
  patches: Array<{
    path: string;
    action: string;
    explanation: string;
    proposedContent: string;
  }>;
}

const MULTI_FILE_PATCH_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    patches: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          path: { type: Type.STRING },
          action: { type: Type.STRING },
          explanation: { type: Type.STRING },
          proposedContent: { type: Type.STRING },
        },
        required: ['path', 'action', 'explanation', 'proposedContent'],
      },
    },
  },
  required: ['summary', 'patches'],
};

function normalizeOps(rawOps: unknown): WorkspaceFileMutationOp[] {
  if (!Array.isArray(rawOps) || rawOps.length === 0 || rawOps.length > 40) {
    throw new ImportValidationError('Provide between 1 and 40 file operations.');
  }
  const ops: WorkspaceFileMutationOp[] = [];
  for (const item of rawOps) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const action = rec['action'];
    const p = typeof rec['path'] === 'string' ? rec['path'].trim() : '';
    if (
      action !== 'update' &&
      action !== 'create' &&
      action !== 'delete' &&
      action !== 'reset'
    ) {
      throw new ImportValidationError('Unsupported file mutation action.');
    }
    if (!p) {
      throw new ImportValidationError('File path is required for every operation.');
    }
    const content = typeof rec['content'] === 'string' ? rec['content'] : undefined;
    ops.push({ action, path: p, ...(content !== undefined ? { content } : {}) });
  }
  if (ops.length === 0) {
    throw new ImportValidationError('No valid file operations found.');
  }
  return ops;
}

export function registerWorkspaceGitRoutes(app: Express, deps: WorkspaceGitRouteDeps): void {
  const { requireAuth, requireSameOrigin } = deps;

  // Save / Auto-Save / Create / Delete / Reset files inside a user's imported workspace
  app.patch('/api/imports/:id/files', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`workspace_save:${user.id}`, 120, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many save requests. Please wait a moment.' });
      return;
    }

    const importId = String(req.params['id'] || '').trim();
    if (!importId) {
      res.status(400).json({ error: 'Import ID is required.' });
      return;
    }

    try {
      const ops = normalizeOps(req.body?.ops);
      const updated = await updateImportedWorkspaceFiles({
        userId: user.id,
        importId,
        ops,
      });
      if (!updated) {
        res.status(404).json({ error: 'Imported workspace not found.' });
        return;
      }

      const diff = computeWorkspaceDiff(updated);
      const framework = analyzeImportedFramework(updated.files);
      res.json({ ok: true, importDetail: updated, diff, framework });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('Workspace file update error:', err);
      res.status(500).json({ error: 'Unable to save workspace file changes.' });
    }
  });

  // Retrieve changed files, unified diff & framework sandbox compatibility
  app.get('/api/imports/:id/diff', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const importId = String(req.params['id'] || '').trim();
    const detail = await getUserImport(user.id, importId);
    if (!detail) {
      res.status(404).json({ error: 'Imported workspace not found.' });
      return;
    }
    const diff = computeWorkspaceDiff(detail);
    const framework = analyzeImportedFramework(detail.files);
    res.json({ ok: true, diff, framework });
  });

  // Create a new non-main feature branch in GitHub using user's encrypted OAuth token
  app.post('/api/github/git/branch', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`git_branch:${user.id}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many branch creation requests.' });
      return;
    }

    const repoFullName =
      typeof req.body?.repoFullName === 'string' ? req.body.repoFullName.trim() : '';
    const branchName =
      typeof req.body?.branchName === 'string' ? req.body.branchName.trim() : '';
    const fromBranch =
      typeof req.body?.fromBranch === 'string' ? req.body.fromBranch.trim() : undefined;
    const importId = typeof req.body?.importId === 'string' ? req.body.importId.trim() : '';

    try {
      const created = await createGitHubBranch({
        userId: user.id,
        repoFullName,
        branchName,
        fromBranch,
      });

      if (importId) {
        await updateImportedWorkspaceFiles({
          userId: user.id,
          importId,
          ops: [],
          nextBranch: created.branch,
          nextCommitSha: created.sha,
        }).catch(() => null);
      }

      res.status(201).json({ ok: true, branch: created.branch, sha: created.sha });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('GitHub branch create error:', err);
      res.status(500).json({ error: 'Failed to create GitHub branch.' });
    }
  });

  // Commit edited workspace files to a non-main branch (explicit confirmation required)
  app.post('/api/github/git/commit', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`git_commit:${user.id}`, 15, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many commit requests. Please pause a moment.' });
      return;
    }

    const importId = typeof req.body?.importId === 'string' ? req.body.importId.trim() : '';
    const repoFullNameBody =
      typeof req.body?.repoFullName === 'string' ? req.body.repoFullName.trim() : '';
    const branchName =
      typeof req.body?.branchName === 'string' ? req.body.branchName.trim() : '';
    const commitMessage =
      typeof req.body?.commitMessage === 'string' ? req.body.commitMessage.trim() : '';
    const confirmed = req.body?.confirmed === true;

    try {
      let changes: Array<{
        path: string;
        status: 'added' | 'modified' | 'deleted';
        content?: string;
      }> = [];
      let repoFullName = repoFullNameBody;

      if (importId) {
        const detail = await getUserImport(user.id, importId);
        if (!detail) {
          res.status(404).json({ error: 'Imported workspace not found.' });
          return;
        }
        repoFullName = repoFullName || detail.repoFullName || '';
        const diff = computeWorkspaceDiff(detail);
        const byPath = new Map(detail.files.map((f) => [f.path, f]));
        changes = diff.changedFiles.map((c) => ({
          path: c.path,
          status: c.status,
          ...(c.status !== 'deleted' ? { content: byPath.get(c.path)?.content ?? '' } : {}),
        }));
      } else if (Array.isArray(req.body?.changes)) {
        for (const ch of req.body.changes.slice(0, 40)) {
          if (typeof ch !== 'object' || ch === null) continue;
          const rec = ch as Record<string, unknown>;
          const p = typeof rec['path'] === 'string' ? rec['path'].trim() : '';
          const status = rec['status'];
          if (
            p &&
            (status === 'added' || status === 'modified' || status === 'deleted')
          ) {
            changes.push({
              path: p,
              status,
              ...(typeof rec['content'] === 'string' ? { content: rec['content'] } : {}),
            });
          }
        }
      }

      const committed = await commitChangesToGitHubBranch({
        userId: user.id,
        repoFullName,
        branchName,
        commitMessage,
        changes,
        confirmed,
      });

      if (importId) {
        await updateImportedWorkspaceFiles({
          userId: user.id,
          importId,
          ops: [],
          nextBranch: branchName,
          nextCommitSha: committed.commitSha,
          rebaseBaseline: true,
        }).catch(() => null);
      }

      res.status(201).json({
        ok: true,
        repoFullName,
        branch: branchName,
        commitSha: committed.commitSha,
        commitUrl: committed.commitUrl,
        filesCommitted: committed.filesCommitted,
      });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        const code = err.statusCode === 403 ? 'PROTECTED_MAIN_BRANCH' : undefined;
        res.status(err.statusCode).json({ error: err.message, ...(code ? { code } : {}) });
        return;
      }
      console.error('GitHub commit error:', err);
      res.status(500).json({ error: 'Unable to commit changes to GitHub.' });
    }
  });

  // Open a Pull Request toward baseBranch (default: main) for Priyatham P4 approval
  app.post('/api/github/git/pull-request', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`git_pr:${user.id}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many Pull Request requests.' });
      return;
    }

    const repoFullName =
      typeof req.body?.repoFullName === 'string' ? req.body.repoFullName.trim() : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const body = typeof req.body?.body === 'string' ? req.body.body : '';
    const headBranch = typeof req.body?.headBranch === 'string' ? req.body.headBranch.trim() : '';
    const baseBranch =
      typeof req.body?.baseBranch === 'string' && req.body.baseBranch.trim()
        ? req.body.baseBranch.trim()
        : 'main';
    const confirmed = req.body?.confirmed === true;

    try {
      const pr = await createGitHubPullRequest({
        userId: user.id,
        repoFullName,
        title,
        body,
        headBranch,
        baseBranch,
        confirmed,
      });
      res.status(201).json({
        ok: true,
        number: pr.number,
        title: pr.title,
        htmlUrl: pr.htmlUrl,
        headBranch,
        baseBranch,
      });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('GitHub PR create error:', err);
      res.status(500).json({ error: 'Unable to create GitHub Pull Request.' });
    }
  });

  // Project-Aware Multi-File AI Patch Planner (does NOT auto-modify files; user must approve)
  app.post('/api/code/patch-plan', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`ai_patch_plan:${user.id}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many AI patch planning requests. Please wait a moment.' });
      return;
    }

    const instruction =
      typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
    const activeFilePath =
      typeof req.body?.activeFilePath === 'string' ? req.body.activeFilePath.trim() : '';
    const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];

    if (!instruction || instruction.length > 4000) {
      res.status(400).json({ error: 'Provide an instruction (1-4000 characters) for AI patch planning.' });
      return;
    }

    const safeFiles: Array<{ path: string; content: string; language: string }> = [];
    let totalChars = 0;
    for (const raw of rawFiles.slice(0, 35)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const rec = raw as Record<string, unknown>;
      const rawPath = typeof rec['path'] === 'string' ? rec['path'] : '';
      const content = typeof rec['content'] === 'string' ? rec['content'] : '';
      const language = typeof rec['language'] === 'string' ? rec['language'] : 'text';
      const check = sanitizeArchivePath(rawPath);
      if (!check.ok || checkFileExclusionReason(check.path)) continue;
      if (totalChars + content.length > 135_000) break;
      totalChars += content.length;
      safeFiles.push({ path: check.path, content, language });
    }

    if (safeFiles.length === 0) {
      res.status(400).json({ error: 'Load at least one source file into the workspace before generating patches.' });
      return;
    }

    // Prioritize active file + relevant files inside prompt context
    const prioritized = [...safeFiles].sort((a, b) => {
      if (a.path === activeFilePath) return -1;
      if (b.path === activeFilePath) return 1;
      return a.content.length - b.content.length;
    });

    const contextBlocks = prioritized
      .slice(0, 12)
      .map((f) => `### File: ${f.path} (${f.language})\n\`\`\`${f.language}\n${f.content}\n\`\`\``)
      .join('\n\n');

    const startedAt = Date.now();
    try {
      const aiOut = await generateStructuredAiJson<RawAiPatchPlan>({
        systemInstruction:
          'You are PRISM AI Multi-File Code Architect. Propose exact, minimal, production-safe code changes across the user workspace. Return complete updated file content inside proposedContent for each touched file, and use action "modify" (for existing files) or "create" (for new files). Never invent secrets or target .env/key files.',
        prompt: `Workspace file tree (${safeFiles.length} files):\n${safeFiles.map((f) => `- ${f.path}`).join('\n')}\n\nActive editor file: ${activeFilePath || 'None'}\n\nUser instruction:\n${instruction}\n\nSource files:\n${contextBlocks}`,
        responseSchema: MULTI_FILE_PATCH_SCHEMA,
      });

      const byPath = new Map(safeFiles.map((f) => [f.path, f.content]));
      const patches: MultiFilePatchItem[] = [];

      for (const rawPatch of (aiOut.patches || []).slice(0, 8)) {
        const pathCheck = sanitizeArchivePath(rawPatch.path || '');
        if (!pathCheck.ok || checkFileExclusionReason(pathCheck.path)) continue;
        const proposedContent = typeof rawPatch.proposedContent === 'string' ? rawPatch.proposedContent : '';
        if (!proposedContent) continue;
        const existingContent = byPath.get(pathCheck.path);
        const action: 'modify' | 'create' = existingContent !== undefined ? 'modify' : 'create';
        const originalContent = existingContent ?? '';
        if (originalContent === proposedContent) continue;

        const diff = createSimpleUnifiedDiff(pathCheck.path, originalContent, proposedContent);
        patches.push({
          path: pathCheck.path,
          action,
          explanation: (rawPatch.explanation || '').trim() || 'Proposed update',
          originalContent,
          proposedContent,
          unifiedDiff: diff.patch,
        });
      }

      const plan: MultiFilePatchPlan = {
        summary: (aiOut.summary || '').trim() || `Proposed ${patches.length} file update(s).`,
        model: PRISM_AI_MODEL,
        durationMs: Date.now() - startedAt,
        patches,
      };
      res.json({ ok: true, plan });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, retryable: err.retryable });
        return;
      }
      console.error('Multi-file patch plan error:', err);
      res.status(500).json({ error: 'Unable to generate multi-file patch plan right now.' });
    }
  });

  // Document & Office Analyzer (PDF, Word .docx, Excel .xlsx/.csv, PowerPoint .pptx)
  app.post('/api/docs/analyze', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`docs_analyze:${user.id}`, 25, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many document analysis requests. Please wait a moment.' });
      return;
    }

    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
    const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data.trim() : '';
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;

    if (!fileName || !base64Data) {
      res.status(400).json({ error: 'fileName and base64Data are required.' });
      return;
    }

    try {
      const result = await analyzeUploadedDocument({ fileName, base64Data, prompt });
      res.json(result);
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, retryable: err.retryable });
        return;
      }
      console.error('Document analyzer error:', err);
      res.status(500).json({ error: 'Unable to analyze document right now.' });
    }
  });

  // Real-time Gemini Live API Ephemeral Token minting (never exposes GEMINI_API_KEY)
  app.post('/api/ai/live/token', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`live_token:${user.id}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many Live Voice session requests. Please wait a moment.' });
      return;
    }

    const studioContextSummary =
      typeof req.body?.studioContextSummary === 'string' ? req.body.studioContextSummary : undefined;

    try {
      const result = await createLiveVoiceEphemeralToken({ studioContextSummary });
      res.json(result);
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, retryable: err.retryable });
        return;
      }
      console.error('Gemini Live ephemeral token error:', err);
      res.status(500).json({ error: 'Unable to provision Gemini Live session token.' });
    }
  });
}
