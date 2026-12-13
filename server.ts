import 'dotenv/config';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { createServer as createViteServer } from 'vite';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  checkRateLimit,
  consumeActionToken,
  consumeOAuthState,
  createActionToken,
  createEmailUser,
  createOAuthState,
  createSession,
  destroySession,
  findUserByEmail,
  findUserById,
  getAppUrl,
  getSessionUser,
  isAllowedRequestOrigin,
  isValidEmail,
  markUserEmailVerified,
  normalizeEmail,
  renderOAuthCallbackHtml,
  toPublicUser,
  updateUserPassword,
  upsertOAuthUser,
  validatePasswordStrength,
  verifyPassword,
} from './server/authStore.ts';
import {
  buildProviderAuthorizeUrl,
  exchangeCodeForProfile,
  getAllProviderStatuses,
  getProviderMeta,
  isOAuthProviderId,
  isProviderConfigured,
} from './server/oauthProviders.ts';
import {
  escapeHtml,
  isEmailDeliveryConfigured,
  sendAuthEmail,
} from './server/emailDelivery.ts';

const app = express();
// CRITICAL: Nginx terminates TLS and forwards X-Forwarded-Proto: https.
app.set('trust proxy', 1);
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(cookieParser());

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

const isProduction = process.env['NODE_ENV'] === 'production';

function getClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

/**
 * CSRF protection for all cookie-authenticated and auth state mutations
 * (required because SameSite=None disables default browser SameSite CSRF guards).
 */
function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }
  next();
}

/**
 * Server-side authentication guard for protected PRISM AI application routes.
 */
function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const user = getSessionUser(sid);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  res.locals['user'] = user;
  next();
}

// ---------------------------------------------------------------------------
// 1. Provider Readiness & Session Status Endpoints
// ---------------------------------------------------------------------------

app.get('/api/auth/providers', (_req, res) => {
  res.json({
    providers: getAllProviderStatuses(),
    emailDeliveryConfigured: isEmailDeliveryConfigured(),
  });
});

app.get('/api/auth/me', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const user = getSessionUser(sid);
  if (!user) {
    res.json({ authenticated: false, user: null });
    return;
  }
  res.json({ authenticated: true, user: toPublicUser(user) });
});

// Protected server-side session verification endpoint for the PRISM AI app route
app.get('/api/app/session', requireAuth, (_req, res) => {
  const user = res.locals['user'];
  res.json({
    authenticated: true,
    user: toPublicUser(user),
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

  const statuses = getAllProviderStatuses();
  const status = statuses[rawProvider];

  if (!isProviderConfigured(rawProvider)) {
    res.status(422).json({
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: rawProvider,
      error: `${status.label} OAuth is not configured yet. Add ${status.requiredEnvVars.join(' and ')} in Settings > Secrets and register the callback URL below.`,
      requiredEnvVars: status.requiredEnvVars,
      callbackUrl: status.callbackUrl,
      docsUrl: status.docsUrl,
    });
    return;
  }

  const meta = getProviderMeta(rawProvider);
  const { state, nonce, codeChallenge } = createOAuthState(rawProvider, meta.usePkce);

  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_OPTIONS,
    maxAge: 10 * 60 * 1000,
  });

  const url = buildProviderAuthorizeUrl({
    provider: rawProvider,
    state,
    codeChallenge,
  });

  res.json({ url });
});

