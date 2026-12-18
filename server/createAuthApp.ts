import 'dotenv/config';
import express, { Express, NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import {
  type PublicUser,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  checkRateLimit,
  consumeActionToken,
  consumeOAuthState,
  createActionToken,
  createEmailUser,
  createGuestUser,
  createOAuthState,
  createSession,
  destroySession,
  findUserByEmail,
  findUserById,
  getAppUrl,
  getRedirectUri,
  getSessionPublicUser,
  getStorageStatus,
  isAllowedRequestOrigin,
  isAuthSecretConfigured,
  isValidEmail,
  markUserEmailVerified,
  normalizeEmail,
  renderOAuthCallbackHtml,
  syncStoreFromRemote,
  toPublicUser,
  updateUserPassword,
  updateUserProfileName,
  upsertOAuthUser,
  validatePasswordStrength,
  verifyPassword,
} from './authStore.ts';
import {
  buildProviderAuthorizeUrl,
  exchangeCodeForProfile,
  getAllProviderStatuses,
  getProviderMeta,
  isOAuthProviderId,
  isProviderConfigured,
} from './oauthProviders.ts';
import {
  escapeHtml,
  isEmailDeliveryConfigured,
  sendAuthEmail,
} from './emailDelivery.ts';
import {
  type AiAttachmentInput,
  AiServiceError,
  explainReviewFindingWithAi,
  checkAiHealth,
  createAiRequestId,
  getAiEngineStatus,
  isValidSpeedMode,
  isValidWorkspaceMode,
  streamPrismReply,
} from './aiService.ts';
import {
  GITHUB_STATE_COOKIE,
  buildGitHubConnectUrl,
  completeGitHubConnectCallback,
  disconnectGitHubAccount,
  getGitHubConnectionStatus,
  importFromGitHub,
  listRepoBranches,
  listRepoCommits,
  listRepoPullRequests,
  listRepositoriesForUser,
  publishPullRequestComment,
} from './githubService.ts';
import {
  deleteUserImport,
  getUserImport,
  getUserReview,
  listUserImports,
  listUserReviews,
  recordPublishedPrComment,
  saveImportedWorkspace,
  saveReviewReport,
  toImportSummary,
  updateReviewFindingDecision,
} from './importStore.ts';
import {
  cancelReviewRun,
  getReviewRunSnapshot,
  runMultiAgentCoordinator,
  startAsyncMultiAgentReview,
  subscribeToReviewRun,
} from './reviewCoordinator.ts';
import { getAdminDiagnosticsSnapshot } from './adminDiagnostics.ts';
import {
  ImportValidationError,
  buildIndividualFilesImport,
  extractZipImport,
  parseUnifiedDiffImport,
} from './zipImportService.ts';
import {
  ChatProviderChoice,
  executeChatWithFallbackChain,
} from './aiProviderChain.ts';
import {
  MANAGED_PROVIDERS,
  isValidManagedProviderId,
  listManagedProvidersPublic,
  recordProviderRuntimeOutcome,
  resolveProviderRuntimeConfig,
  testManagedProviderConnection,
  updateManagedProviderSettings,
} from './aiProviderRegistry.ts';
import {
  appendConversationExchange,
  clearUserConversations,
  createUserProject,
  createUserSavedItem,
  deleteUserCodeReview,
  deleteUserConversation,
  deleteUserProject,
  deleteUserSavedItem,
  getDashboardSummary,
  getUserConversation,
  getUserPreferences,
  getUserProject,
  listUserCodeReviews,
  listUserConversations,
  listUserProjects,
  listUserSavedItems,
  saveUserCodeReview,
  syncWorkspaceFromRemote,
  updateUserPreferences,
  updateUserProject,
} from './workspaceStore.ts';
import {
  ProviderExecutionMode,
  getAllAiProviderStatuses,
  orchestrateAiProviders,
} from './aiProviders.ts';
import {
  CodeFindingSeverity,
  DEMO_VULNERABLE_FILES,
  GitHubPrPublishCommentInput,
  analyzeCodeProject,
  generateCodeFixSuggestion,
  importGitHubRepository,
  parseUnifiedDiffToFiles,
  publishGitHubPrReview,
  verifyGitHubWebhookSignature,
} from './codeAnalysisEngine.ts';
import { isFirebaseAdminConfigured, verifyFirebaseIdToken } from '../src/lib/firebase-admin.ts';
import { verifyFirebaseBearerToken } from '../src/middleware/auth.ts';
import { isCloudSqlConfigured } from '../src/db/index.ts';
import type * as WorkspaceRepoModule from '../src/db/workspaceRepository.ts';
import { registerGroqRoutes } from './groqRoutes.ts';
import { registerTeamRoutes } from './teamRoutes.ts';
import { registerWorkspaceGitRoutes } from './workspaceGitRoutes.ts';
import {
  appendTeamAuditLog,
  archiveSubmittedAiPrompt,
  finalizeArchivedAiPrompt,
  resolveTeamMemberIdentity,
} from './teamService.ts';

let sqlRepoPromise: Promise<typeof WorkspaceRepoModule> | null = null;
function getSqlRepo(): Promise<typeof WorkspaceRepoModule> {
  if (!sqlRepoPromise) {
    sqlRepoPromise = import('../src/db/workspaceRepository.ts');
  }
  return sqlRepoPromise;
}

function isHttpsRequest(req: Request): boolean {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  if (req.secure || proto === 'https') return true;
  if (process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV'])) return true;
  if ((process.env['APP_URL'] || '').startsWith('https://')) return true;
  return false;
}

function getCookieOptions(req: Request, cookiePath: string) {
  const https = isHttpsRequest(req);
  return {
    httpOnly: true,
    secure: https,
    // SameSite=None + Secure is required inside cross-origin HTTPS iframes (AI Studio preview)
    // and works cleanly on HTTPS production domains (e.g. https://prismai001.vercel.app).
    sameSite: https ? ('none' as const) : ('lax' as const),
    path: cookiePath,
  };
}

function getClientIp(req: Request): string {
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function extractSessionToken(req: Request): string | undefined {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (cookieToken && cookieToken.trim()) return cookieToken.trim();
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return undefined;
}

/**
 * Builds the pure Express authentication application (no Vite dev dependency).
 * Used identically by:
 *   1. server.ts (AI Studio & local Node.js runtime)
 *   2. api/index.js (Vercel Serverless Function runtime)
 */
export function createAuthApp(): Express {
  const app = express();

  // CRITICAL: Both AI Studio Nginx and Vercel Edge terminate TLS and forward X-Forwarded-Proto: https.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const smallJsonParser = express.json({ limit: '16kb' });
  const workspaceJsonParser = express.json({ limit: '1mb' });
  const codeStudioJsonParser = express.json({ limit: '4mb' });
  const teamUploadJsonParser = express.json({ limit: '6mb' });
  const largeImportJsonParser = express.json({ limit: '24mb' });
  const webhookRawParser = express.raw({ type: 'application/json', limit: '256kb' });
  app.use((req, res, next) => {
    if (req.path === '/api/code/github/webhook') {
      webhookRawParser(req, res, next);
    } else if (req.path.startsWith('/api/imports')) {
      largeImportJsonParser(req, res, next);
    } else if (req.path === '/api/team/docs/upload') {
      teamUploadJsonParser(req, res, next);
    } else if (
      req.path.startsWith('/api/code/') ||
      req.path === '/api/ai/providers/orchestrate'
    ) {
      codeStudioJsonParser(req, res, next);
    } else if (
      req.path === '/api/ai/chat' ||
      req.path === '/api/ai/chat/stream' ||
      req.path.startsWith('/api/groq/') ||
      req.path.startsWith('/api/team/') ||
      req.path === '/api/saved' ||
      req.path.startsWith('/api/projects') ||
      req.path.startsWith('/api/github') ||
      req.path.startsWith('/api/reviews')
    ) {
      workspaceJsonParser(req, res, next);
    } else {
      smallJsonParser(req, res, next);
    }
  });
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(cookieParser());

  // Allow verified origins (via APP_URL / ALLOWED_ORIGINS / forwarded host) for split-origin deployments
  app.use(['/api', '/auth/callback'], (req, res, next) => {
    const requestOrigin = req.headers.origin;
    if (requestOrigin && isAllowedRequestOrigin(requestOrigin, req)) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    next();
  });

  const isProduction =
    process.env['NODE_ENV'] === 'production' ||
    process.env['VERCEL_ENV'] === 'production';

  /**
   * CSRF protection for all cookie-authenticated and auth state mutations
   * (required because SameSite=None disables default browser SameSite CSRF guards).
   */
  function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({
        error: 'Request origin is not permitted by server security policy.',
      });
      return;
    }
    next();
  }

  /**
   * Server-side authentication guard for protected PRISM AI application routes.
   * Accepts both signed session cookies/tokens and cryptographic Firebase Auth Bearer ID tokens,
   * and atomically syncs the authenticated user into Cloud SQL PostgreSQL when enabled.
   */
  async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    let user = getSessionPublicUser(sid);

    if (!user) {
      const authHeader = req.headers.authorization;
      if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        const bearerToken = authHeader.slice(7).trim();
        const decoded = await verifyFirebaseBearerToken(bearerToken);
        const signInProvider = (decoded as { firebase?: { sign_in_provider?: string } } | null)?.firebase?.sign_in_provider;
        const isGitHub = signInProvider === 'github.com';
        const resolvedEmail =
          decoded?.email || (isGitHub && decoded?.uid ? `${decoded.uid}@users.noreply.github.com` : '');
        if (decoded && decoded.uid && resolvedEmail && (isGitHub || decoded.email_verified)) {
          const synced = await upsertOAuthUser({
            provider: isGitHub ? 'github' : 'google',
            providerUserId: decoded.uid,
            preferredId: decoded.uid,
            email: resolvedEmail,
            emailVerified: true,
            name:
              (typeof decoded.name === 'string' && decoded.name.trim()) ||
              resolvedEmail.split('@')[0] ||
              'Prism User',
            avatarUrl:
              typeof decoded.picture === 'string' && decoded.picture.startsWith('https://')
                ? decoded.picture
                : null,
          });
          user = toPublicUser(synced);
        }
      }
    }

    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    if (isCloudSqlConfigured()) {
      try {
        const sqlRepo = await getSqlRepo();
        await sqlRepo.syncSqlUser({
          uid: user.id,
          email: user.email,
          name: user.name,
        });
      } catch (err) {
        console.error('Failed to sync authenticated user to Cloud SQL:', err);
        res.status(500).json({ error: 'Unable to initialize user account storage.' });
        return;
      }
    }

    res.locals['user'] = user;
    next();
  }

  // ---------------------------------------------------------------------------
  // 0. Health & Deployment Diagnostics (no secrets exposed)
  // ---------------------------------------------------------------------------

  app.get(['/api', '/api/health'], (req, res) => {
    const storage = getStorageStatus();
    const aiStatus = getAiEngineStatus();
    res.json({
      ok: true,
      service: 'prism-ai-auth',
      runtime: process.env['VERCEL'] === '1' ? 'vercel-serverless' : 'node-express',
      origin: getAppUrl(req),
      storage,
      authSecretConfigured: isAuthSecretConfigured(),
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
      ai: {
        configured: aiStatus.configured,
        model: aiStatus.model,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // 1. Provider Readiness & Session Status Endpoints
  // ---------------------------------------------------------------------------

  app.get('/api/auth/providers', (req, res) => {
    const providers = getAllProviderStatuses(req);
    if (isFirebaseAdminConfigured() && providers.google) {
      providers.google = { ...providers.google, configured: true };
    }
    res.json({
      providers,
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
      storage: getStorageStatus(),
    });
  });

  app.get('/api/auth/me', async (req, res) => {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    const user = getSessionPublicUser(sid);
    if (!user) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({ authenticated: true, user });
  });

  // Protected server-side session verification endpoint for the PRISM AI app route
  app.get('/api/app/session', requireAuth, (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    res.json({
      authenticated: true,
      user,
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Real Server-Side OAuth 2.0 Flows (Google, GitHub, Apple, Microsoft)
  // ---------------------------------------------------------------------------

  app.get('/api/auth/oauth/:provider/url', (req, res) => {
    const rawProvider = String(req.params['provider'] || '').toLowerCase();
    if (!isOAuthProviderId(rawProvider)) {
      res.status(400).json({ error: 'Unsupported authentication provider.' });
      return;
    }

    const statuses = getAllProviderStatuses(req);
    const status = statuses[rawProvider];

    if (!isProviderConfigured(rawProvider)) {
      res.status(422).json({
        code: 'PROVIDER_NOT_CONFIGURED',
        provider: rawProvider,
        error: `${status.label} OAuth is not configured yet. Add ${status.requiredEnvVars.join(' and ')} to your server environment variables and register the callback URL below.`,
        requiredEnvVars: status.requiredEnvVars,
        callbackUrl: status.callbackUrl,
        docsUrl: status.docsUrl,
      });
      return;
    }

    const meta = getProviderMeta(rawProvider);
    const redirectUri = getRedirectUri(rawProvider, req);
    const { state, nonce, codeChallenge } = createOAuthState(
      rawProvider,
      meta.usePkce,
      redirectUri,
    );

    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...getCookieOptions(req, '/auth/callback'),
      maxAge: 10 * 60 * 1000,
    });

    const url = buildProviderAuthorizeUrl({
      provider: rawProvider,
      state,
      codeChallenge,
      req,
    });

    res.json({ url });
  });

  async function handleOAuthCallback(req: Request, res: Response): Promise<void> {
    await syncStoreFromRemote();
    const rawProvider = String(req.params['provider'] || '').toLowerCase();
    if (!isOAuthProviderId(rawProvider)) {
      res.status(400).type('html').send('Invalid OAuth provider.');
      return;
    }

    // Support both query parameters (Google, GitHub, Microsoft) and form_post body (Apple)
    const source = req.method === 'POST' ? (req.body as Record<string, unknown>) : req.query;
    const error = typeof source['error'] === 'string' ? source['error'] : undefined;
    const errorDesc =
      typeof source['error_description'] === 'string' ? source['error_description'] : undefined;
    const code = typeof source['code'] === 'string' ? source['code'] : undefined;
    const state = typeof source['state'] === 'string' ? source['state'] : undefined;
    const appleUserJson = typeof source['user'] === 'string' ? source['user'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions(req, '/auth/callback'));

    if (error) {
      const friendly =
        error === 'access_denied' || error === 'user_cancelled_authorize'
          ? 'Sign-in was cancelled.'
          : errorDesc || `Provider returned error: ${error}`;
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, rawProvider, friendly));
      return;
    }

    const stateCheck = await consumeOAuthState(rawProvider, state, stateNonce);
    if (!code || !stateCheck.valid) {
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            rawProvider,
            'Security verification failed (invalid or expired OAuth state). Please try again.',
          ),
        );
      return;
    }

    try {
      const profile = await exchangeCodeForProfile({
        provider: rawProvider,
        code,
        codeVerifier: stateCheck.codeVerifier,
        redirectUriOverride: stateCheck.redirectUri,
        appleUserJson,
        req,
      });

      const user = await upsertOAuthUser(profile);
      const sessionToken = await createSession(user.id);

      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, '/'),
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.status(200).type('html').send(renderOAuthCallbackHtml(true, rawProvider));
    } catch (err) {
      const safeErrMsg =
        err instanceof Error ? err.message : 'Unable to complete authentication with provider.';
      console.error(`OAuth callback error (${rawProvider}):`, safeErrMsg);
      // Never return 502/503/504: AI Studio's Nginx proxy intercepts those status codes
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, rawProvider, safeErrMsg));
    }
  }

  // Register BOTH with and without trailing slash, and both GET + POST (for Apple form_post)
  app.get(['/auth/callback/:provider', '/auth/callback/:provider/'], handleOAuthCallback);
  app.post(['/auth/callback/:provider', '/auth/callback/:provider/'], handleOAuthCallback);

  // ---------------------------------------------------------------------------
  // 3. Email/Password Signup, Verification, Login, Recovery & Logout
  // ---------------------------------------------------------------------------

  app.post('/api/auth/signup', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    if (!checkRateLimit(`signup:${ip}`, 15, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many sign-up attempts. Please wait a few minutes.' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword =
      typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Please enter your full name (2 to 80 characters).' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      res.status(400).json({ error: strength.reason });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const existing = findUserByEmail(email);
    if (existing) {
      res.status(409).json({
        code: 'ACCOUNT_EXISTS',
        error: 'An account with this email already exists. Please sign in instead.',
      });
      return;
    }

    try {
      const user = await createEmailUser({ name, email, password });
      const emailConfigured = isEmailDeliveryConfigured();

      // In production when RESEND_API_KEY/EMAIL_FROM are not configured yet,
      // authenticate the newly registered user directly rather than dead-ending them
      // on an undeliverable inbox link (while honestly keeping emailVerified: false).
      if (isProduction && !emailConfigured) {
        const sessionToken = await createSession(user.id);
        res.cookie(SESSION_COOKIE_NAME, sessionToken, {
          ...getCookieOptions(req, '/'),
          maxAge: 7 * 24 * 60 * 60 * 1000,
        });
        res.status(201).json({
          ok: true,
          requiresVerification: false,
          user: toPublicUser(user),
          sessionToken,
          email: user.email,
          emailDelivered: false,
          emailProviderConfigured: false,
        });
        return;
      }

      const verifyToken = await createActionToken(user, 'verify-email');
      const verifyUrl = `${getAppUrl(req)}/?verify=${encodeURIComponent(verifyToken)}#/auth`;

      const mailResult = await sendAuthEmail({
        to: user.email,
        subject: 'Verify your Prism AI account',
        text: `Welcome to Prism AI, ${user.name}.\n\nVerify your email address by visiting:\n${verifyUrl}\n\nThis link expires in 1 hour.`,
        html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0e1013;color:#f8fafc;border-radius:12px;">
          <h2 style="margin:0 0 12px;">Welcome to Prism AI</h2>
          <p style="color:#cbd5e1;line-height:1.6;">Hi ${escapeHtml(user.name)}, confirm your email address to activate your Prism AI account.</p>
          <p style="margin:24px 0;"><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#18181b;border:1px solid #52525b;color:#ffffff;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
          <p style="color:#94a3b8;font-size:12px;">This verification link expires in 1 hour.</p>
        </div>`,
      });

      res.status(201).json({
        ok: true,
        requiresVerification: true,
        email: user.email,
        emailDelivered: mailResult.delivered,
        emailProviderConfigured: mailResult.providerConfigured,
        ...(!isProduction && !mailResult.providerConfigured ? { previewVerifyUrl: verifyUrl } : {}),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'ACCOUNT_EXISTS') {
        res.status(409).json({
          code: 'ACCOUNT_EXISTS',
          error: 'An account with this email already exists. Please sign in instead.',
        });
        return;
      }
      console.error('Signup error:', err);
      res.status(500).json({ error: 'Unable to create account right now. Please try again.' });
    }
  });

  app.post('/api/auth/verify-email', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token) {
      res.status(400).json({ error: 'Verification token is required.' });
      return;
    }

    const record = await consumeActionToken(token, 'verify-email');
    if (!record) {
      res.status(400).json({ error: 'This verification link is invalid or has expired.' });
      return;
    }

    const user = await markUserEmailVerified(record.userId);
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const sessionToken = await createSession(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...getCookieOptions(req, '/'),
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.json({ ok: true, user: toPublicUser(user), sessionToken });
  });

  app.post('/api/auth/resend-verification', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    if (!checkRateLimit(`resend:${ip}`, 6, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many verification requests. Please wait a few minutes.' });
      return;
    }

    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    const emailConfigured = isEmailDeliveryConfigured();
    if (isProduction && !emailConfigured) {
      res.status(422).json({
        code: 'EMAIL_SERVICE_NOT_CONFIGURED',
        error:
          'Email delivery is not configured yet. Add RESEND_API_KEY and EMAIL_FROM in your deployment environment variables.',
      });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || user.emailVerified) {
      res.json({
        ok: true,
        emailDelivered: emailConfigured,
        emailProviderConfigured: emailConfigured,
        message: 'If an unverified account exists for that email, a fresh verification link has been sent.',
      });
      return;
    }

    const verifyToken = await createActionToken(user, 'verify-email');
    const verifyUrl = `${getAppUrl(req)}/?verify=${encodeURIComponent(verifyToken)}#/auth`;

    const mailResult = await sendAuthEmail({
      to: user.email,
      subject: 'Verify your Prism AI account',
      text: `Verify your Prism AI email address:\n${verifyUrl}\n\nThis link expires in 1 hour.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0e1013;color:#f8fafc;border-radius:12px;">
        <h2 style="margin:0 0 12px;">Verify your email</h2>
        <p style="color:#cbd5e1;line-height:1.6;">Click below to verify your Prism AI account.</p>
        <p style="margin:24px 0;"><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#18181b;border:1px solid #52525b;color:#ffffff;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
      </div>`,
    });

    res.json({
      ok: true,
      emailDelivered: mailResult.delivered,
      emailProviderConfigured: mailResult.providerConfigured,
      message: 'A new verification link has been generated.',
      ...(!isProduction && !mailResult.providerConfigured ? { previewVerifyUrl: verifyUrl } : {}),
    });
  });

  app.post('/api/auth/login', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!checkRateLimit(`login:${ip}:${email}`, 12, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
      return;
    }

    if (!isValidEmail(email) || !password) {
      res.status(400).json({ error: 'Please enter a valid email address and password.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user) {
      res.status(401).json({ error: 'Invalid email address or password.' });
      return;
    }

    if (!user.passwordHash) {
      const providerLabels = user.providers.map((p) => getProviderMeta(p.provider).label).join(' or ');
      res.status(400).json({
        error: providerLabels
          ? `This account uses ${providerLabels} sign-in. Please continue with ${providerLabels}, or use Forgot password to set an email password.`
          : 'Please sign in using your connected provider.',
      });
      return;
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email address or password.' });
      return;
    }

    const requireVerificationOnLogin = isEmailDeliveryConfigured() || !isProduction;
    if (requireVerificationOnLogin && !user.emailVerified) {
      res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED',
        email: user.email,
        error: 'Please verify your email address before signing in.',
      });
      return;
    }

    const sessionToken = await createSession(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...getCookieOptions(req, '/'),
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.json({ ok: true, user: toPublicUser(user), sessionToken });
  });

  app.post('/api/auth/forgot-password', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    if (!checkRateLimit(`forgot:${ip}`, 8, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many password recovery requests. Please wait a few minutes.' });
      return;
    }

    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const emailProviderConfigured = isEmailDeliveryConfigured();
    // In production, never return a reset token in the API response or claim an email was sent when Resend is unconfigured.
    if (isProduction && !emailProviderConfigured) {
      res.status(422).json({
        code: 'EMAIL_SERVICE_NOT_CONFIGURED',
        error:
          'Password recovery email delivery is not configured yet. Add RESEND_API_KEY and EMAIL_FROM in your deployment environment variables.',
      });
      return;
    }

    const user = findUserByEmail(email);
    let emailDelivered = false;
    let previewResetUrl: string | undefined;

    if (user) {
      const resetToken = await createActionToken(user, 'reset-password');
      const resetUrl = `${getAppUrl(req)}/?reset=${encodeURIComponent(resetToken)}#/auth`;

      const mailResult = await sendAuthEmail({
        to: user.email,
        subject: 'Reset your Prism AI password',
        text: `You requested a password reset for your Prism AI account.\n\nReset your password here:\n${resetUrl}\n\nThis link expires in 30 minutes.`,
        html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0e1013;color:#f8fafc;border-radius:12px;">
          <h2 style="margin:0 0 12px;">Reset your Prism AI password</h2>
          <p style="color:#cbd5e1;line-height:1.6;">Click the button below to choose a new password. This link expires in 30 minutes.</p>
          <p style="margin:24px 0;"><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#18181b;border:1px solid #52525b;color:#ffffff;text-decoration:none;font-weight:600;">Reset Password</a></p>
          <p style="color:#94a3b8;font-size:12px;">If you did not request this, you can safely ignore this message.</p>
        </div>`,
      });

      emailDelivered = mailResult.delivered;
      if (!isProduction && !emailProviderConfigured) {
        previewResetUrl = resetUrl;
      }
    }

    // Always return a uniform confirmation message to prevent account enumeration
    res.json({
      ok: true,
      emailDelivered,
      emailProviderConfigured,
      message:
        'If an account exists for that email address, we have sent a password recovery link.',
      ...(previewResetUrl ? { previewResetUrl } : {}),
    });
  });

  app.post('/api/auth/reset-password', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword =
      typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (!token) {
      res.status(400).json({ error: 'Password reset token is required.' });
      return;
    }

    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      res.status(400).json({ error: strength.reason });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const record = await consumeActionToken(token, 'reset-password');
    if (!record) {
      res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
      return;
    }

    const user = findUserById(record.userId);
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    await updateUserPassword(user.id, password);
    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, '/'));

    res.json({
      ok: true,
      message: 'Your password has been updated. You can now sign in with your new password.',
    });
  });

  app.post('/api/auth/guest', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const ip = getClientIp(req);
    if (!checkRateLimit(`guest:${ip}`, 30, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many guest sign-in requests. Please wait a few minutes.' });
      return;
    }

    try {
      const guestUser = await createGuestUser();
      const sessionToken = await createSession(guestUser.id);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, '/'),
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.status(201).json({ ok: true, user: toPublicUser(guestUser), sessionToken });
    } catch (err) {
      console.error('Guest sign-in error:', err);
      res.status(500).json({ error: 'Unable to create guest session right now. Please try again.' });
    }
  });

  app.post('/api/auth/firebase', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const ip = getClientIp(req);
    if (!checkRateLimit(`firebase_auth:${ip}`, 30, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
      return;
    }

    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken || idToken.length > 8192) {
      res.status(400).json({ error: 'A valid Firebase ID token is required.' });
      return;
    }

    let decoded;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Firebase token verification error:', msg);
      res.status(401).json({ error: 'Unable to verify Firebase credentials.' });
      return;
    }

    const signInProvider = (decoded as { firebase?: { sign_in_provider?: string } }).firebase?.sign_in_provider;
    const isGitHub = signInProvider === 'github.com';
    const oauthProvider: 'google' | 'github' = isGitHub ? 'github' : 'google';
    const resolvedEmail =
      (typeof decoded.email === 'string' && decoded.email.trim()) ||
      (isGitHub && decoded.uid ? `${decoded.uid}@users.noreply.github.com` : '');

    if (!decoded.uid || !resolvedEmail || (!isGitHub && decoded.email_verified !== true)) {
      res.status(401).json({
        error: isGitHub
          ? 'Unable to verify your GitHub account details.'
          : 'Please sign in with a verified Google account.',
      });
      return;
    }

    try {
      const displayName =
        (typeof decoded.name === 'string' && decoded.name.trim().slice(0, 80)) ||
        resolvedEmail.split('@')[0] ||
        'Prism User';
      const avatarUrl =
        typeof decoded.picture === 'string' && decoded.picture.startsWith('https://')
          ? decoded.picture
          : null;

      const user = await upsertOAuthUser({
        provider: oauthProvider,
        providerUserId: decoded.uid,
        preferredId: decoded.uid,
        email: resolvedEmail,
        emailVerified: Boolean(decoded.email_verified || isGitHub),
        name: displayName,
        avatarUrl,
      });

      if (isCloudSqlConfigured()) {
        const sqlRepo = await getSqlRepo();
        await sqlRepo.syncSqlUser({
          uid: user.id,
          email: user.email,
          name: user.name,
        });
      }

      const sessionToken = await createSession(user.id);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, '/'),
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.status(200).json({ ok: true, user: toPublicUser(user), sessionToken });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Firebase session initialization error:', msg);
      res.status(500).json({ error: 'Unable to establish authenticated session. Please try again.' });
    }
  });

  app.post('/api/auth/logout', requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    await destroySession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, '/'));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // 4. Protected PRISM AI Workspace, Gemini AI & Cloud SQL Persistence Endpoints
  // ---------------------------------------------------------------------------

  app.get('/api/workspace/summary', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      if (isCloudSqlConfigured()) {
        const sqlRepo = await getSqlRepo();
        const summary = await sqlRepo.sqlGetDashboardSummary(user.id, getAiEngineStatus());
        res.json({ ok: true, summary });
        return;
      }
      await syncWorkspaceFromRemote();
      const summary = getDashboardSummary(user.id, getAiEngineStatus());
      res.json({ ok: true, summary });
    } catch (err) {
      console.error('Summary fetch error:', err);
      res.status(500).json({ error: 'Unable to load workspace summary.' });
    }
  });

  // Live verified Gemini AI connection health check (cached & single-flight; refresh=1 bypasses cache within cooldown)
  app.get('/api/ai/health', requireAuth, async (req, res) => {
    const force = req.query['refresh'] === '1' || req.query['refresh'] === 'true';
    try {
      const health = await checkAiHealth({ force });
      res.json({ ok: true, health });
    } catch {
      res.status(503).json({
        ok: false,
        error: 'Unable to check AI service status right now.',
      });
    }
  });

  // Individual & All-Provider AI readiness (Gemini, Groq, OpenRouter, Cloudflare Workers AI)
  app.get('/api/ai/providers', requireAuth, async (req, res) => {
    const force = req.query['refresh'] === '1' || req.query['refresh'] === 'true';
    try {
      const providers = await getAllAiProviderStatuses(force);
      res.json({ ok: true, providers });
    } catch {
      res.status(503).json({ ok: false, error: 'Unable to verify AI provider readiness.' });
    }
  });

  // Execute a prompt across All Providers or a specific provider (Gemini, Groq, OpenRouter, Cloudflare)
  app.post('/api/ai/providers/orchestrate', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();

    if (!checkRateLimit(`ai_orch:${user.id}`, 25, 5 * 60 * 1000)) {
      res.status(429).json({
        error: 'Too many multi-provider requests in a short window. Please wait a moment.',
        code: 'RATE_LIMITED',
        retryable: true,
      });
      return;
    }

    const rawMode = typeof req.body?.providerMode === 'string' ? req.body.providerMode : 'gemini';
    const validModes: ProviderExecutionMode[] = [
      'all',
      'auto',
      'gemini',
      'groq',
      'sambanova',
      'openrouter',
      'mistral',
      'cloudflare',
      'nvidia',
    ];
    const providerMode: ProviderExecutionMode = validModes.includes(rawMode as ProviderExecutionMode)
      ? (rawMode as ProviderExecutionMode)
      : 'gemini';

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a message before sending.', code: 'EMPTY_PROMPT' });
      return;
    }
    if (prompt.length > 16000) {
      res.status(400).json({ error: 'Prompt is too long (maximum 16,000 characters).' });
      return;
    }

    const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const item of rawHistory.slice(-14)) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      const role = rec['role'] === 'user' || rec['role'] === 'assistant' ? rec['role'] : null;
      const content = typeof rec['content'] === 'string' ? rec['content'].trim() : '';
      if (role && content) history.push({ role, content: content.slice(0, 12000) });
    }

    const codeContext =
      typeof req.body?.codeContext === 'string' ? req.body.codeContext.trim().slice(0, 48000) : '';
    const systemPrompt = codeContext
      ? `You are PRISM AI inside an integrated code review and software engineering studio.\n\nActive Workspace Code Context:\n${codeContext}`
      : 'You are PRISM AI inside an integrated software engineering studio. Provide accurate, grounded engineering answers.';

    const conversationId =
      typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
        ? req.body.conversationId.trim()
        : null;
    const projectId =
      typeof req.body?.projectId === 'string' && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : null;
    const taskId =
      typeof req.body?.taskId === 'string' && req.body.taskId.trim()
        ? req.body.taskId.trim().slice(0, 80)
        : null;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    const promptArchiveId = await archiveSubmittedAiPrompt({
      user,
      rawPrompt: prompt,
      provider: providerMode,
      model: providerMode === 'gemini' ? getAiEngineStatus().model : providerMode,
      projectId,
      taskId,
    });

    try {
      const result = await orchestrateAiProviders({
        mode: providerMode,
        prompt,
        systemPrompt,
        history,
        signal: abortController.signal,
      });

      const modelLabel =
        providerMode === 'all'
          ? `All Providers (${result.providers.filter((p) => p.status === 'completed').map((p) => p.label).join(' + ')})`
          : result.providers[0]?.model || providerMode;

      const saved = useSql
        ? await (await getSqlRepo()).sqlAppendConversationExchange({
            uid: user.id,
            conversationId,
            projectId,
            mode: 'code',
            userPrompt: prompt,
            assistantReply: result.consolidatedText,
            model: modelLabel,
            durationMs: result.durationMs,
          })
        : await appendConversationExchange({
            userId: user.id,
            conversationId,
            priorMessages: history,
            projectId,
            mode: 'code',
            userPrompt: prompt,
            assistantReply: result.consolidatedText,
            model: modelLabel,
            durationMs: result.durationMs,
          });

      await finalizeArchivedAiPrompt(promptArchiveId, {
        executionStatus: 'Completed',
        provider: providerMode,
        model: modelLabel,
        conversationId: saved.conversation.id,
        assistantMessageId: saved.assistantMessage.id,
        responseText: result.consolidatedText,
        durationMs: result.durationMs,
      });

      res.json({
        ok: true,
        result,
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
      const errMsg = err instanceof Error ? err.message : 'Unable to execute AI provider request.';
      await finalizeArchivedAiPrompt(promptArchiveId, {
        executionStatus: 'Failed',
        errorMessage: errMsg,
      });
      if (err instanceof AiServiceError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable,
        });
        return;
      }
      console.error('Multi-provider orchestration error:', err);
      res.status(500).json({ error: 'Unable to execute AI provider request right now.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4b. PRISM Code Studio: Demo Sample, GitHub Import, Diff Parse, Multi-Agent Scan
  // ---------------------------------------------------------------------------

  app.get('/api/code/demo', requireAuth, (_req, res) => {
    res.json({
      ok: true,
      sourceLabel: 'PRISM Demo Vulnerable Python App',
      files: DEMO_VULNERABLE_FILES,
    });
  });

  app.post('/api/code/github/import', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`gh_import:${user.id}`, 15, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many GitHub imports. Please pause a moment.' });
      return;
    }

    const repository = typeof req.body?.repository === 'string' ? req.body.repository.trim() : '';
    const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : undefined;
    const rawPull = req.body?.pullNumber;
    const pullNumber =
      typeof rawPull === 'number' && Number.isInteger(rawPull) && rawPull > 0
        ? rawPull
        : typeof rawPull === 'string' && /^\d+$/.test(rawPull.trim())
          ? Number(rawPull.trim())
          : undefined;
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : undefined;

    if (!repository) {
      res.status(400).json({ error: 'Enter a GitHub URL or owner/repo.' });
      return;
    }

    try {
      const imported = await importGitHubRepository({ repository, branch, pullNumber, token });
      res.json({ ok: true, ...imported });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('GitHub import error:', err);
      res.status(502).json({ error: 'Unable to import repository from GitHub.' });
    }
  });

  app.post('/api/code/github/pr/publish', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`gh_publish:${user.id}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many PR publish requests. Please wait a moment.' });
      return;
    }

    const repository = typeof req.body?.repository === 'string' ? req.body.repository.trim() : '';
    const rawPull = req.body?.pullNumber;
    const pullNumber =
      typeof rawPull === 'number' && Number.isInteger(rawPull) && rawPull > 0
        ? rawPull
        : typeof rawPull === 'string' && /^\d+$/.test(rawPull.trim())
          ? Number(rawPull.trim())
          : 0;
    const humanApproved = req.body?.humanApproved === true;
    const summaryBody = typeof req.body?.summaryBody === 'string' ? req.body.summaryBody.trim() : '';
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : undefined;
    const rawComments = Array.isArray(req.body?.comments) ? req.body.comments : [];

    const comments: GitHubPrPublishCommentInput[] = [];
    for (const c of rawComments.slice(0, 25)) {
      if (!c || typeof c !== 'object') continue;
      const rec = c as Record<string, unknown>;
      const findingId = typeof rec['findingId'] === 'string' ? rec['findingId'].trim().slice(0, 64) : '';
      const filePath = typeof rec['filePath'] === 'string' ? rec['filePath'].trim().slice(0, 260) : '';
      const line = typeof rec['line'] === 'number' && Number.isInteger(rec['line']) && rec['line'] > 0 ? rec['line'] : 0;
      const body = typeof rec['body'] === 'string' ? rec['body'].trim().slice(0, 2000) : '';
      if (findingId && filePath && line > 0 && body) {
        comments.push({ findingId, filePath, line, body });
      }
    }

    if (!repository || !pullNumber) {
      res.status(400).json({ error: 'Repository and valid Pull Request number are required.' });
      return;
    }
    if (!humanApproved) {
      res.status(400).json({
        error: 'Human confirmation is required before posting PR review comments.',
        code: 'HUMAN_APPROVAL_REQUIRED',
      });
      return;
    }

    try {
      const result = await publishGitHubPrReview({
        repository,
        pullNumber,
        summaryBody: summaryBody || 'PRISM AI Multi-Agent Code Review summary.',
        comments,
        humanApproved,
        token,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('GitHub PR publish error:', err);
      res.status(502).json({ error: 'Unable to publish PR review comments right now.' });
    }
  });

  app.post('/api/code/github/webhook', async (req, res) => {
    const secret = (process.env['GITHUB_WEBHOOK_SECRET'] || '').trim();
    if (!secret || secret.length < 16) {
      res.status(503).json({
        error: 'GitHub webhook signature verification is not configured (GITHUB_WEBHOOK_SECRET missing).',
        code: 'WEBHOOK_NOT_CONFIGURED',
      });
      return;
    }

    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf8');
    const sigHeader = req.headers['x-hub-signature-256'];
    const sig = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;

    if (!verifyGitHubWebhookSignature(rawBody, sig, secret)) {
      res.status(401).json({ error: 'Invalid GitHub webhook signature.', code: 'INVALID_SIGNATURE' });
      return;
    }

    const eventHeader = req.headers['x-github-event'];
    const ghEvent = Array.isArray(eventHeader) ? eventHeader[0] : eventHeader;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'Invalid JSON webhook payload.' });
      return;
    }

    if (ghEvent !== 'pull_request') {
      res.json({ ok: true, ignored: true, event: ghEvent || 'unknown' });
      return;
    }

    const action = typeof payload['action'] === 'string' ? payload['action'] : '';
    if (action !== 'opened' && action !== 'synchronize' && action !== 'reopened') {
      res.json({ ok: true, ignored: true, action });
      return;
    }

    const repoObj = payload['repository'] as { full_name?: string } | undefined;
    const prObj = payload['pull_request'] as { number?: number } | undefined;
    const fullName = typeof repoObj?.full_name === 'string' ? repoObj.full_name : '';
    const prNum = typeof prObj?.number === 'number' ? prObj.number : 0;
    if (!fullName || !prNum) {
      res.status(400).json({ error: 'Missing repository or pull_request.number in webhook payload.' });
      return;
    }

    try {
      const imported = await importGitHubRepository({ repository: fullName, pullNumber: prNum });
      const report = await analyzeCodeProject({
        files: imported.files,
        sourceLabel: `${fullName} #${prNum}`,
        includeAiSummary: true,
      });
      res.json({
        ok: true,
        scanId: report.scanId,
        repository: fullName,
        pullNumber: prNum,
        summaryCounts: report.summaryCounts,
        overallSeverity: report.overallSeverity,
        publishedAutomatically: false,
        note: 'Automated PR scan completed safely without modifying or auto-approving PR.',
      });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('GitHub webhook scan error:', err);
      res.status(500).json({ error: 'Unable to analyze webhook pull request.' });
    }
  });

  app.post('/api/code/diff/parse', requireSameOrigin, requireAuth, async (req, res) => {
    const diffText = typeof req.body?.diffText === 'string' ? req.body.diffText : '';
    if (!diffText.trim()) {
      res.status(400).json({ error: 'Paste a unified git diff or code patch first.' });
      return;
    }
    const files = parseUnifiedDiffToFiles(diffText);
    res.json({ ok: true, files });
  });

  app.post('/api/code/analyze', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    await syncWorkspaceFromRemote();

    if (!checkRateLimit(`code_scan:${user.id}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many code review scans. Please pause a moment.' });
      return;
    }

    const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
    const files = rawFiles
      .filter(
        (f: unknown): f is { path: string; content: string; changed?: boolean; changedLines?: number[] } =>
          typeof f === 'object' &&
          f !== null &&
          typeof (f as Record<string, unknown>)['path'] === 'string' &&
          typeof (f as Record<string, unknown>)['content'] === 'string',
      )
      .slice(0, 80);

    if (files.length === 0) {
      res.status(400).json({ error: 'Import or open at least one code file before running review.' });
      return;
    }

    const sourceLabel =
      typeof req.body?.sourceLabel === 'string' && req.body.sourceLabel.trim()
        ? req.body.sourceLabel.trim().slice(0, 120)
        : 'Active Workspace';
    const includeAiSummary = req.body?.includeAiSummary !== false;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const report = await analyzeCodeProject({
        files,
        sourceLabel,
        includeAiSummary,
        signal: abortController.signal,
      });

      await saveUserCodeReview(user.id, {
        scanId: report.scanId,
        sourceLabel: report.sourceLabel,
        analyzedAt: report.analyzedAt,
        durationMs: report.durationMs,
        filesScanned: report.filesScanned,
        summaryCounts: report.summaryCounts,
        ...(report.aiSummary ? { aiSummary: report.aiSummary } : {}),
      });

      res.json({ ok: true, report });
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      console.error('Code analysis error:', err);
      res.status(500).json({ error: 'Unable to complete code review scan.' });
    }
  });

  app.post('/api/code/fix', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`code_fix:${user.id}`, 60, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many fix generation requests. Please pause a moment.' });
      return;
    }

    const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath.trim() : '';
    const fileContent = typeof req.body?.fileContent === 'string' ? req.body.fileContent : '';
    const finding = req.body?.finding as Record<string, unknown> | undefined;
    const regenerate = Boolean(req.body?.regenerate);
    const previousFixedSnippet =
      typeof req.body?.previousFixedSnippet === 'string'
        ? req.body.previousFixedSnippet.slice(0, 6_000)
        : undefined;
    const previousExplanation =
      typeof req.body?.previousExplanation === 'string'
        ? req.body.previousExplanation.slice(0, 1_000)
        : undefined;
    const instruction =
      typeof req.body?.instruction === 'string' ? req.body.instruction.slice(0, 500) : undefined;
    const attempt = Number.isFinite(Number(req.body?.attempt))
      ? Math.max(1, Math.min(10, Math.round(Number(req.body.attempt))))
      : undefined;

    if (!filePath || !fileContent || !finding || typeof finding['title'] !== 'string') {
      res.status(400).json({ error: 'File content and finding details are required to generate a fix.' });
      return;
    }

    const validSeverities: CodeFindingSeverity[] = ['critical', 'high', 'medium', 'low'];
    const severity: CodeFindingSeverity = validSeverities.includes(finding['severity'] as CodeFindingSeverity)
      ? (finding['severity'] as CodeFindingSeverity)
      : 'medium';

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const fix = await generateCodeFixSuggestion({
        filePath,
        fileContent: fileContent.slice(0, 90_000),
        finding: {
          id: typeof finding['id'] === 'string' ? finding['id'] : 'fnd',
          ruleId: typeof finding['ruleId'] === 'string' ? finding['ruleId'] : 'RULE',
          title: finding['title'],
          description: typeof finding['description'] === 'string' ? finding['description'] : '',
          severity,
          startLine: Math.max(1, Number(finding['startLine']) || 1),
          endLine: Math.max(1, Number(finding['endLine']) || Number(finding['startLine']) || 1),
          recommendation:
            typeof finding['recommendation'] === 'string' ? finding['recommendation'] : '',
        },
        regenerate,
        previousFixedSnippet,
        previousExplanation,
        instruction,
        attempt,
        signal: abortController.signal,
      });

      res.json({ ok: true, fix });
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, retryable: err.retryable });
        return;
      }
      console.error('Code fix generation error:', err);
      res.status(500).json({ error: 'Unable to generate a code fix right now.' });
    }
  });

  app.get('/api/code/reviews', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      await syncWorkspaceFromRemote();
      res.json({ ok: true, reviews: listUserCodeReviews(user.id) });
    } catch (err) {
      console.error('List code reviews error:', err);
      res.status(500).json({ error: 'Unable to load review history.' });
    }
  });

  app.delete('/api/code/reviews/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const scanId = String(req.params['id'] || '');
    try {
      await syncWorkspaceFromRemote();
      const deleted = await deleteUserCodeReview(user.id, scanId);
      if (!deleted) {
        res.status(404).json({ error: 'Review record not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete code review error:', err);
      res.status(500).json({ error: 'Unable to delete review record.' });
    }
  });

  app.post('/api/ai/chat', requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const requestId = createAiRequestId();
    res.setHeader('X-Request-Id', requestId);

    if (!checkRateLimit(`ai_chat:${user.id}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({
        error: 'Too many AI requests in a short window. Please pause a moment.',
        code: 'RATE_LIMITED',
        retryable: true,
        requestId,
      });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a message before sending.', code: 'EMPTY_PROMPT', requestId });
      return;
    }
    if (prompt.length > 16000) {
      res.status(400).json({ error: 'Prompt is too long (maximum 16,000 characters).', code: 'PROMPT_TOO_LONG', requestId });
      return;
    }

    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : 'general';
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : 'fast';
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

    const rawClientHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const clientHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const item of rawClientHistory.slice(-24)) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      const role = rec['role'] === 'user' || rec['role'] === 'assistant' ? rec['role'] : null;
      const content = typeof rec['content'] === 'string' ? rec['content'].trim() : '';
      if (!role || !content) continue;
      clientHistory.push({ role, content: content.slice(0, 24000) });
    }
    const conversationTitle =
      typeof req.body?.conversationTitle === 'string' ? req.body.conversationTitle.trim() : undefined;

    let existingConv = null;
    try {
      if (conversationId) {
        existingConv = useSql
          ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId)
          : getUserConversation(user.id, conversationId);
        if (!existingConv && useSql) {
          res.status(404).json({ error: 'Conversation not found.', code: 'CONVERSATION_NOT_FOUND', requestId });
          return;
        }
      }
    } catch (err) {
      console.error('Conversation lookup error:', err);
      res.status(500).json({ error: 'Unable to load conversation.', requestId });
      return;
    }

    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    try {
      if (resolvedProjectId) {
        const proj = useSql
          ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId)
          : getUserProject(user.id, resolvedProjectId);
        if (!proj && useSql) {
          res.status(404).json({ error: 'Selected project not found.', code: 'PROJECT_NOT_FOUND', requestId });
          return;
        }
        if (proj) {
          projectContext = {
            name: proj.name,
            description: proj.description,
            notes: proj.notes,
          };
        }
      }
    } catch (err) {
      console.error('Project lookup error:', err);
      res.status(500).json({ error: 'Unable to load selected project.', requestId });
      return;
    }

    const attachments = await resolveChatAttachmentsWithImport(user.id, req.body, res, requestId);
    if (!attachments) return;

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

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const preferredRaw =
      typeof req.body?.preferredProvider === 'string' ? req.body.preferredProvider.trim().toLowerCase() : 'auto';
    const preferredProvider: ChatProviderChoice =
      preferredRaw === 'auto' || isValidManagedProviderId(preferredRaw) ? (preferredRaw as ChatProviderChoice) : 'auto';

    const promptArchiveId = await archiveSubmittedAiPrompt({
      user,
      rawPrompt: prompt,
      provider: preferredProvider === 'auto' ? 'gemini' : preferredProvider,
      model:
        MANAGED_PROVIDERS.find((p) => p.id === (preferredProvider === 'auto' ? 'gemini' : preferredProvider))
          ?.model || getAiEngineStatus().model,
      projectId: resolvedProjectId,
      taskId,
    });

    try {
      const reply = await executeChatWithFallbackChain({
        prompt,
        mode,
        speed,
        history,
        attachments,
        projectContext,
        preferredProvider,
        signal: abortController.signal,
        requestId,
        endpoint: '/api/ai/chat',
      });

      const saved = useSql
        ? await (await getSqlRepo()).sqlAppendConversationExchange({
            uid: user.id,
            conversationId: existingConv?.id ?? null,
            replaceFromMessageId,
            projectId: resolvedProjectId,
            mode,
            userPrompt: prompt,
            attachmentNames: attachments.map((a) => a.name),
            assistantReply: reply.text,
            model: reply.model,
            durationMs: reply.durationMs,
            tokensUsed: reply.tokensUsed,
          })
        : await appendConversationExchange({
            userId: user.id,
            conversationId: existingConv?.id ?? conversationId ?? null,
            conversationTitle,
            priorMessages: existingConv ? undefined : clientHistory,
            replaceFromMessageId,
            projectId: resolvedProjectId,
            mode,
            userPrompt: prompt,
            attachmentNames: attachments.map((a) => a.name),
            assistantReply: reply.text,
            model: reply.model,
            providerId: reply.providerId,
            providerBadge: reply.badgeText,
            switchedFromProvider: reply.switchedFromProvider,
            durationMs: reply.durationMs,
            tokensUsed: reply.tokensUsed,
          });

      await finalizeArchivedAiPrompt(promptArchiveId, {
        executionStatus: 'Completed',
        provider: reply.providerId,
        model: reply.model,
        conversationId: saved.conversation.id,
        assistantMessageId: saved.assistantMessage.id,
        responseText: reply.text,
        durationMs: reply.durationMs,
        tokensUsed: reply.tokensUsed,
      });

      const enrichedAssistant = {
        ...saved.assistantMessage,
        providerId: reply.providerId,
        providerBadge: reply.badgeText,
        switchedFromProvider: reply.switchedFromProvider,
      };

      res.json({
        ok: true,
        requestId: reply.requestId,
        reply: {
          text: reply.text,
          providerId: reply.providerId,
          providerLabel: reply.providerLabel,
          badgeText: reply.badgeText,
          model: reply.model,
          durationMs: reply.durationMs,
          tokensUsed: reply.tokensUsed,
          switchedFromProvider: reply.switchedFromProvider,
          fallbackEvents: reply.fallbackEvents,
        },
        conversation: saved.conversation,
        userMessage: saved.userMessage,
        assistantMessage: enrichedAssistant,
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
      const errMsg = err instanceof Error ? err.message : 'PRISM AI request failed.';
      await finalizeArchivedAiPrompt(promptArchiveId, {
        executionStatus: 'Failed',
        errorMessage: errMsg,
      });
      if (err instanceof AiServiceError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          requestId,
        });
        return;
      }
      console.error('Unexpected AI route error:', err);
      res.status(500).json({ error: 'PRISM AI could not process your request right now.', requestId });
    }
  });

  app.post('/api/ai/chat/stream', requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const requestId = createAiRequestId();
    res.setHeader('X-Request-Id', requestId);

    if (!checkRateLimit(`ai_chat:${user.id}`, 45, 5 * 60 * 1000)) {
      res.status(429).json({
        error: 'Too many AI requests in a short window. Please pause a moment.',
        code: 'RATE_LIMITED',
        retryable: true,
        requestId,
      });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a message before sending.', code: 'EMPTY_PROMPT', requestId });
      return;
    }
    if (prompt.length > 16000) {
      res.status(400).json({ error: 'Prompt is too long (maximum 16,000 characters).', code: 'PROMPT_TOO_LONG', requestId });
      return;
    }

    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : 'general';
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : 'fast';
    const voiceMode = req.body?.voiceMode === true;
    const preferredRaw =
      typeof req.body?.preferredProvider === 'string'
        ? req.body.preferredProvider.trim().toLowerCase()
        : 'auto';
    const preferredProvider: ChatProviderChoice =
      preferredRaw === 'auto' || isValidManagedProviderId(preferredRaw)
        ? (preferredRaw as ChatProviderChoice)
        : 'auto';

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

    const rawClientHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const clientHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const item of rawClientHistory.slice(-24)) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      const role = rec['role'] === 'user' || rec['role'] === 'assistant' ? rec['role'] : null;
      const content = typeof rec['content'] === 'string' ? rec['content'].trim() : '';
      if (!role || !content) continue;
      clientHistory.push({ role, content: content.slice(0, 24000) });
    }
    const conversationTitle =
      typeof req.body?.conversationTitle === 'string' ? req.body.conversationTitle.trim() : undefined;

    let existingConv = null;
    try {
      if (conversationId) {
        existingConv = useSql
          ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId)
          : getUserConversation(user.id, conversationId);
        if (!existingConv && useSql) {
          res.status(404).json({ error: 'Conversation not found.', code: 'CONVERSATION_NOT_FOUND', requestId });
          return;
        }
      }
    } catch (err) {
      console.error('Stream conversation lookup error:', err);
      res.status(500).json({ error: 'Unable to load conversation.', requestId });
      return;
    }

    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    try {
      if (resolvedProjectId) {
        const proj = useSql
          ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId)
          : getUserProject(user.id, resolvedProjectId);
        if (!proj && useSql) {
          res.status(404).json({ error: 'Selected project not found.', code: 'PROJECT_NOT_FOUND', requestId });
          return;
        }
        if (proj) {
          projectContext = {
            name: proj.name,
            description: proj.description,
            notes: proj.notes,
          };
        }
      }
    } catch (err) {
      console.error('Stream project lookup error:', err);
      res.status(500).json({ error: 'Unable to load selected project.', requestId });
      return;
    }

    const attachments = await resolveChatAttachmentsWithImport(user.id, req.body, res, requestId);
    if (!attachments) return;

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

    const initialProvider = preferredProvider === 'auto' ? 'gemini' : preferredProvider;
    const promptArchiveId = await archiveSubmittedAiPrompt({
      user,
      rawPrompt: prompt,
      provider: voiceMode ? 'gemini-voice' : initialProvider,
      model: MANAGED_PROVIDERS.find((p) => p.id === initialProvider)?.model || getAiEngineStatus().model,
      projectId: resolvedProjectId,
      taskId,
    });

    const streamStartedAt = Date.now();
    const geminiMeta = MANAGED_PROVIDERS.find((p) => p.id === 'gemini')!;

    try {
      const geminiRuntime = await resolveProviderRuntimeConfig('gemini');
      const shouldTryLiveGeminiStream =
        (preferredProvider === 'auto' || preferredProvider === 'gemini') &&
        geminiRuntime.enabled &&
        Boolean(geminiRuntime.apiKey);

      let emittedVisibleText = false;
      let resolvedText = '';
      let resolvedThoughts = '';
      let resolvedModel = geminiMeta.model;
      let resolvedProviderId: string = 'gemini';
      let resolvedProviderBadge: string = geminiMeta.badgeText;
      let resolvedSwitchedFrom: string | null = null;
      let resolvedSteps: Array<{
        id: string;
        label: string;
        detail?: string;
        status: 'running' | 'done';
        durationMs?: number;
      }> = [];
      let resolvedDurationMs = 0;
      let resolvedTokensUsed: number | undefined;
      let resolvedAborted = false;
      let geminiStreamFailedPreOutput = false;

      if (shouldTryLiveGeminiStream) {
        try {
          const result = await streamPrismReply({
            prompt,
            mode,
            speed,
            voiceMode,
            history,
            attachments,
            projectContext,
            apiKeyOverride: geminiRuntime.apiKey || undefined,
            signal: abortController.signal,
            requestId,
            endpoint: '/api/ai/chat/stream',
            onEvent: (ev) => {
              if (ev.type === 'delta' && ev.text.length > 0) {
                emittedVisibleText = true;
              }
              sendSse(ev as unknown as Record<string, unknown>);
            },
          });

          if (result.text) {
            recordProviderRuntimeOutcome('gemini', { ok: true, latencyMs: result.durationMs });
            resolvedText = result.text;
            resolvedThoughts = result.thoughts || '';
            resolvedModel = result.model;
            resolvedProviderId = 'gemini';
            resolvedProviderBadge = geminiMeta.badgeText;
            resolvedSwitchedFrom = null;
            resolvedSteps = result.processSteps;
            resolvedDurationMs = result.durationMs;
            resolvedTokensUsed = result.usage?.totalTokens > 0 ? result.usage.totalTokens : undefined;
            resolvedAborted = result.aborted;
          } else if (result.aborted) {
            resolvedAborted = true;
            resolvedDurationMs = result.durationMs;
          } else {
            geminiStreamFailedPreOutput = !emittedVisibleText;
          }
        } catch (geminiErr) {
          if (abortController.signal.aborted || (emittedVisibleText && preferredProvider !== 'auto')) {
            throw geminiErr;
          }
          const msg = geminiErr instanceof Error ? geminiErr.message : 'Gemini busy';
          recordProviderRuntimeOutcome('gemini', {
            ok: false,
            latencyMs: Date.now() - streamStartedAt,
            error: msg,
          });
          geminiStreamFailedPreOutput = true;
        }
      }

      if (!resolvedText && !resolvedAborted) {
        const remainingMs = Math.max(15_000, 90_000 - (Date.now() - streamStartedAt));
        if (geminiStreamFailedPreOutput) {
          sendSse({
            type: 'status',
            message: 'Gemini busy... switching to Groq...',
            activeProvider: 'groq',
          });
        } else if (preferredProvider === 'auto' && (!geminiRuntime.enabled || !geminiRuntime.apiKey)) {
          sendSse({
            type: 'status',
            message: !geminiRuntime.enabled
              ? 'Gemini disabled... switching to Groq...'
              : 'Gemini unavailable... switching to Groq...',
            activeProvider: 'groq',
          });
        }

        const chainResult = await executeChatWithFallbackChain({
          prompt,
          mode,
          speed,
          voiceMode,
          history,
          attachments,
          projectContext,
          preferredProvider,
          skipProviders: geminiStreamFailedPreOutput ? ['gemini'] : [],
          timeoutBudgetMs: remainingMs,
          signal: abortController.signal,
          requestId,
          endpoint: '/api/ai/chat/stream',
          onStatus: (message, activeProvider) => {
            sendSse({ type: 'status', message, activeProvider });
          },
        });

        resolvedText = chainResult.text;
        resolvedModel = chainResult.model;
        resolvedProviderId = chainResult.providerId;
        resolvedProviderBadge = chainResult.badgeText;
        resolvedSwitchedFrom =
          chainResult.switchedFromProvider || (geminiStreamFailedPreOutput ? 'gemini' : null);
        resolvedDurationMs = Date.now() - streamStartedAt;
        resolvedTokensUsed = chainResult.tokensUsed;

        sendSse({
          type: 'step',
          step: {
            id: 'fallback',
            label: `Answered via ${chainResult.providerLabel}`,
            detail: resolvedSwitchedFrom ? `Auto-switched from ${resolvedSwitchedFrom}` : 'Direct route',
            status: 'done',
            durationMs: resolvedDurationMs,
          },
        });
        sendSse({ type: emittedVisibleText ? 'replace' : 'delta', text: resolvedText });
      }

      if (resolvedText) {
        const saved = useSql
          ? await (await getSqlRepo()).sqlAppendConversationExchange({
              uid: user.id,
              conversationId: existingConv?.id ?? null,
              replaceFromMessageId,
              projectId: resolvedProjectId,
              mode,
              userPrompt: prompt,
              attachmentNames: attachments.map((a) => a.name),
              assistantReply: resolvedText,
              model: resolvedModel,
              processSteps: resolvedSteps,
              thoughts: resolvedThoughts || undefined,
              durationMs: resolvedDurationMs,
              tokensUsed: resolvedTokensUsed,
            })
          : await appendConversationExchange({
              userId: user.id,
              conversationId: existingConv?.id ?? conversationId ?? null,
              conversationTitle,
              priorMessages: existingConv ? undefined : clientHistory,
              replaceFromMessageId,
              projectId: resolvedProjectId,
              mode,
              userPrompt: prompt,
              attachmentNames: attachments.map((a) => a.name),
              assistantReply: resolvedText,
              model: resolvedModel,
              providerId: resolvedProviderId,
              providerBadge: resolvedProviderBadge,
              switchedFromProvider: resolvedSwitchedFrom,
              processSteps: resolvedSteps,
              thoughts: resolvedThoughts || undefined,
              durationMs: resolvedDurationMs,
              tokensUsed: resolvedTokensUsed,
            });

        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: resolvedAborted ? 'Cancelled' : 'Completed',
          provider: voiceMode ? 'gemini-voice' : resolvedProviderId,
          model: resolvedModel,
          conversationId: saved.conversation.id,
          assistantMessageId: saved.assistantMessage.id,
          responseText: resolvedText,
          durationMs: resolvedDurationMs,
          tokensUsed: resolvedTokensUsed,
        });

        const enrichedAssistant = {
          ...saved.assistantMessage,
          providerId: resolvedProviderId,
          providerBadge: resolvedProviderBadge,
          switchedFromProvider: resolvedSwitchedFrom,
        };

        sendSse({
          type: 'done',
          requestId,
          aborted: resolvedAborted,
          durationMs: resolvedDurationMs,
          providerId: resolvedProviderId,
          providerBadge: resolvedProviderBadge,
          switchedFromProvider: resolvedSwitchedFrom,
          conversation: saved.conversation,
          userMessage: saved.userMessage,
          assistantMessage: enrichedAssistant,
        });
      } else if (!resolvedAborted) {
        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Failed',
          errorMessage: 'AI returned an invalid response.',
        });
        sendSse({
          type: 'error',
          error: 'AI returned an invalid response. Please retry.',
          code: 'INVALID_AI_RESPONSE',
          retryable: true,
          status: 502,
          requestId,
        });
      } else {
        await finalizeArchivedAiPrompt(promptArchiveId, {
          executionStatus: 'Cancelled',
          durationMs: resolvedDurationMs,
          errorMessage: 'Generation stopped by user.',
        });
        sendSse({
          type: 'done',
          requestId,
          aborted: true,
          durationMs: resolvedDurationMs,
        });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'AI service temporarily unavailable.';
      await finalizeArchivedAiPrompt(promptArchiveId, {
        executionStatus: 'Failed',
        errorMessage: errMsg,
      });
      if (err instanceof AiServiceError) {
        sendSse({
          type: 'error',
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          status: err.status,
          requestId,
        });
      } else {
        console.error('Unexpected AI stream route error:', err);
        sendSse({
          type: 'error',
          error: 'AI service temporarily unavailable. Please retry.',
          code: 'AI_UPSTREAM_UNAVAILABLE',
          retryable: true,
          status: 503,
          requestId,
        });
      }
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Projects CRUD
  app.get('/api/projects', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, projects: await (await getSqlRepo()).sqlListProjects(user.id) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, projects: listUserProjects(user.id) });
    } catch (err) {
      console.error('List projects error:', err);
      res.status(500).json({ error: 'Unable to load projects.' });
    }
  });

  app.post('/api/projects', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : '';

    if (name.length < 1 || name.length > 80) {
      res.status(400).json({ error: 'Project name must be between 1 and 80 characters.' });
      return;
    }

    try {
      if (isCloudSqlConfigured()) {
        const project = await (await getSqlRepo()).sqlCreateProject(user.id, { name, description, notes });
        res.status(201).json({ ok: true, project });
        return;
      }
      await syncWorkspaceFromRemote();
      const project = await createUserProject(user.id, { name, description, notes });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      if (err instanceof Error && err.message === 'PROJECT_LIMIT_REACHED') {
        res.status(400).json({ error: 'Maximum number of projects reached.' });
        return;
      }
      console.error('Create project error:', err);
      res.status(500).json({ error: 'Unable to create project.' });
    }
  });

  app.patch('/api/projects/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const projectId = String(req.params['id'] || '');
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;

    if (name !== undefined && (name.trim().length < 1 || name.trim().length > 80)) {
      res.status(400).json({ error: 'Project name must be between 1 and 80 characters.' });
      return;
    }

    try {
      const updated = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlUpdateProject(user.id, projectId, { name, description, notes })
        : (await syncWorkspaceFromRemote(),
          await updateUserProject(user.id, projectId, { name, description, notes }));
      if (!updated) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({ ok: true, project: updated });
    } catch (err) {
      console.error('Update project error:', err);
      res.status(500).json({ error: 'Unable to update project.' });
    }
  });

  app.delete('/api/projects/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const projectId = String(req.params['id'] || '');
    try {
      const deleted = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlDeleteProject(user.id, projectId)
        : (await syncWorkspaceFromRemote(), await deleteUserProject(user.id, projectId));
      if (!deleted) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete project error:', err);
      res.status(500).json({ error: 'Unable to delete project.' });
    }
  });

  // Conversations & History CRUD
  app.get('/api/conversations', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const q = typeof req.query['q'] === 'string' ? req.query['q'] : undefined;
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, conversations: await (await getSqlRepo()).sqlListConversations(user.id, q) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, conversations: listUserConversations(user.id, q) });
    } catch (err) {
      console.error('List conversations error:', err);
      res.status(500).json({ error: 'Unable to load conversations.' });
    }
  });

  app.get('/api/conversations/:id', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const convId = String(req.params['id'] || '');
    try {
      const conv = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlGetConversation(user.id, convId)
        : (await syncWorkspaceFromRemote(), getUserConversation(user.id, convId));
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ ok: true, conversation: conv });
    } catch (err) {
      console.error('Get conversation error:', err);
      res.status(500).json({ error: 'Unable to load conversation.' });
    }
  });

  app.delete('/api/conversations/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const convId = String(req.params['id'] || '');
    try {
      const deleted = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlDeleteConversation(user.id, convId)
        : (await syncWorkspaceFromRemote(), await deleteUserConversation(user.id, convId));
      if (!deleted) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete conversation error:', err);
      res.status(500).json({ error: 'Unable to delete conversation.' });
    }
  });

  app.delete('/api/history', requireSameOrigin, requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const deletedCount = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlClearUserConversations(user.id)
        : (await syncWorkspaceFromRemote(), await clearUserConversations(user.id));
      res.json({ ok: true, deletedCount });
    } catch (err) {
      console.error('Clear history error:', err);
      res.status(500).json({ error: 'Unable to clear conversation history.' });
    }
  });

  // Saved Items CRUD
  app.get('/api/saved', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, items: await (await getSqlRepo()).sqlListSavedItems(user.id) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, items: listUserSavedItems(user.id) });
    } catch (err) {
      console.error('List saved items error:', err);
      res.status(500).json({ error: 'Unable to load saved items.' });
    }
  });

  app.post('/api/saved', requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const conversationId =
      typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
        ? req.body.conversationId.trim()
        : null;
    const projectId =
      typeof req.body?.projectId === 'string' && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : null;

    if (!content) {
      res.status(400).json({ error: 'Content is required to save an item.' });
      return;
    }

    try {
      if (projectId) {
        const proj = useSql
          ? await (await getSqlRepo()).sqlGetProject(user.id, projectId)
          : getUserProject(user.id, projectId);
        if (!proj) {
          res.status(404).json({ error: 'Referenced project not found.' });
          return;
        }
      }
      if (conversationId) {
        const conv = useSql
          ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId)
          : getUserConversation(user.id, conversationId);
        if (!conv) {
          res.status(404).json({ error: 'Referenced conversation not found.' });
          return;
        }
      }

      const item = useSql
        ? await (await getSqlRepo()).sqlCreateSavedItem(user.id, {
            title: title || content.slice(0, 60),
            content,
            conversationId,
            projectId,
          })
        : await createUserSavedItem(user.id, {
            title: title || content.slice(0, 60),
            content,
            conversationId,
            projectId,
          });
      res.status(201).json({ ok: true, item });
    } catch (err) {
      console.error('Create saved item error:', err);
      res.status(500).json({ error: 'Unable to save item.' });
    }
  });

  app.delete('/api/saved/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const itemId = String(req.params['id'] || '');
    try {
      const deleted = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlDeleteSavedItem(user.id, itemId)
        : (await syncWorkspaceFromRemote(), await deleteUserSavedItem(user.id, itemId));
      if (!deleted) {
        res.status(404).json({ error: 'Saved item not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete saved item error:', err);
      res.status(500).json({ error: 'Unable to delete saved item.' });
    }
  });

  // Settings & Preferences
  app.get('/api/settings', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const preferences = isCloudSqlConfigured()
        ? await (await getSqlRepo()).sqlGetUserPreferences(user.id)
        : (await syncWorkspaceFromRemote(), getUserPreferences(user.id));
      res.json({
        ok: true,
        preferences,
        aiStatus: getAiEngineStatus(),
      });
    } catch (err) {
      console.error('Fetch settings error:', err);
      res.status(500).json({ error: 'Unable to load settings.' });
    }
  });

  app.patch('/api/settings', requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;

    const theme = req.body?.theme === 'light' || req.body?.theme === 'dark' ? req.body.theme : undefined;
    const defaultProjectId =
      req.body?.defaultProjectId === null
        ? null
        : typeof req.body?.defaultProjectId === 'string'
          ? req.body.defaultProjectId.trim() || null
          : undefined;

    try {
      if (defaultProjectId) {
        const proj = useSql
          ? await (await getSqlRepo()).sqlGetProject(user.id, defaultProjectId)
          : getUserProject(user.id, defaultProjectId);
        if (!proj) {
          res.status(404).json({ error: 'Selected default project not found.' });
          return;
        }
      }

      let nextName: string | undefined;
      if (typeof req.body?.name === 'string') {
        const trimmed = req.body.name.trim();
        if (trimmed.length < 2 || trimmed.length > 80) {
          res.status(400).json({ error: 'Display name must be between 2 and 80 characters.' });
          return;
        }
        nextName = trimmed;
      }

      const preferences = useSql
        ? await (await getSqlRepo()).sqlUpdateUserPreferences(user.id, {
            ...(theme ? { theme } : {}),
            ...(defaultProjectId !== undefined ? { defaultProjectId } : {}),
            ...(nextName ? { name: nextName } : {}),
          })
        : await updateUserPreferences(user.id, {
            ...(theme ? { theme } : {}),
            ...(defaultProjectId !== undefined ? { defaultProjectId } : {}),
          });

      let updatedUser: PublicUser = user;
      if (nextName) {
        const stored = await updateUserProfileName(user.id, nextName);
        if (stored) {
          updatedUser = toPublicUser(stored);
          const freshToken = await createSession(stored.id);
          res.cookie(SESSION_COOKIE_NAME, freshToken, {
            ...getCookieOptions(req, '/'),
            maxAge: 7 * 24 * 60 * 60 * 1000,
          });
        } else {
          updatedUser = { ...user, name: nextName };
        }
      }

      res.json({ ok: true, preferences, user: updatedUser });
    } catch (err) {
      console.error('Update settings error:', err);
      res.status(500).json({ error: 'Unable to update settings.' });
    }
  });

  // -------------------------------------------------------------------------
  // GitHub OAuth & Repository/PR Integration (Server-Side Token Isolation)
  // -------------------------------------------------------------------------

  app.get('/api/github/status', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const status = await getGitHubConnectionStatus(user.id, req);
      res.json(status);
    } catch (err) {
      console.error('GitHub status error:', err);
      res.status(500).json({ error: 'Failed to inspect GitHub connection status.' });
    }
  });

  app.get('/api/github/oauth/url', requireAuth, (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const { url, stateNonce, callbackUrl } = buildGitHubConnectUrl(req, user.id);
      res.cookie(GITHUB_STATE_COOKIE, stateNonce, {
        ...getCookieOptions(req, '/api/github'),
        maxAge: 10 * 60 * 1000,
      });
      res.json({ url, callbackUrl });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to initialize GitHub connection.' });
    }
  });

  app.get('/api/github/callback', async (req, res) => {
    const code = typeof req.query['code'] === 'string' ? req.query['code'].trim() : '';
    const stateToken = typeof req.query['state'] === 'string' ? req.query['state'].trim() : '';
    const oauthErr = typeof req.query['error'] === 'string' ? req.query['error'] : '';
    const cookieNonce = req.cookies?.[GITHUB_STATE_COOKIE] as string | undefined;

    res.clearCookie(GITHUB_STATE_COOKIE, getCookieOptions(req, '/api/github'));

    if (oauthErr || !code || !stateToken) {
      res.status(400).send(
        renderOAuthCallbackHtml(
          false,
          'github',
          oauthErr || 'GitHub authorization was cancelled or incomplete.',
        ),
      );
      return;
    }

    try {
      await completeGitHubConnectCallback({
        req,
        code,
        stateToken,
        cookieNonce,
      });
      res.status(200).send(renderOAuthCallbackHtml(true, 'github'));
    } catch (err) {
      const msg = err instanceof ImportValidationError ? err.message : 'GitHub connection failed.';
      res.status(400).send(renderOAuthCallbackHtml(false, 'github', msg));
    }
  });

  app.post('/api/github/disconnect', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      await disconnectGitHubAccount(user.id);
      const status = await getGitHubConnectionStatus(user.id, req);
      res.json({ ok: true, status });
    } catch (err) {
      console.error('GitHub disconnect error:', err);
      res.status(500).json({ error: 'Unable to disconnect GitHub account.' });
    }
  });

  app.get('/api/github/repos', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const query = typeof req.query['q'] === 'string' ? req.query['q'] : '';
      const page = Number(req.query['page'] || 1);
      const perPage = Number(req.query['perPage'] || 20);
      const data = await listRepositoriesForUser({
        userId: user.id,
        query,
        page: Number.isFinite(page) ? page : 1,
        perPage: Number.isFinite(perPage) ? perPage : 20,
      });
      res.json(data);
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('GitHub repo list error:', err);
      res.status(500).json({ error: 'Failed to load GitHub repositories.' });
    }
  });

  app.get('/api/github/branches', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const repo = typeof req.query['repo'] === 'string' ? req.query['repo'] : '';
    const page = Number(req.query['page'] || 1);
    try {
      const branches = await listRepoBranches(user.id, repo, Number.isFinite(page) ? page : 1);
      res.json({ branches });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to fetch repository branches.' });
    }
  });

  app.get('/api/github/commits', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const repo = typeof req.query['repo'] === 'string' ? req.query['repo'] : '';
    const branch = typeof req.query['branch'] === 'string' ? req.query['branch'] : undefined;
    const page = Number(req.query['page'] || 1);
    try {
      const commits = await listRepoCommits(user.id, repo, branch, Number.isFinite(page) ? page : 1);
      res.json({ commits });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to fetch repository commits.' });
    }
  });

  app.get('/api/github/pulls', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const repo = typeof req.query['repo'] === 'string' ? req.query['repo'] : '';
    const rawState = typeof req.query['state'] === 'string' ? req.query['state'] : 'open';
    const state = rawState === 'closed' || rawState === 'all' ? rawState : 'open';
    const page = Number(req.query['page'] || 1);
    try {
      const pulls = await listRepoPullRequests(user.id, repo, state, Number.isFinite(page) ? page : 1);
      res.json({ pulls });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to fetch pull requests.' });
    }
  });

  app.post('/api/github/import', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`github_import:${user.id}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many repository imports. Please wait a moment.' });
      return;
    }
    const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
    const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() || undefined : undefined;
    const commitSha = typeof req.body?.commitSha === 'string' ? req.body.commitSha.trim() || undefined : undefined;
    const prNumber = typeof req.body?.prNumber === 'number' ? req.body.prNumber : undefined;
    const selectedPaths = Array.isArray(req.body?.selectedPaths)
      ? req.body.selectedPaths.filter((p: unknown): p is string => typeof p === 'string')
      : undefined;

    try {
      const imported = await importFromGitHub({
        userId: user.id,
        repo,
        branch,
        commitSha,
        prNumber,
        selectedPaths,
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('GitHub import error:', err);
      res.status(500).json({ error: 'Unable to import from GitHub right now.' });
    }
  });

  app.post('/api/github/pulls/:number/comment', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const prNumber = Number(req.params['number']);
    const repoFullName = typeof req.body?.repoFullName === 'string' ? req.body.repoFullName : '';
    const reviewId = typeof req.body?.reviewId === 'string' ? req.body.reviewId : '';
    const commentBody = typeof req.body?.body === 'string' ? req.body.body : '';
    const confirmed = req.body?.confirmed === true;

    if (!Number.isFinite(prNumber) || prNumber <= 0) {
      res.status(400).json({ error: 'Valid Pull Request number required.' });
      return;
    }

    try {
      const posted = await publishPullRequestComment({
        userId: user.id,
        repoFullName,
        prNumber,
        body: commentBody,
        confirmed,
      });
      let updatedReport = null;
      if (reviewId) {
        updatedReport = await recordPublishedPrComment(user.id, reviewId, {
          id: posted.id,
          repoFullName,
          prNumber,
          commentUrl: posted.htmlUrl,
          bodyPreview: commentBody.slice(0, 220),
          createdAt: new Date().toISOString(),
        });
      }
      res.status(201).json({
        ok: true,
        commentId: posted.id,
        commentUrl: posted.htmlUrl,
        report: updatedReport,
      });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('GitHub PR comment publish error:', err);
      res.status(500).json({ error: 'Failed to publish PR comment.' });
    }
  });

  // -------------------------------------------------------------------------
  // Safe Codebase Imports (ZIP, Individual Files, Diff, Paste)
  // -------------------------------------------------------------------------

  app.get('/api/imports', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const list = await listUserImports(user.id);
      res.json({ imports: list.map(toImportSummary) });
    } catch (err) {
      console.error('List imports error:', err);
      res.status(500).json({ error: 'Failed to load imported workspaces.' });
    }
  });

  app.get('/api/imports/:id', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const importId = String(req.params['id'] || '');
    const found = await getUserImport(user.id, importId);
    if (!found) {
      res.status(404).json({ error: 'Imported workspace not found.' });
      return;
    }
    res.json({ importDetail: found });
  });

  app.post('/api/imports/zip', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`zip_import:${user.id}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many ZIP uploads in a short period.' });
      return;
    }
    try {
      const archiveName = typeof req.body?.archiveName === 'string' ? req.body.archiveName : 'project.zip';
      const base64Zip = typeof req.body?.base64Zip === 'string' ? req.body.base64Zip : '';
      const imported = extractZipImport({ userId: user.id, archiveName, base64Zip });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('ZIP import error:', err);
      res.status(500).json({ error: 'Failed to extract ZIP archive.' });
    }
  });

  app.post('/api/imports/files', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
      const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
      const files = rawFiles.map((f: Record<string, unknown>) => ({
        name:
          typeof f['name'] === 'string'
            ? f['name']
            : typeof f['path'] === 'string'
              ? f['path']
              : 'file.txt',
        content: typeof f['content'] === 'string' ? f['content'] : '',
      }));
      const imported = buildIndividualFilesImport({
        userId: user.id,
        label,
        sourceType: 'files',
        files,
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to import uploaded files.' });
    }
  });

  app.post('/api/imports/diff', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
      const rawDiff = typeof req.body?.rawDiff === 'string' ? req.body.rawDiff : '';
      const imported = parseUnifiedDiffImport({
        userId: user.id,
        label,
        rawDiff,
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to parse attached diff.' });
    }
  });

  app.post('/api/imports/paste', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() || 'snippet.ts' : 'snippet.ts';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      const label = typeof req.body?.label === 'string' ? req.body.label : filename;
      if (!content.trim()) {
        res.status(400).json({ error: 'Pasted code cannot be empty.' });
        return;
      }
      const imported = buildIndividualFilesImport({
        userId: user.id,
        label,
        sourceType: 'paste',
        files: [{ name: filename, content }],
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to save pasted code.' });
    }
  });

  app.delete('/api/imports/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const deleted = await deleteUserImport(user.id, String(req.params['id'] || ''));
    if (!deleted) {
      res.status(404).json({ error: 'Imported workspace not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Multi-Agent Code Review Coordinator & Human Review Controls
  // -------------------------------------------------------------------------

  app.post('/api/reviews/run', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`code_review:${user.id}`, 25, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many review runs in a short window. Please wait a moment.' });
      return;
    }
    const importId = typeof req.body?.importId === 'string' ? req.body.importId.trim() : '';
    if (!importId) {
      res.status(400).json({ error: 'importId is required to run multi-agent code review.' });
      return;
    }
    const importDetail = await getUserImport(user.id, importId);
    if (!importDetail) {
      res.status(404).json({ error: 'Imported codebase not found.' });
      return;
    }
    const selectedPaths = Array.isArray(req.body?.selectedPaths)
      ? req.body.selectedPaths.filter((p: unknown): p is string => typeof p === 'string')
      : undefined;
    const requestedAgents = Array.isArray(req.body?.agents)
      ? req.body.agents.filter(
          (a: unknown): a is 'security' | 'performance' | 'quality' =>
            a === 'security' || a === 'performance' || a === 'quality',
        )
      : undefined;

    try {
      const report = await runMultiAgentCoordinator({
        userId: user.id,
        importDetail,
        selectedPaths,
        requestedAgents,
      });
      await saveReviewReport(report);
      res.status(201).json({ ok: true, report });
    } catch (err) {
      console.error('Multi-agent review run error:', err);
      res.status(500).json({ error: 'Multi-agent review coordinator failed.' });
    }
  });

  app.post('/api/reviews/run-async', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    if (!checkRateLimit(`code_review:${user.id}`, 25, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many review runs in a short window. Please wait a moment.' });
      return;
    }
    const importId = typeof req.body?.importId === 'string' ? req.body.importId.trim() : '';
    if (!importId) {
      res.status(400).json({ error: 'importId is required to run multi-agent code review.' });
      return;
    }
    const importDetail = await getUserImport(user.id, importId);
    if (!importDetail) {
      res.status(404).json({ error: 'Imported codebase not found.' });
      return;
    }
    const selectedPaths = Array.isArray(req.body?.selectedPaths)
      ? req.body.selectedPaths.filter((p: unknown): p is string => typeof p === 'string')
      : undefined;
    const requestedAgents = Array.isArray(req.body?.agents)
      ? req.body.agents.filter(
          (a: unknown): a is 'security' | 'performance' | 'quality' =>
            a === 'security' || a === 'performance' || a === 'quality',
        )
      : undefined;

    const { runId, snapshot } = startAsyncMultiAgentReview({
      userId: user.id,
      importDetail,
      selectedPaths,
      requestedAgents,
      onCompleted: async (report) => {
        await saveReviewReport(report);
      },
    });
    res.status(202).json({ ok: true, runId, snapshot });
  });

  app.get('/api/reviews/runs/:runId', requireAuth, async (req, res) => {
    const runId = String(req.params['runId'] || '');
    const state = getReviewRunSnapshot(runId);
    if (!state) {
      res.status(404).json({ error: 'Review run not found.' });
      return;
    }
    res.json({ ok: true, snapshot: state.snapshot, report: state.report ?? null });
  });

  app.get('/api/reviews/runs/:runId/events', requireAuth, async (req, res) => {
    const runId = String(req.params['runId'] || '');
    const initial = getReviewRunSnapshot(runId);
    if (!initial) {
      res.status(404).json({ error: 'Review run not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendFrame = (snapshot: unknown, report?: unknown) => {
      res.write(`data: ${JSON.stringify({ snapshot, report: report ?? null })}\n\n`);
    };

    sendFrame(initial.snapshot, initial.report);
    if (initial.snapshot.status !== 'running') {
      res.end();
      return;
    }

    const unsubscribe = subscribeToReviewRun(runId, (snap, rep) => {
      sendFrame(snap, rep);
      if (snap.status !== 'running') {
        unsubscribe?.();
        res.end();
      }
    });

    req.on('close', () => {
      unsubscribe?.();
    });
  });

  app.post('/api/reviews/runs/:runId/cancel', requireSameOrigin, requireAuth, async (req, res) => {
    const runId = String(req.params['runId'] || '');
    const cancelled = cancelReviewRun(runId);
    if (!cancelled) {
      res.status(404).json({ error: 'Active review run not found or already finished.' });
      return;
    }
    const state = getReviewRunSnapshot(runId);
    res.json({ ok: true, snapshot: state?.snapshot ?? null });
  });

  app.get('/api/reviews', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const reviews = await listUserReviews(user.id);
    res.json({ reviews });
  });

  app.get('/api/reviews/:id', requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const report = await getUserReview(user.id, String(req.params['id'] || ''));
    if (!report) {
      res.status(404).json({ error: 'Review report not found.' });
      return;
    }
    res.json({ report });
  });

  app.patch('/api/reviews/:id/findings/:findingId', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const reviewId = String(req.params['id'] || '');
    const findingId = String(req.params['findingId'] || '');
    const rawDecision = req.body?.humanDecision;
    const validDecision =
      rawDecision === 'pending' ||
      rawDecision === 'accepted' ||
      rawDecision === 'rejected' ||
      rawDecision === 'reviewed' ||
      rawDecision === 'false_positive'
        ? rawDecision
        : undefined;
    const reviewerNotes =
      typeof req.body?.reviewerNotes === 'string' ? req.body.reviewerNotes : undefined;

    const updated = await updateReviewFindingDecision({
      userId: user.id,
      reviewId,
      findingId,
      decision: validDecision,
      reviewerNotes,
    });
    if (!updated) {
      res.status(404).json({ error: 'Review report or finding not found.' });
      return;
    }
    res.json({ ok: true, report: updated });
  });

  app.post('/api/reviews/:id/findings/:findingId/explain', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const reviewId = String(req.params['id'] || '');
    const findingId = String(req.params['findingId'] || '');
    const reviewerQuestion =
      typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 500) : undefined;

    const report = await getUserReview(user.id, reviewId);
    if (!report) {
      res.status(404).json({ error: 'Review report not found.' });
      return;
    }
    const finding = report.findings.find((f) => f.id === findingId);
    if (!finding) {
      res.status(404).json({ error: 'Finding not found.' });
      return;
    }

    const importDetail = await getUserImport(user.id, report.importId);
    const fileEntry = importDetail?.files.find((f) => f.path === finding.file);
    let snippet = finding.evidence;
    if (fileEntry) {
      const lines = fileEntry.content.split('\n');
      const startIdx = Math.max(0, finding.lineStart - 10);
      const endIdx = Math.min(lines.length, finding.lineEnd + 10);
      snippet = lines
        .slice(startIdx, endIdx)
        .map((line, i) => `${startIdx + i + 1}: ${line}`)
        .join('\n');
    }

    try {
      const aiExplanation = await explainReviewFindingWithAi({
        filePath: finding.file,
        lineStart: finding.lineStart,
        lineEnd: finding.lineEnd,
        title: finding.title,
        evidence: finding.evidence,
        explanation: finding.explanation,
        suggestedFix: finding.suggestedFix,
        fileSnippet: snippet,
        reviewerQuestion,
      });

      const updated = await updateReviewFindingDecision({
        userId: user.id,
        reviewId,
        findingId,
        aiExplanation,
      });
      res.json({ ok: true, explanation: aiExplanation, report: updated });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('Finding explanation error:', err);
      res.status(500).json({ error: 'Unable to generate AI finding explanation.' });
    }
  });

  // Super Admin Technical Diagnostics (Priyatham only — verified server-side)
  app.get('/api/admin/diagnostics', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = await resolveTeamMemberIdentity(user);
    if (!identity.isSuperAdmin) {
      res.status(403).json({
        error: 'Administrator authorization required for technical diagnostics.',
        code: 'FORBIDDEN_SUPER_ADMIN_REQUIRED',
      });
      return;
    }
    try {
      const diagnostics = await getAdminDiagnosticsSnapshot();
      res.json({ ok: true, diagnostics });
    } catch (err) {
      console.error('Admin diagnostics error:', err);
      res.status(500).json({ error: 'Unable to load technical diagnostics.' });
    }
  });

  // Super Admin Provider Controls (Priyatham only — verified server-side)
  app.get('/api/admin/providers', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = await resolveTeamMemberIdentity(user);
    if (!identity.isSuperAdmin) {
      res.status(403).json({
        error: 'Super Admin access is restricted to Priyatham.',
        code: 'FORBIDDEN_SUPER_ADMIN_REQUIRED',
      });
      return;
    }
    try {
      const providers = await listManagedProvidersPublic();
      res.json({ ok: true, providers });
    } catch (err) {
      console.error('List admin providers error:', err);
      res.status(500).json({ error: 'Unable to load provider settings.' });
    }
  });

  app.patch('/api/admin/providers/:id', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = await resolveTeamMemberIdentity(user);
    if (!identity.isSuperAdmin) {
      res.status(403).json({
        error: 'Super Admin access is restricted to Priyatham.',
        code: 'FORBIDDEN_SUPER_ADMIN_REQUIRED',
      });
      return;
    }
    const rawId = String(req.params['id'] || '').trim().toLowerCase();
    if (!isValidManagedProviderId(rawId)) {
      res.status(400).json({ error: 'Invalid AI provider identifier.' });
      return;
    }

    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined;
    const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
    const clearStoredKey = req.body?.clearStoredKey === true;

    try {
      const updated = await updateManagedProviderSettings(rawId, {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(clearStoredKey ? { clearApiKey: true } : {}),
        updatedBy: user.email || user.name || 'Priyatham',
      });
      await appendTeamAuditLog({
        actorMemberKey: 'priyatham',
        actorUserId: user.id,
        actorName: user.name || user.email || 'Priyatham',
        action: 'admin.provider_updated',
        targetType: 'provider',
        targetId: rawId,
        targetMemberKey: null,
        summary: `Updated ${updated.name} provider settings (${enabled !== undefined ? `enabled=${enabled}` : 'key updated'})`,
      });
      res.json({ ok: true, provider: updated });
    } catch (err) {
      console.error('Update admin provider error:', err);
      res.status(500).json({ error: 'Unable to update AI provider settings.' });
    }
  });

  app.post('/api/admin/providers/:id/test', requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = await resolveTeamMemberIdentity(user);
    if (!identity.isSuperAdmin) {
      res.status(403).json({
        error: 'Super Admin access is restricted to Priyatham.',
        code: 'FORBIDDEN_SUPER_ADMIN_REQUIRED',
      });
      return;
    }
    const rawId = String(req.params['id'] || '').trim().toLowerCase();
    if (!isValidManagedProviderId(rawId)) {
      res.status(400).json({ error: 'Invalid AI provider identifier.' });
      return;
    }
    try {
      const result = await testManagedProviderConnection(rawId);
      const providers = await listManagedProvidersPublic();
      res.json({ ok: true, result, providers });
    } catch (err) {
      console.error('Test admin provider error:', err);
      res.status(500).json({ error: 'Unable to test AI provider connection right now.' });
    }
  });
  // Groq API Integration & Team Documentation / Prompt Archive Routes
  registerGroqRoutes(app, { requireAuth, requireSameOrigin, getSqlRepo });
  registerTeamRoutes(app, { requireAuth, requireSameOrigin });
  registerWorkspaceGitRoutes(app, { requireAuth, requireSameOrigin });

  // Guarantee JSON responses for unknown /api/* routes (never HTML or text/plain)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global JSON error handler for malformed JSON bodies, payload limits, or unexpected server errors
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (typeof err === 'object' && err !== null && 'type' in err) {
      const errType = (err as { type?: string }).type;
      if (errType === 'entity.parse.failed') {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      if (errType === 'entity.too.large') {
        res.status(413).json({ error: 'Request payload is too large.' });
        return;
      }
    }
    console.error('Unhandled server error:', err);
    if (req.path.startsWith('/api')) {
      res.status(500).json({ error: 'Internal server error.' });
      return;
    }
    res.status(500).type('text/plain').send('Internal Server Error');
  });

  return app;
}

