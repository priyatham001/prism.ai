import 'dotenv/config';
import express, { Express, NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import {
  PublicUser,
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
  AiAttachmentInput,
  AiServiceError,
  generatePrismReply,
  getAiEngineStatus,
  isValidSpeedMode,
  isValidWorkspaceMode,
  streamPrismReply,
} from './aiService.ts';
import {
  appendConversationExchange,
  clearUserConversations,
  createUserProject,
  createUserSavedItem,
  deleteUserConversation,
  deleteUserProject,
  deleteUserSavedItem,
  getDashboardSummary,
  getUserConversation,
  getUserPreferences,
  getUserProject,
  listUserConversations,
  listUserProjects,
  listUserSavedItems,
  syncWorkspaceFromRemote,
  updateUserPreferences,
  updateUserProject,
} from './workspaceStore.ts';
import { isFirebaseAuthConfigured, verifyFirebaseIdToken } from './firebaseTokenVerify.ts';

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
  const workspaceJsonParser = express.json({ limit: '512kb' });
  app.use((req, res, next) => {
    if (
      req.path === '/api/ai/chat' ||
      req.path === '/api/ai/chat/stream' ||
      req.path === '/api/saved' ||
      req.path.startsWith('/api/projects')
    ) {
      workspaceJsonParser(req, res, next);
    } else {
      smallJsonParser(req, res, next);
    }
  });
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(cookieParser());

  // Prevent intermediate CDN/proxy caching of dynamic authentication responses
  app.use(['/api', '/auth/callback'], (_req, res, next) => {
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
   */
  async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    const user = getSessionPublicUser(sid);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.locals['user'] = user;
    next();
  }

  // ---------------------------------------------------------------------------
  // 0. Health & Deployment Diagnostics (no secrets exposed)
  // ---------------------------------------------------------------------------

  app.get(['/api', '/api/health'], (req, res) => {
    const storage = getStorageStatus();
    res.json({
      ok: true,
      service: 'prism-ai-auth',
      runtime: process.env['VERCEL'] === '1' ? 'vercel-serverless' : 'node-express',
      origin: getAppUrl(req),
      storage,
      authSecretConfigured: isAuthSecretConfigured(),
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
    });
  });

  // ---------------------------------------------------------------------------
  // 1. Provider Readiness & Session Status Endpoints
  // ---------------------------------------------------------------------------

  app.get('/api/auth/providers', (req, res) => {
    const providers = getAllProviderStatuses(req);
    if (isFirebaseAuthConfigured() && providers.google) {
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
    const { state, nonce, codeChallenge } = createOAuthState(rawProvider, meta.usePkce);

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
      console.error(`OAuth callback error (${rawProvider}):`, err);
      const msg =
        err instanceof Error ? err.message : 'Unable to complete authentication with provider.';
      // Never return 502/503/504: AI Studio's Nginx proxy intercepts those status codes
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, rawProvider, msg));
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

    try {
      const verified = await verifyFirebaseIdToken(idToken);
      const user = await upsertOAuthUser({
        provider: 'google',
        providerUserId: verified.uid,
        email: verified.email,
        emailVerified: verified.emailVerified,
        name: verified.name,
        avatarUrl: verified.avatarUrl,
      });
      const sessionToken = await createSession(user.id);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, '/'),
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.status(200).json({ ok: true, user: toPublicUser(user), sessionToken });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to verify Firebase credentials.';
      res.status(401).json({ error: message });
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
  // 4. Protected PRISM AI Workspace, Gemini AI & Persistence Endpoints
  // ---------------------------------------------------------------------------

  app.get('/api/workspace/summary', requireAuth, async (_req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const summary = getDashboardSummary(user.id, getAiEngineStatus());
    res.json({ ok: true, summary });
  });

  app.post('/api/ai/chat', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;

    if (!checkRateLimit(`ai_chat:${user.id}`, 30, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many AI requests in a short window. Please pause a moment.' });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a message before sending.' });
      return;
    }
    if (prompt.length > 16000) {
      res.status(400).json({ error: 'Prompt is too long (maximum 16,000 characters).' });
      return;
    }

    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : 'general';
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : 'fast';
    const conversationId =
      typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
        ? req.body.conversationId.trim()
        : null;
    const projectId =
      typeof req.body?.projectId === 'string' && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : null;

    const cloudSync = req.body?.cloudSync === true;

    // Validate optional conversation ownership (skip local store lookup when Firestore manages persistence)
    let existingConv = null;
    if (!cloudSync && conversationId) {
      existingConv = getUserConversation(user.id, conversationId);
      if (!existingConv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
    }

    // Validate optional project ownership or sanitized cloud project context
    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    if (cloudSync && req.body?.projectContext && typeof req.body.projectContext === 'object') {
      const pc = req.body.projectContext as Record<string, unknown>;
      const name = typeof pc['name'] === 'string' ? pc['name'].trim().slice(0, 80) : '';
      if (name) {
        projectContext = {
          name,
          description: typeof pc['description'] === 'string' ? pc['description'].slice(0, 400) : '',
          notes: typeof pc['notes'] === 'string' ? pc['notes'].slice(0, 8000) : '',
        };
      }
    } else if (!cloudSync && resolvedProjectId) {
      const proj = getUserProject(user.id, resolvedProjectId);
      if (!proj) {
        res.status(404).json({ error: 'Selected project not found.' });
        return;
      }
      projectContext = {
        name: proj.name,
        description: proj.description,
        notes: proj.notes,
      };
    }

    // Validate optional text/code attachments (max 4 files, 100KB content each)
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments: AiAttachmentInput[] = [];
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const rec = raw as Record<string, unknown>;
      const name = typeof rec['name'] === 'string' ? rec['name'].trim().slice(0, 120) : '';
      const content = typeof rec['content'] === 'string' ? rec['content'] : '';
      const mimeType = typeof rec['mimeType'] === 'string' ? rec['mimeType'].slice(0, 80) : 'text/plain';
      if (!name || !content) continue;
      if (content.length > 100_000) {
        res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.` });
        return;
      }
      attachments.push({ name, mimeType, size: content.length, content });
    }

    const history: Array<{ role: 'user' | 'assistant'; content: string }> = cloudSync
      ? (Array.isArray(req.body?.history) ? req.body.history : [])
          .slice(-16)
          .filter(
            (m: unknown): m is { role: 'user' | 'assistant'; content: string } =>
              typeof m === 'object' &&
              m !== null &&
              ((m as Record<string, unknown>)['role'] === 'user' ||
                (m as Record<string, unknown>)['role'] === 'assistant') &&
              typeof (m as Record<string, unknown>)['content'] === 'string',
          )
          .map((m: { role: 'user' | 'assistant'; content: string }) => ({
            role: m.role,
            content: m.content.slice(0, 16000),
          }))
      : existingConv
        ? existingConv.messages.map((m) => ({ role: m.role, content: m.content }))
        : [];

    try {
      const reply = await generatePrismReply({
        prompt,
        mode,
        speed,
        history,
        attachments,
        projectContext,
      });

      if (cloudSync) {
        const nowIso = new Date().toISOString();
        res.json({
          ok: true,
          reply: {
            text: reply.text,
            model: reply.model,
            durationMs: reply.durationMs,
            createdAt: nowIso,
          },
        });
        return;
      }

      const saved = await appendConversationExchange({
        userId: user.id,
        conversationId: existingConv?.id ?? null,
        projectId: resolvedProjectId,
        mode,
        userPrompt: prompt,
        attachmentNames: attachments.map((a) => a.name),
        assistantReply: reply.text,
        model: reply.model,
        durationMs: reply.durationMs,
      });

      res.json({
        ok: true,
        conversation: saved.conversation,
        userMessage: saved.userMessage,
        assistantMessage: saved.assistantMessage,
      });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('Unexpected AI route error:', err);
      res.status(500).json({ error: 'PRISM AI could not process your request right now.' });
    }
  });

  app.post('/api/ai/chat/stream', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;

    if (!checkRateLimit(`ai_chat:${user.id}`, 45, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many AI requests in a short window. Please pause a moment.' });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please enter a message before sending.' });
      return;
    }
    if (prompt.length > 16000) {
      res.status(400).json({ error: 'Prompt is too long (maximum 16,000 characters).' });
      return;
    }

    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : 'general';
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : 'fast';
    const voiceMode = req.body?.voiceMode === true;
    const conversationId =
      typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
        ? req.body.conversationId.trim()
        : null;
    const projectId =
      typeof req.body?.projectId === 'string' && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : null;

    const cloudSync = req.body?.cloudSync === true;

    let existingConv = null;
    if (!cloudSync && conversationId) {
      existingConv = getUserConversation(user.id, conversationId);
      if (!existingConv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
    }

    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    if (cloudSync && req.body?.projectContext && typeof req.body.projectContext === 'object') {
      const pc = req.body.projectContext as Record<string, unknown>;
      const name = typeof pc['name'] === 'string' ? pc['name'].trim().slice(0, 80) : '';
      if (name) {
        projectContext = {
          name,
          description: typeof pc['description'] === 'string' ? pc['description'].slice(0, 400) : '',
          notes: typeof pc['notes'] === 'string' ? pc['notes'].slice(0, 8000) : '',
        };
      }
    } else if (!cloudSync && resolvedProjectId) {
      const proj = getUserProject(user.id, resolvedProjectId);
      if (!proj) {
        res.status(404).json({ error: 'Selected project not found.' });
        return;
      }
      projectContext = {
        name: proj.name,
        description: proj.description,
        notes: proj.notes,
      };
    }

    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments: AiAttachmentInput[] = [];
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const rec = raw as Record<string, unknown>;
      const name = typeof rec['name'] === 'string' ? rec['name'].trim().slice(0, 120) : '';
      const content = typeof rec['content'] === 'string' ? rec['content'] : '';
      const mimeType = typeof rec['mimeType'] === 'string' ? rec['mimeType'].slice(0, 80) : 'text/plain';
      if (!name || !content) continue;
      if (content.length > 100_000) {
        res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.` });
        return;
      }
      attachments.push({ name, mimeType, size: content.length, content });
    }

    const history: Array<{ role: 'user' | 'assistant'; content: string }> = cloudSync
      ? (Array.isArray(req.body?.history) ? req.body.history : [])
          .slice(-16)
          .filter(
            (m: unknown): m is { role: 'user' | 'assistant'; content: string } =>
              typeof m === 'object' &&
              m !== null &&
              ((m as Record<string, unknown>)['role'] === 'user' ||
                (m as Record<string, unknown>)['role'] === 'assistant') &&
              typeof (m as Record<string, unknown>)['content'] === 'string',
          )
          .map((m: { role: 'user' | 'assistant'; content: string }) => ({
            role: m.role,
            content: m.content.slice(0, 16000),
          }))
      : existingConv
        ? existingConv.messages.map((m) => ({ role: m.role, content: m.content }))
        : [];

    // Open unbuffered Server-Sent Events stream immediately for lowest time-to-first-token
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

    req.on('close', () => {
      if (!res.writableEnded) {
        streamClosed = true;
        abortController.abort();
      }
    });

    try {
      const result = await streamPrismReply({
        prompt,
        mode,
        speed,
        voiceMode,
        history,
        attachments,
        projectContext,
        signal: abortController.signal,
        onEvent: (ev) => sendSse(ev as unknown as Record<string, unknown>),
      });

      if (result.text && cloudSync) {
        sendSse({
          type: 'done',
          aborted: result.aborted,
          durationMs: result.durationMs,
          replyText: result.text,
          model: result.model,
          processSteps: result.processSteps,
          thoughts: result.thoughts || undefined,
        });
      } else if (result.text) {
        const saved = await appendConversationExchange({
          userId: user.id,
          conversationId: existingConv?.id ?? null,
          projectId: resolvedProjectId,
          mode,
          userPrompt: prompt,
          attachmentNames: attachments.map((a) => a.name),
          assistantReply: result.text,
          model: result.model,
          processSteps: result.processSteps,
          thoughts: result.thoughts || undefined,
          durationMs: result.durationMs,
        });

        sendSse({
          type: 'done',
          aborted: result.aborted,
          durationMs: result.durationMs,
          conversation: saved.conversation,
          userMessage: saved.userMessage,
          assistantMessage: saved.assistantMessage,
        });
      } else {
        sendSse({
          type: 'done',
          aborted: result.aborted,
          durationMs: result.durationMs,
        });
      }
    } catch (err) {
      if (err instanceof AiServiceError) {
        sendSse({ type: 'error', error: err.message, code: err.code, status: err.status });
      } else {
        console.error('Unexpected AI stream route error:', err);
        sendSse({
          type: 'error',
          error: 'PRISM AI could not complete that request right now.',
          status: 500,
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Projects CRUD
  app.get('/api/projects', requireAuth, async (_req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    res.json({ ok: true, projects: listUserProjects(user.id) });
  });

  app.post('/api/projects', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : '';

    if (name.length < 1 || name.length > 80) {
      res.status(400).json({ error: 'Project name must be between 1 and 80 characters.' });
      return;
    }

    try {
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
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const projectId = String(req.params['id'] || '');
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;

    if (name !== undefined && (name.trim().length < 1 || name.trim().length > 80)) {
      res.status(400).json({ error: 'Project name must be between 1 and 80 characters.' });
      return;
    }

    const updated = await updateUserProject(user.id, projectId, { name, description, notes });
    if (!updated) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ ok: true, project: updated });
  });

  app.delete('/api/projects/:id', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const projectId = String(req.params['id'] || '');
    const deleted = await deleteUserProject(user.id, projectId);
    if (!deleted) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Conversations & History CRUD
  app.get('/api/conversations', requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const q = typeof req.query['q'] === 'string' ? req.query['q'] : undefined;
    res.json({ ok: true, conversations: listUserConversations(user.id, q) });
  });

  app.get('/api/conversations/:id', requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const conv = getUserConversation(user.id, String(req.params['id'] || ''));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json({ ok: true, conversation: conv });
  });

  app.delete('/api/conversations/:id', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const deleted = await deleteUserConversation(user.id, String(req.params['id'] || ''));
    if (!deleted) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.delete('/api/history', requireSameOrigin, requireAuth, async (_req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const deletedCount = await clearUserConversations(user.id);
    res.json({ ok: true, deletedCount });
  });

  // Saved Items CRUD
  app.get('/api/saved', requireAuth, async (_req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    res.json({ ok: true, items: listUserSavedItems(user.id) });
  });

  app.post('/api/saved', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const conversationId =
      typeof req.body?.conversationId === 'string' ? req.body.conversationId.trim() : null;
    const projectId =
      typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : null;

    if (!content) {
      res.status(400).json({ error: 'Content is required to save an item.' });
      return;
    }
    if (projectId && !getUserProject(user.id, projectId)) {
      res.status(404).json({ error: 'Referenced project not found.' });
      return;
    }
    if (conversationId && !getUserConversation(user.id, conversationId)) {
      res.status(404).json({ error: 'Referenced conversation not found.' });
      return;
    }

    const item = await createUserSavedItem(user.id, {
      title: title || content.slice(0, 60),
      content,
      conversationId,
      projectId,
    });
    res.status(201).json({ ok: true, item });
  });

  app.delete('/api/saved/:id', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    const deleted = await deleteUserSavedItem(user.id, String(req.params['id'] || ''));
    if (!deleted) {
      res.status(404).json({ error: 'Saved item not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Settings & Preferences
  app.get('/api/settings', requireAuth, async (_req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;
    res.json({
      ok: true,
      preferences: getUserPreferences(user.id),
      aiStatus: getAiEngineStatus(),
    });
  });

  app.patch('/api/settings', requireSameOrigin, requireAuth, async (req, res) => {
    await syncWorkspaceFromRemote();
    const user = res.locals['user'] as PublicUser;

    const theme = req.body?.theme === 'light' || req.body?.theme === 'dark' ? req.body.theme : undefined;
    const defaultProjectId =
      req.body?.defaultProjectId === null
        ? null
        : typeof req.body?.defaultProjectId === 'string'
          ? req.body.defaultProjectId.trim() || null
          : undefined;

    if (defaultProjectId && !getUserProject(user.id, defaultProjectId)) {
      res.status(404).json({ error: 'Selected default project not found.' });
      return;
    }

    const preferences = await updateUserPreferences(user.id, {
      ...(theme ? { theme } : {}),
      ...(defaultProjectId !== undefined ? { defaultProjectId } : {}),
    });

    let updatedUser: PublicUser = user;
    if (typeof req.body?.name === 'string') {
      const nextName = req.body.name.trim();
      if (nextName.length < 2 || nextName.length > 80) {
        res.status(400).json({ error: 'Display name must be between 2 and 80 characters.' });
        return;
      }
      const stored = await updateUserProfileName(user.id, nextName);
      if (stored) {
        updatedUser = toPublicUser(stored);
        // Refresh signed session cookie so serverless instances reflect updated name immediately
        const freshToken = await createSession(stored.id);
        res.cookie(SESSION_COOKIE_NAME, freshToken, {
          ...getCookieOptions(req, '/'),
          maxAge: 7 * 24 * 60 * 60 * 1000,
        });
      }
    }

    res.json({ ok: true, preferences, user: updatedUser });
  });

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