async function handleOAuthCallback(req: Request, res: Response): Promise<void> {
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

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);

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

  const stateCheck = consumeOAuthState(rawProvider, state, stateNonce);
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
    });

    const user = upsertOAuthUser(profile);
    const sessionId = createSession(user.id);

    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...SESSION_COOKIE_OPTIONS,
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
    const verifyToken = createActionToken(user, 'verify-email');
    const verifyUrl = `${getAppUrl()}/?verify=${encodeURIComponent(verifyToken)}#/auth`;

    const mailResult = await sendAuthEmail({
      to: user.email,
      subject: 'Verify your Prism AI account',
      text: `Welcome to Prism AI, ${user.name}.\n\nVerify your email address by visiting:\n${verifyUrl}\n\nThis link expires in 1 hour.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#080c1c;color:#f8fafc;border-radius:12px;">
        <h2 style="margin:0 0 12px;">Welcome to Prism AI</h2>
        <p style="color:#cbd5e1;line-height:1.6;">Hi ${escapeHtml(user.name)}, confirm your email address to activate your Prism AI account.</p>
        <p style="margin:24px 0;"><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#6366f1;color:#ffffff;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
        <p style="color:#94a3b8;font-size:12px;">This verification link expires in 1 hour.</p>
      </div>`,
    });

    res.status(201).json({
      ok: true,
      requiresVerification: true,
      email: user.email,
      emailDelivered: mailResult.delivered,
      emailProviderConfigured: mailResult.providerConfigured,
      // In non-production preview when RESEND_API_KEY is unset, provide direct verification URL so the real token flow is testable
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

app.post('/api/auth/verify-email', requireSameOrigin, (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    res.status(400).json({ error: 'Verification token is required.' });
    return;
  }

  const record = consumeActionToken(token, 'verify-email');
  if (!record) {
    res.status(400).json({ error: 'This verification link is invalid or has expired.' });
    return;
  }

  const user = markUserEmailVerified(record.userId);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  const sessionId = createSession(user.id);
  res.cookie(SESSION_COOKIE_NAME, sessionId, {
    ...SESSION_COOKIE_OPTIONS,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({ ok: true, user: toPublicUser(user) });
});

app.post('/api/auth/resend-verification', requireSameOrigin, async (req, res) => {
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

  const user = findUserByEmail(email);
  if (!user || user.emailVerified) {
    res.json({
      ok: true,
      emailDelivered: isEmailDeliveryConfigured(),
      emailProviderConfigured: isEmailDeliveryConfigured(),
      message: 'If an unverified account exists for that email, a fresh verification link has been sent.',
    });
    return;
  }

  const verifyToken = createActionToken(user, 'verify-email');
  const verifyUrl = `${getAppUrl()}/?verify=${encodeURIComponent(verifyToken)}#/auth`;

  const mailResult = await sendAuthEmail({
    to: user.email,
    subject: 'Verify your Prism AI account',
    text: `Verify your Prism AI email address:\n${verifyUrl}\n\nThis link expires in 1 hour.`,
    html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#080c1c;color:#f8fafc;border-radius:12px;">
      <h2 style="margin:0 0 12px;">Verify your email</h2>
      <p style="color:#cbd5e1;line-height:1.6;">Click below to verify your Prism AI account.</p>
      <p style="margin:24px 0;"><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#6366f1;color:#ffffff;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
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

  if (!user.emailVerified) {
    res.status(403).json({
      code: 'EMAIL_NOT_VERIFIED',
      email: user.email,
      error: 'Please verify your email address before signing in.',
    });
    return;
  }

  const sessionId = createSession(user.id);
  res.cookie(SESSION_COOKIE_NAME, sessionId, {
    ...SESSION_COOKIE_OPTIONS,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({ ok: true, user: toPublicUser(user) });
});

app.post('/api/auth/forgot-password', requireSameOrigin, async (req, res) => {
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

  const user = findUserByEmail(email);
  let emailDelivered = false;
  let previewResetUrl: string | undefined;
  const emailProviderConfigured = isEmailDeliveryConfigured();

  if (user) {
    const resetToken = createActionToken(user, 'reset-password');
    const resetUrl = `${getAppUrl()}/?reset=${encodeURIComponent(resetToken)}#/auth`;

    const mailResult = await sendAuthEmail({
      to: user.email,
      subject: 'Reset your Prism AI password',
      text: `You requested a password reset for your Prism AI account.\n\nReset your password here:\n${resetUrl}\n\nThis link expires in 30 minutes.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#080c1c;color:#f8fafc;border-radius:12px;">
        <h2 style="margin:0 0 12px;">Reset your Prism AI password</h2>
        <p style="color:#cbd5e1;line-height:1.6;">Click the button below to choose a new password. This link expires in 30 minutes.</p>
        <p style="margin:24px 0;"><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#6366f1;color:#ffffff;text-decoration:none;font-weight:600;">Reset Password</a></p>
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

  const record = consumeActionToken(token, 'reset-password');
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
  res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);

  res.json({
    ok: true,
    message: 'Your password has been updated. You can now sign in with your new password.',
  });
});

app.post('/api/auth/logout', requireSameOrigin, (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  destroySession(sid);
  res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 4. Vite Dev Middleware / Production Static Serving on 0.0.0.0:3000
// ---------------------------------------------------------------------------

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`PRISM AI server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