async function resolveChatAttachmentsWithImport(
  userId: string,
  body: Record<string, unknown> | undefined,
  res: Response,
  requestId: string,
): Promise<AiAttachmentInput[] | null> {
  const rawAttachments = Array.isArray(body?.['attachments']) ? body!['attachments'] : [];
  const attachments: AiAttachmentInput[] = [];
  let totalAttachmentChars = 0;

  for (const raw of rawAttachments.slice(0, 4)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const rec = raw as Record<string, unknown>;
    const name = typeof rec['name'] === 'string' ? rec['name'].trim().slice(0, 120) : '';
    const content = typeof rec['content'] === 'string' ? rec['content'] : '';
    const mimeType = typeof rec['mimeType'] === 'string' ? rec['mimeType'].slice(0, 80) : 'text/plain';
    if (!name || !content) continue;
    if (content.length > 100_000) {
      res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.`, requestId });
      return null;
    }
    totalAttachmentChars += content.length;
    if (totalAttachmentChars > 130_000) {
      res.status(413).json({
        error: 'Combined attachments are too large. Keep total attached text under 130KB.',
        code: 'CONTEXT_TOO_LARGE',
        requestId,
      });
      return null;
    }
    attachments.push({ name, mimeType, size: content.length, content });
  }

  const importId = typeof body?.['importId'] === 'string' ? body['importId'].trim() : '';
  if (importId) {
    const imp = await getUserImport(userId, importId);
    if (imp) {
      const selectedPaths = Array.isArray(body?.['selectedPaths'])
        ? body['selectedPaths'].filter((p: unknown): p is string => typeof p === 'string')
        : null;
      const chosenFiles = selectedPaths?.length
        ? imp.files.filter((f) => selectedPaths.includes(f.path))
        : imp.files;

      const summaryBundle = chosenFiles
        .slice(0, 10)
        .map((f) => {
          const numbered = f.content
            .split('\n')
            .slice(0, 180)
            .map((line, i) => `${i + 1}: ${line}`)
            .join('\n');
          return `=== ${f.path} (${f.language}, status=${f.status || 'unchanged'}) ===\n${
            f.patch ? `--- Patch ---\n${f.patch.slice(0, 2000)}\n--- Source ---\n` : ''
          }${numbered}`;
        })
        .join('\n\n')
        .slice(0, 90_000);

      if (summaryBundle) {
        attachments.push({
          name: `Imported Context: ${imp.label}`,
          mimeType: 'text/plain',
          size: summaryBundle.length,
          content: summaryBundle,
        });
      }
    }
  }

  return attachments;
}
