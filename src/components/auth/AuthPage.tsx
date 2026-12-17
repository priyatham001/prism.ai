import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Mail,
} from 'lucide-react';
import {
  AuthUser,
  OAuthProviderId,
  ProviderConfigNotice,
  ProviderStatusInfo,
  continueAsGuest,
  evaluatePasswordStrength,
  fetchAuthProviders,
  fetchCurrentUser,
  isTrustedOAuthOrigin,
  loginWithEmail,
  requestOAuthUrl,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithFirebaseGitHub,
  signInWithFirebaseGoogle,
  signupWithEmail,
  submitPasswordReset,
  validateEmailFormat,
  verifyEmailToken,
} from '../../auth/authClient';
import { AuthBackdrop } from './AuthBackdrop';
import {
  AppleIcon,
  GitHubIcon,
  GoogleIcon,
  MicrosoftIcon,
  PrismLogoMark,
} from './ProviderIcons';

type AuthView =
  | 'providers'
  | 'email-login'
  | 'signup'
  | 'verify-email'
  | 'forgot-password'
  | 'reset-password';

export interface AuthPageProps {
  onAuthenticated: (user: AuthUser) => void;
  onReplayIntro?: () => void;
  initialVerifyToken?: string | null;
  initialResetToken?: string | null;
  onConsumeUrlTokens?: () => void;
  isExiting?: boolean;
}

const PROVIDER_LIST: Array<{
  id: OAuthProviderId;
  label: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'google', label: 'Continue with Google', Icon: GoogleIcon },
  { id: 'github', label: 'Continue with GitHub', Icon: GitHubIcon },
  { id: 'apple', label: 'Continue with Apple', Icon: AppleIcon },
  { id: 'microsoft', label: 'Continue with Microsoft', Icon: MicrosoftIcon },
];

export const AuthPage: React.FC<AuthPageProps> = ({
  onAuthenticated,
  onReplayIntro,
  initialVerifyToken,
  initialResetToken,
  onConsumeUrlTokens,
  isExiting = false,
}) => {
  const [view, setView] = useState<AuthView>(() => {
    if (initialVerifyToken) return 'verify-email';
    if (initialResetToken) return 'reset-password';
    return 'providers';
  });

  const glassCardRef = useRef<HTMLDivElement | null>(null);
  const finePointerRef = useRef(true);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    finePointerRef.current = !coarse && !reduced;
  }, []);

  const handleCardSurfaceMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!finePointerRef.current || e.pointerType === 'touch' || isExiting) return;
    const card = glassCardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    card.style.setProperty('--card-mx', `${x.toFixed(1)}px`);
    card.style.setProperty('--card-my', `${y.toFixed(1)}px`);

    // Smooth proximity falloff around the card so border reflection responds as cursor approaches
    const dx = Math.max(0, rect.left - e.clientX, e.clientX - rect.right);
    const dy = Math.max(0, rect.top - e.clientY, e.clientY - rect.bottom);
    const dist = Math.hypot(dx, dy);
    const prox = Math.max(0, Math.min(1, 1 - dist / 260));
    card.style.setProperty('--card-prox', prox.toFixed(3));
  }, [isExiting]);

  const handleCardSurfaceLeave = useCallback(() => {
    const card = glassCardRef.current;
    if (!card) return;
    card.style.setProperty('--card-prox', '0');
  }, []);

  // OAuth provider readiness & popup tracking
  const [providerStatuses, setProviderStatuses] = useState<
    Record<OAuthProviderId, ProviderStatusInfo> | null
  >(null);
  const [activeOAuthProvider, setActiveOAuthProvider] = useState<OAuthProviderId | null>(null);
  const [skippingSignIn, setSkippingSignIn] = useState(false);
  const [configNotice, setConfigNotice] = useState<ProviderConfigNotice | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Shared feedback banners
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);

  // Email Login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);

  // Signup state
  const [signupName, setSignupName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirm, setSignupConfirm] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [showSignupConfirm, setShowSignupConfirm] = useState(false);
  const [signupLoading, setSignupLoading] = useState(false);
  const [existingAccountEmail, setExistingAccountEmail] = useState<string | null>(null);

  // Email verification state
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [previewVerifyUrl, setPreviewVerifyUrl] = useState<string | null>(null);
  const [verifyEmailDelivered, setVerifyEmailDelivered] = useState<boolean>(false);
  const verifyAttemptedRef = useRef(false);

  // Forgot & Reset Password state
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);
  const [previewResetUrl, setPreviewResetUrl] = useState<string | null>(null);
  const [resetEmailDelivered, setResetEmailDelivered] = useState<boolean>(false);

  const [resetToken, setResetToken] = useState(initialResetToken || '');
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resetConfirmVal, setResetConfirmVal] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);

  const stopPopupPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const clearFeedback = useCallback(() => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setConfigNotice(null);
    setUnverifiedEmail(null);
    setExistingAccountEmail(null);
  }, []);

  const switchView = useCallback(
    (next: AuthView) => {
      clearFeedback();
      setView(next);
    },
    [clearFeedback],
  );

  // Load real provider readiness status from backend
  useEffect(() => {
    let active = true;
    fetchAuthProviders()
      .then((res) => {
        if (active) setProviderStatuses(res.providers);
      })
      .catch(() => {
        // Non-fatal: clicking any provider still queries the backend directly
      });
    return () => {
      active = false;
    };
  }, []);

  // Auto-handle ?verify=<token> links on mount
  const runEmailVerification = useCallback(
    async (token: string) => {
      setVerifyLoading(true);
      clearFeedback();
      try {
        const res = await verifyEmailToken(token);
        onConsumeUrlTokens?.();
        if (res.ok && res.user) {
          setSuccessMessage('Your email has been verified. Entering Prism AI...');
          window.setTimeout(() => {
            onAuthenticated(res.user!);
          }, 550);
        } else {
          setErrorMessage(res.error || 'Verification link is invalid or has expired.');
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to verify email.');
      } finally {
        setVerifyLoading(false);
      }
    },
    [clearFeedback, onAuthenticated, onConsumeUrlTokens],
  );

  useEffect(() => {
    if (initialVerifyToken && !verifyAttemptedRef.current) {
      verifyAttemptedRef.current = true;
      setView('verify-email');
      void runEmailVerification(initialVerifyToken);
    }
  }, [initialVerifyToken, runEmailVerification]);

  useEffect(() => {
    if (initialResetToken) {
      setResetToken(initialResetToken);
      setView('reset-password');
    }
  }, [initialResetToken]);

  // Listen for strict same-origin OAuth popup completion messages
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      const data = event.data as { type?: string; error?: string } | null;
      if (data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPopupPolling();
        popupRef.current = null;
        try {
          const me = await fetchCurrentUser();
          setActiveOAuthProvider(null);
          if (me.authenticated && me.user) {
            onAuthenticated(me.user);
          } else {
            setErrorMessage(
              'Sign-in completed, but the session cookie could not be verified. Ensure third-party cookies are enabled for this preview.',
            );
          }
        } catch {
          setActiveOAuthProvider(null);
          setErrorMessage('Unable to verify your session. Please try again.');
        }
      } else if (data?.type === 'OAUTH_AUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setActiveOAuthProvider(null);
        setErrorMessage(data.error || 'Authentication failed. Please try again.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPolling();
    };
  }, [onAuthenticated, stopPopupPolling]);

  // Real OAuth provider click handler (Google & GitHub use Firebase Auth with graceful fallback)
  const handleOAuthClick = async (provider: OAuthProviderId) => {
    if (activeOAuthProvider) return;
    clearFeedback();
    setActiveOAuthProvider(provider);

    if (provider === 'google') {
      try {
        const res = await signInWithFirebaseGoogle();
        if (res.redirecting) {
          return;
        }
        setActiveOAuthProvider(null);
        if (res.ok && res.user) {
          onAuthenticated(res.user);
        } else if (!res.cancelled) {
          setErrorMessage(res.error || 'Unable to sign in with Google right now.');
        }
      } catch (err) {
        setActiveOAuthProvider(null);
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to sign in with Google right now.',
        );
      }
      return;
    }

    if (provider === 'github') {
      try {
        const res = await signInWithFirebaseGitHub();
        if (res.redirecting) {
          return;
        }
        if (res.ok && res.user) {
          setActiveOAuthProvider(null);
          onAuthenticated(res.user);
          return;
        }
        if (res.cancelled) {
          setActiveOAuthProvider(null);
          return;
        }
        if (!res.fallbackToServerOAuth) {
          setActiveOAuthProvider(null);
          setErrorMessage(res.error || 'Unable to sign in with GitHub right now.');
          return;
        }
      } catch {
        // Fall through to server OAuth URL if configured
      }
    }

    try {
      const result = await requestOAuthUrl(provider);
      if (!result.ok) {
        setActiveOAuthProvider(null);
        if (result.configNotice) {
          setConfigNotice(result.configNotice);
        } else {
          setErrorMessage(result.error);
        }
        return;
      }

      const popup = window.open(
        result.url,
        'prism_oauth_popup',
        'width=560,height=680,menubar=no,toolbar=no,location=yes,status=no',
      );
      if (!popup) {
        setActiveOAuthProvider(null);
        setErrorMessage(
          'Pop-up window was blocked by your browser. Please allow pop-ups for this site and try again.',
        );
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setActiveOAuthProvider(null);

        // Re-check server session in case a COOP header severed window.opener
        try {
          const me = await fetchCurrentUser();
          if (me.authenticated && me.user) {
            onAuthenticated(me.user);
          }
        } catch {
          // User manually closed popup — leave calmly on login page
        }
      }, 450);
    } catch (err) {
      setActiveOAuthProvider(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to reach authentication server.',
      );
    }
  };

  const handleSkipSignIn = async () => {
    if (skippingSignIn || activeOAuthProvider) return;
    clearFeedback();
    setSkippingSignIn(true);
    try {
      const res = await continueAsGuest();
      if (res.ok && res.user) {
        onAuthenticated(res.user);
        return;
      }
      setErrorMessage(res.error || 'Unable to skip sign in right now.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to reach authentication server.',
      );
    } finally {
      setSkippingSignIn(false);
    }
  };

  const handleCopyCallback = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      window.setTimeout(() => setCopiedCallback(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  // Email Login submission
  const handleEmailLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginLoading) return;
    clearFeedback();

    const trimmedEmail = loginEmail.trim();
    if (!validateEmailFormat(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (loginPassword.length < 1) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setLoginLoading(true);
    try {
      const res = await loginWithEmail({ email: trimmedEmail, password: loginPassword });
      if (res.ok && res.user) {
        onAuthenticated(res.user);
        return;
      }
      if (res.code === 'EMAIL_NOT_VERIFIED') {
        setUnverifiedEmail(res.email || trimmedEmail);
      }
      setErrorMessage(res.error || 'Invalid email address or password.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to sign in right now.');
    } finally {
      setLoginLoading(false);
    }
  };

  // Signup submission
  const signupStrength = evaluatePasswordStrength(signupPassword);
  const resetStrength = evaluatePasswordStrength(resetPasswordVal);

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signupLoading) return;
    clearFeedback();

    const name = signupName.trim();
    const email = signupEmail.trim();

    if (name.length < 2) {
      setErrorMessage('Please enter your full name.');
      return;
    }
    if (!validateEmailFormat(email)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!signupStrength.checks.length || !signupStrength.checks.hasLetter || !signupStrength.checks.hasNumberOrSymbol) {
      setErrorMessage('Password must be at least 8 characters and include a letter and a number or symbol.');
      return;
    }
    if (signupPassword !== signupConfirm) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setSignupLoading(true);
    try {
      const res = await signupWithEmail({
        name,
        email,
        password: signupPassword,
        confirmPassword: signupConfirm,
      });

      if (res.ok) {
        if (res.requiresVerification === false && res.user) {
          onAuthenticated(res.user);
          return;
        }
        setPendingVerifyEmail(res.email || email);
        setVerifyEmailDelivered(Boolean(res.emailDelivered));
        setPreviewVerifyUrl(res.previewVerifyUrl || null);
        setSuccessMessage('Account created. Please verify your email to continue.');
        setView('verify-email');
        return;
      }

      if (res.code === 'ACCOUNT_EXISTS') {
        setExistingAccountEmail(email);
      }
      setErrorMessage(res.error || 'Unable to create account.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSignupLoading(false);
    }
  };

  // Resend verification handler
  const handleResendVerification = async (emailOverride?: string) => {
    if (resendLoading) return;
    const targetEmail = (emailOverride || pendingVerifyEmail || unverifiedEmail || '').trim();
    if (!targetEmail) return;
    setResendLoading(true);
    clearFeedback();
    try {
      const res = await resendVerificationEmail(targetEmail);
      if (res.ok) {
        setPendingVerifyEmail(targetEmail);
        setVerifyEmailDelivered(Boolean(res.emailDelivered));
        setPreviewVerifyUrl(res.previewVerifyUrl || null);
        setSuccessMessage(res.message || 'Verification link sent.');
        setView('verify-email');
      } else {
        setErrorMessage(res.error || 'Could not resend verification email.');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to resend verification email.');
    } finally {
      setResendLoading(false);
    }
  };

  // Forgot Password submission
  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forgotLoading) return;
    clearFeedback();

    const trimmed = forgotEmail.trim();
    if (!validateEmailFormat(trimmed)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setForgotLoading(true);
    try {
      const res = await requestPasswordReset(trimmed);
      if (res.ok) {
        setForgotSent(true);
        setResetEmailDelivered(Boolean(res.emailDelivered));
        setPreviewResetUrl(res.previewResetUrl || null);
        setSuccessMessage(
          res.message || 'If an account exists for that email, a recovery link has been sent.',
        );
      } else {
        setErrorMessage(res.error || 'Unable to send recovery link.');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to send recovery link.');
    } finally {
      setForgotLoading(false);
    }
  };

  // Reset Password submission
  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetLoading) return;
    clearFeedback();

    if (!resetToken.trim()) {
      setErrorMessage('Missing password reset token. Please request a new recovery link.');
      return;
    }
    if (!resetStrength.checks.length || !resetStrength.checks.hasLetter || !resetStrength.checks.hasNumberOrSymbol) {
      setErrorMessage('New password must be at least 8 characters and include a letter and a number or symbol.');
      return;
    }
    if (resetPasswordVal !== resetConfirmVal) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setResetLoading(true);
    try {
      const res = await submitPasswordReset({
        token: resetToken,
        password: resetPasswordVal,
        confirmPassword: resetConfirmVal,
      });
      if (res.ok) {
        onConsumeUrlTokens?.();
        setResetPasswordVal('');
        setResetConfirmVal('');
        setResetToken('');
        setLoginPassword('');
        setView('email-login');
        setSuccessMessage(res.message || 'Your password has been updated. Please sign in.');
      } else {
        setErrorMessage(res.error || 'Unable to reset password.');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setResetLoading(false);
    }
  };

  // Trigger verification directly when clicking a preview verification URL
  const handlePreviewLinkClick = (url: string, purpose: 'verify' | 'reset') => {
    try {
      const parsed = new URL(url);
      if (purpose === 'verify') {
        const tok = parsed.searchParams.get('verify');
        if (tok) void runEmailVerification(tok);
      } else {
        const tok = parsed.searchParams.get('reset');
        if (tok) {
          clearFeedback();
          setResetToken(tok);
          setView('reset-password');
        }
      }
    } catch {
      // Ignore malformed URL
    }
  };

  return (
    <main
      onPointerMove={handleCardSurfaceMove}
      onPointerLeave={handleCardSurfaceLeave}
      className="relative min-h-[100dvh] w-full flex flex-col items-center justify-center px-4 py-10 sm:px-6 overflow-x-hidden"
      aria-label="PRISM AI Authentication"
    >
      <AuthBackdrop />

      <motion.div
        initial={{ opacity: 0, y: 16, scale: 0.985 }}
        animate={
          isExiting
            ? { opacity: 0, y: -6, scale: 0.955 }
            : { opacity: 1, y: 0, scale: 1 }
        }
        transition={{ duration: isExiting ? 0.38 : 0.42, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-[432px]"
      >
        {/* Frosted Glass Authentication Card */}
        <div
          ref={glassCardRef}
          className="prism-auth-glass-card relative overflow-hidden rounded-2xl"
        >
          {/* Subtle Holographic Spectral Top Accent */}
          <div className="prism-spectrum-line h-[2px] w-full opacity-90" aria-hidden="true" />

          <div className="relative z-10 px-6 py-7 sm:px-8 sm:py-8">
            {/* PRISM AI Brand Lockup */}
            <div className="flex items-center justify-center gap-2.5 mb-6">
              <div className="relative flex items-center justify-center w-7 h-7 shrink-0">
                <span
                  aria-hidden="true"
                  className="prism-auth-mark-glow pointer-events-none absolute -inset-2 rounded-full"
                />
                <PrismLogoMark className="relative w-7 h-7 shrink-0 prism-auth-mark-icon" />
              </div>
              <span className="font-display text-lg font-semibold tracking-[0.16em] prism-brand-wordmark prism-auth-wordmark-sweep">
                PRISM AI
              </span>
            </div>

            <AnimatePresence mode="wait">
              {/* ============================================================= */}
              {/* VIEW 1: MAIN LOGIN (PROVIDERS)                                */}
              {/* ============================================================= */}
              {view === 'providers' && (
                <motion.div
                  key="providers"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 8 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div className="text-center mb-6">
                    <h1 className="font-display text-[1.55rem] sm:text-[1.7rem] font-semibold tracking-tight text-white [text-wrap:balance]">
                      Welcome to Prism AI
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-300/85">
                      Sign in to continue your journey.
                    </p>
                  </div>

                  {errorMessage && <ErrorBanner message={errorMessage} />}
                  {successMessage && <SuccessBanner message={successMessage} />}

                  {configNotice && (
                    <ProviderSetupBanner
                      notice={configNotice}
                      copied={copiedCallback}
                      onCopy={handleCopyCallback}
                      onDismiss={() => setConfigNotice(null)}
                    />
                  )}

                  <div className="space-y-2.5">
                    {PROVIDER_LIST.map(({ id, label, Icon }) => {
                      const isBusy = activeOAuthProvider === id;
                      const isDisabled = activeOAuthProvider !== null || skippingSignIn;
                      const status = providerStatuses?.[id];

                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => handleOAuthClick(id)}
                          disabled={isDisabled}
                          className="prism-provider-btn w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-white/[0.045] hover:bg-white/[0.08] border border-white/[0.1] text-sm font-medium text-slate-100 flex items-center justify-center gap-3 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap"
                        >
                          {isBusy ? (
                            <Loader2 className="w-[18px] h-[18px] animate-spin text-indigo-300 shrink-0" />
                          ) : (
                            <Icon className="w-[18px] h-[18px] shrink-0" />
                          )}
                          <span>
                            {isBusy
                              ? `Connecting to ${
                                  status?.label ||
                                  (id === 'google'
                                    ? 'Google'
                                    : id === 'github'
                                      ? 'GitHub'
                                      : id === 'apple'
                                        ? 'Apple'
                                        : 'Microsoft')
                                }...`
                              : label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Clean Divider */}
                  <div className="my-5 flex items-center gap-3" aria-hidden="true">
                    <div className="h-px flex-1 bg-white/[0.09]" />
                    <span className="text-xs text-slate-400">or</span>
                    <div className="h-px flex-1 bg-white/[0.09]" />
                  </div>

                  {/* Continue with Email */}
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => switchView('email-login')}
                      disabled={activeOAuthProvider !== null || skippingSignIn}
                      className="prism-provider-btn w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.13] text-sm font-medium text-white flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap"
                    >
                      <Mail className="w-[17px] h-[17px] text-slate-200 shrink-0" aria-hidden="true" />
                      <span>Continue with Email</span>
                    </button>

                    {/* Skip sign in */}
                    <button
                      type="button"
                      onClick={handleSkipSignIn}
                      disabled={activeOAuthProvider !== null || skippingSignIn}
                      className="prism-provider-btn w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-transparent hover:bg-white/[0.05] border border-white/[0.1] text-sm font-medium text-slate-200 hover:text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap"
                    >
                      {skippingSignIn ? (
                        <Loader2 className="w-[16px] h-[16px] animate-spin text-indigo-300 shrink-0" />
                      ) : null}
                      <span>{skippingSignIn ? 'Opening workspace...' : 'Skip sign in'}</span>
                      {!skippingSignIn && (
                        <ArrowRight className="w-[15px] h-[15px] text-slate-300 shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  <p className="mt-6 text-center text-sm text-slate-400">
                    New to Prism AI?{' '}
                    <button
                      type="button"
                      onClick={() => switchView('signup')}
                      disabled={activeOAuthProvider !== null || skippingSignIn}
                      className="font-medium text-slate-100 hover:text-indigo-300 underline-offset-4 hover:underline transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded"
                    >
                      Create an account
                    </button>
                  </p>
                </motion.div>
              )}

              {/* ============================================================= */}
              {/* VIEW 2: EMAIL LOGIN                                           */}
              {/* ============================================================= */}
              {view === 'email-login' && (
                <motion.div
                  key="email-login"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div className="text-center mb-6">
                    <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
                      Sign in with Email
                    </h1>
                    <p className="mt-1 text-sm text-slate-300/85">
                      Enter your Prism AI account credentials.
                    </p>
                  </div>

                  {errorMessage && (
                    <ErrorBanner message={errorMessage}>
                      {unverifiedEmail && (
                        <button
                          type="button"
                          onClick={() => handleResendVerification(unverifiedEmail)}
                          disabled={resendLoading}
                          className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 cursor-pointer"
                        >
                          {resendLoading ? 'Sending link...' : 'Resend verification link'}
                        </button>
                      )}
                    </ErrorBanner>
                  )}
                  {successMessage && <SuccessBanner message={successMessage} />}

                  <form onSubmit={handleEmailLoginSubmit} noValidate className="space-y-4">
                    <div>
                      <label
                        htmlFor="login-email"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Email address
                      </label>
                      <input
                        id="login-email"
                        type="email"
                        autoComplete="email"
                        required
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#08090b]/90 border border-white/[0.12] text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-zinc-300/75 focus:ring-2 focus:ring-zinc-300/20 transition-colors"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="login-password"
                          className="block text-xs font-medium text-slate-300"
                        >
                          Password
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setForgotEmail(loginEmail);
                            setForgotSent(false);
                            setPreviewResetUrl(null);
                            switchView('forgot-password');
                          }}
                          className="text-xs font-medium text-indigo-300 hover:text-indigo-200 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded"
                        >
                          Forgot password?
                        </button>
                      </div>
                      <div className="relative">
                        <input
                          id="login-password"
                          type={showLoginPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          required
                          value={loginPassword}
                          onChange={(e) => setLoginPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-xl bg-[#08090b]/90 border border-white/[0.12] text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-zinc-300/75 focus:ring-2 focus:ring-zinc-300/20 transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowLoginPassword((s) => !s)}
                          aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-lg"
                        >
                          {showLoginPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loginLoading}
                      className="prism-cta-frame w-full cursor-pointer disabled:opacity-65 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                    >
                      <span className="prism-cta-inner flex items-center justify-center gap-2 rounded-full w-full min-h-[46px] px-5 py-2.5 text-sm font-medium text-white whitespace-nowrap">
                        {loginLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>{loginLoading ? 'Signing in...' : 'Sign In'}</span>
                      </span>
                    </button>
                  </form>

                  <div className="mt-6 flex flex-col items-center gap-3 text-sm">
                    <button
                      type="button"
                      onClick={() => switchView('providers')}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>All sign-in options</span>
                    </button>
                    <p className="text-slate-400 text-xs">
                      Don&apos;t have an account?{' '}
                      <button
                        type="button"
                        onClick={() => switchView('signup')}
                        className="font-medium text-slate-100 hover:text-indigo-300 underline-offset-4 hover:underline transition-colors cursor-pointer"
                      >
                        Sign Up
                      </button>
                    </p>
                  </div>
                </motion.div>
              )}

              {/* ============================================================= */}
              {/* VIEW 3: SIGNUP                                                */}
              {/* ============================================================= */}
              {view === 'signup' && (
                <motion.div
                  key="signup"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div className="text-center mb-5">
                    <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
                      Create your account
                    </h1>
                    <p className="mt-1 text-sm text-slate-300/85">
                      Start your journey with Prism AI.
                    </p>
                  </div>

                  {errorMessage && (
                    <ErrorBanner message={errorMessage}>
                      {existingAccountEmail && (
                        <button
                          type="button"
                          onClick={() => {
                            setLoginEmail(existingAccountEmail);
                            switchView('email-login');
                          }}
                          className="mt-2 inline-flex items-center text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 cursor-pointer"
                        >
                          Sign in with {existingAccountEmail}
                        </button>
                      )}
                    </ErrorBanner>
                  )}

                  <form onSubmit={handleSignupSubmit} noValidate className="space-y-3.5">
                    <div>
                      <label
                        htmlFor="signup-name"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Full name
                      </label>
                      <input
                        id="signup-name"
                        type="text"
                        autoComplete="name"
                        required
                        value={signupName}
                        onChange={(e) => setSignupName(e.target.value)}
                        placeholder="Alex Rivera"
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#08090b]/90 border border-white/[0.12] text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-zinc-300/75 focus:ring-2 focus:ring-zinc-300/20 transition-colors"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="signup-email"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Email address
                      </label>
                      <input
                        id="signup-email"
                        type="email"
                        autoComplete="email"
                        required
                        value={signupEmail}
                        onChange={(e) => setSignupEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#08090b]/90 border border-white/[0.12] text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-zinc-300/75 focus:ring-2 focus:ring-zinc-300/20 transition-colors"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="signup-password"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Password
                      </label>
                      <div className="relative">
                        <input
                          id="signup-password"
                          type={showSignupPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          value={signupPassword}
                          onChange={(e) => setSignupPassword(e.target.value)}
                          placeholder="Create a strong password"
                          className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-xl bg-[#08090b]/90 border border-white/[0.12] text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-zinc-300/75 focus:ring-2 focus:ring-zinc-300/20 transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSignupPassword((s) => !s)}
                          aria-label={showSignupPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-lg"
                        >
                          {showSignupPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {signupPassword.length > 0 && (
                        <PasswordStrengthMeter strength={signupStrength} />
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="signup-confirm"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Confirm password
                      </label>
                      <div className="relative">
                        <input
                          id="signup-confirm"
                          type={showSignupConfirm ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          value={signupConfirm}
                          onChange={(e) => setSignupConfirm(e.target.value)}
                          placeholder="Re-enter your password"
                          className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-xl bg-[#08090b]/90 border border-white/[0.12] text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-zinc-300/75 focus:ring-2 focus:ring-zinc-300/20 transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSignupConfirm((s) => !s)}
                          aria-label={showSignupConfirm ? 'Hide confirm password' : 'Show confirm password'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-lg"
                        >
                          {showSignupConfirm ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {signupConfirm.length > 0 && signupPassword !== signupConfirm && (
                        <p className="mt-1.5 text-xs text-rose-300">Passwords do not match.</p>
                      )}
                    </div>

                    <div className="pt-1">
                      <button
                        type="submit"
                        disabled={signupLoading}
                        className="prism-cta-frame w-full cursor-pointer disabled:opacity-65 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                      >
                        <span className="prism-cta-inner flex items-center justify-center gap-2 rounded-full w-full min-h-[46px] px-5 py-2.5 text-sm font-medium text-white whitespace-nowrap">
                          {signupLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                          <span>{signupLoading ? 'Creating account...' : 'Create Account'}</span>
                        </span>
                      </button>
                    </div>
                  </form>

                  <div className="mt-5 flex flex-col items-center gap-2.5 text-sm">
                    <p className="text-slate-400 text-xs">
                      Already have an account?{' '}
                      <button
                        type="button"
                        onClick={() => switchView('email-login')}
                        className="font-medium text-slate-100 hover:text-indigo-300 underline-offset-4 hover:underline transition-colors cursor-pointer"
                      >
                        Sign In
                      </button>
                    </p>
                    <button
                      type="button"
                      onClick={() => switchView('providers')}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer py-1"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>All sign-in options</span>
                    </button>
                  </div>
                </motion.div>
              )}

              {/* ============================================================= */}
              {/* VIEW 4: EMAIL VERIFICATION                                    */}
              {/* ============================================================= */}
              {view === 'verify-email' && (
                <motion.div
                  key="verify-email"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                  className="text-center"
                >
                  <div className="mx-auto mb-4 w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center">
                    {verifyLoading ? (
                      <Loader2 className="w-5 h-5 text-indigo-300 animate-spin" />
                    ) : (
                      <Mail className="w-5 h-5 text-indigo-300" />
                    )}
                  </div>

                  <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
                    {verifyLoading ? 'Verifying your email' : 'Verify your email'}
                  </h1>

                  <p className="mt-2 text-sm text-slate-300/90 leading-relaxed">
                    {verifyLoading
                      ? 'Confirming your Prism AI verification token...'
                      : verifyEmailDelivered
                        ? `We sent a verification link to ${pendingVerifyEmail || 'your email address'}. Open the link to activate your account.`
                        : `Your account for ${pendingVerifyEmail || 'your email'} has been created and requires email verification before signing in.`}
                  </p>

                  <div className="mt-4 text-left">
                    {errorMessage && <ErrorBanner message={errorMessage} />}
                    {successMessage && <SuccessBanner message={successMessage} />}
                  </div>

                  {/* Transparent dev-preview verification panel when RESEND_API_KEY is not configured */}
                  {!verifyLoading && previewVerifyUrl && (
                    <div className="mt-4 p-3.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-left">
                      <p className="text-xs font-medium text-slate-200">
                        Email delivery not configured yet
                      </p>
                      <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                        Configure <code className="text-slate-200">RESEND_API_KEY</code> and{' '}
                        <code className="text-slate-200">EMAIL_FROM</code> in Settings &gt; Secrets
                        for production inbox delivery. In this preview, you can complete real token
                        verification directly:
                      </p>
                      <button
                        type="button"
                        onClick={() => handlePreviewLinkClick(previewVerifyUrl, 'verify')}
                        className="mt-3 w-full min-h-[42px] px-4 py-2 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/35 text-xs font-medium text-indigo-100 transition-colors cursor-pointer"
                      >
                        Verify Email Now
                      </button>
                    </div>
                  )}

                  {!verifyLoading && (
                    <div className="mt-6 flex flex-col items-center gap-3">
                      {pendingVerifyEmail && (
                        <button
                          type="button"
                          onClick={() => handleResendVerification(pendingVerifyEmail)}
                          disabled={resendLoading}
                          className="text-xs font-medium text-indigo-300 hover:text-indigo-200 transition-colors cursor-pointer py-1 disabled:opacity-50"
                        >
                          {resendLoading ? 'Sending new link...' : 'Resend verification link'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => switchView('email-login')}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer py-1"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Return to Sign In</span>
                      </button>
                    </div>
                  )}
                </motion.div>
              )}

              {/* ============================================================= */}
              {/* VIEW 5: FORGOT PASSWORD                                       */}
              {/* ============================================================= */}
              {view === 'forgot-password' && (
                <motion.div
                  key="forgot-password"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div className="text-center mb-6">
                    <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
                      Reset your password
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-300/85">
                      Enter your email address and we&apos;ll send a secure recovery link.
                    </p>
                  </div>

                  {errorMessage && <ErrorBanner message={errorMessage} />}
                  {successMessage && <SuccessBanner message={successMessage} />}

                  {!forgotSent ? (
                    <form onSubmit={handleForgotSubmit} noValidate className="space-y-4">
                      <div>
                        <label
                          htmlFor="forgot-email"
                          className="block text-xs font-medium text-slate-300 mb-1.5"
                        >
                          Email address
                        </label>
                        <input
                          id="forgot-email"
                          type="email"
                          autoComplete="email"
                          required
                          value={forgotEmail}
                          onChange={(e) => setForgotEmail(e.target.value)}
                          placeholder="you@example.com"
                          className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#060918]/80 border border-white/[0.12] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-400/75 focus:ring-2 focus:ring-indigo-400/25 transition-colors"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={forgotLoading}
                        className="prism-cta-frame w-full cursor-pointer disabled:opacity-65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                      >
                        <span className="prism-cta-inner flex items-center justify-center gap-2 rounded-full w-full min-h-[46px] px-5 py-2.5 text-sm font-medium text-white whitespace-nowrap">
                          {forgotLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                          <span>{forgotLoading ? 'Sending recovery link...' : 'Send Recovery Link'}</span>
                        </span>
                      </button>
                    </form>
                  ) : (
                    <div className="space-y-4">
                      {!resetEmailDelivered && previewResetUrl && (
                        <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-left">
                          <p className="text-xs font-medium text-slate-200">
                            Preview password recovery link
                          </p>
                          <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                            Add <code className="text-slate-200">RESEND_API_KEY</code> and{' '}
                            <code className="text-slate-200">EMAIL_FROM</code> in Settings &gt;
                            Secrets for real email delivery, or continue the token reset flow here:
                          </p>
                          <button
                            type="button"
                            onClick={() => handlePreviewLinkClick(previewResetUrl, 'reset')}
                            className="mt-3 w-full min-h-[42px] px-4 py-2 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/35 text-xs font-medium text-indigo-100 transition-colors cursor-pointer"
                          >
                            Open Password Reset Form
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setForgotSent(false);
                          setPreviewResetUrl(null);
                          clearFeedback();
                        }}
                        className="w-full min-h-[44px] rounded-xl bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.1] text-xs font-medium text-slate-200 transition-colors cursor-pointer"
                      >
                        Try a different email
                      </button>
                    </div>
                  )}

                  <div className="mt-6 text-center">
                    <button
                      type="button"
                      onClick={() => switchView('email-login')}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer py-1"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Return to Sign In</span>
                    </button>
                  </div>
                </motion.div>
              )}

              {/* ============================================================= */}
              {/* VIEW 6: RESET PASSWORD (TOKEN FORM)                           */}
              {/* ============================================================= */}
              {view === 'reset-password' && (
                <motion.div
                  key="reset-password"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div className="text-center mb-6">
                    <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
                      Choose a new password
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-300/85">
                      Set a strong new password for your Prism AI account.
                    </p>
                  </div>

                  {errorMessage && <ErrorBanner message={errorMessage} />}
                  {successMessage && <SuccessBanner message={successMessage} />}

                  <form onSubmit={handleResetSubmit} noValidate className="space-y-4">
                    <div>
                      <label
                        htmlFor="reset-password"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        New password
                      </label>
                      <div className="relative">
                        <input
                          id="reset-password"
                          type={showResetPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          value={resetPasswordVal}
                          onChange={(e) => setResetPasswordVal(e.target.value)}
                          placeholder="Create a strong password"
                          className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-xl bg-[#060918]/80 border border-white/[0.12] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-400/75 focus:ring-2 focus:ring-indigo-400/25 transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPassword((s) => !s)}
                          aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer rounded-lg"
                        >
                          {showResetPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {resetPasswordVal.length > 0 && (
                        <PasswordStrengthMeter strength={resetStrength} />
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="reset-confirm"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Confirm new password
                      </label>
                      <input
                        id="reset-confirm"
                        type={showResetPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        value={resetConfirmVal}
                        onChange={(e) => setResetConfirmVal(e.target.value)}
                        placeholder="Re-enter your new password"
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#060918]/80 border border-white/[0.12] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-400/75 focus:ring-2 focus:ring-indigo-400/25 transition-colors"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={resetLoading}
                      className="prism-cta-frame w-full cursor-pointer disabled:opacity-65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                    >
                      <span className="prism-cta-inner flex items-center justify-center gap-2 rounded-full w-full min-h-[46px] px-5 py-2.5 text-sm font-medium text-white whitespace-nowrap">
                        {resetLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>{resetLoading ? 'Updating password...' : 'Update Password'}</span>
                      </span>
                    </button>
                  </form>

                  <div className="mt-6 text-center">
                    <button
                      type="button"
                      onClick={() => switchView('email-login')}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer py-1"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Return to Sign In</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Quiet Optional Footer Navigation */}
        {onReplayIntro && (
          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={onReplayIntro}
              className="text-xs text-slate-400/80 hover:text-slate-200 transition-colors cursor-pointer py-2 px-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            >
              Replay Prism AI introduction
            </button>
          </div>
        )}
      </motion.div>
    </main>
  );
};

/* ------------------------------------------------------------------------- */
/* Subcomponents                                                             */
/* ------------------------------------------------------------------------- */

const ErrorBanner: React.FC<{ message: string; children?: React.ReactNode }> = ({
  message,
  children,
}) => (
  <div
    role="alert"
    className="mb-4 p-3.5 rounded-xl bg-rose-500/12 border border-rose-400/25 text-left"
  >
    <div className="flex items-start gap-2.5">
      <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-rose-100 leading-relaxed">{message}</p>
        {children}
      </div>
    </div>
  </div>
);

const SuccessBanner: React.FC<{ message: string }> = ({ message }) => (
  <div
    role="status"
    className="mb-4 p-3.5 rounded-xl bg-emerald-500/12 border border-emerald-400/25 text-left"
  >
    <div className="flex items-start gap-2.5">
      <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" aria-hidden="true" />
      <p className="text-xs text-emerald-100 leading-relaxed">{message}</p>
    </div>
  </div>
);

const ProviderSetupBanner: React.FC<{
  notice: ProviderConfigNotice;
  copied: boolean;
  onCopy: (url: string) => void;
  onDismiss: () => void;
}> = ({ notice, copied, onCopy, onDismiss }) => (
  <div
    role="alert"
    className="mb-4 p-4 rounded-xl bg-indigo-950/55 border border-indigo-400/25 text-left space-y-2.5"
  >
    <div className="flex items-start justify-between gap-2">
      <p className="text-xs font-semibold text-white">{notice.label} OAuth Setup Required</p>
      <button
        type="button"
        onClick={onDismiss}
        className="text-xs text-slate-400 hover:text-white cursor-pointer"
        aria-label="Dismiss setup instructions"
      >
        Dismiss
      </button>
    </div>

    <p className="text-xs text-slate-300 leading-relaxed">
      Add these environment variables in{' '}
      <span className="text-white font-medium">Vercel Project Settings &gt; Environment Variables</span>{' '}
      or <span className="text-white font-medium">Settings &gt; Secrets</span>:
    </p>
    <div className="flex flex-wrap gap-x-2 gap-y-1 font-mono text-[11px] text-indigo-200">
      {notice.requiredEnvVars.map((envVar) => (
        <code key={envVar} className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08]">
          {envVar}
        </code>
      ))}
    </div>

    <div className="pt-1">
      <p className="text-[11px] text-slate-400 mb-1">Authorized Redirect / Callback URL:</p>
      <div className="flex items-center gap-1.5">
        <code className="flex-1 truncate px-2 py-1.5 rounded-lg bg-[#050814] border border-white/[0.09] font-mono text-[11px] text-slate-200">
          {notice.callbackUrl}
        </code>
        <button
          type="button"
          onClick={() => onCopy(notice.callbackUrl)}
          className="p-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-slate-200 transition-colors cursor-pointer shrink-0"
          aria-label="Copy callback URL"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>

    {notice.docsUrl && (
      <a
        href={notice.docsUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-300 hover:text-indigo-200 transition-colors"
      >
        <span>Open {notice.label} Developer Console</span>
        <ExternalLink className="w-3 h-3" aria-hidden="true" />
      </a>
    )}
  </div>
);

const PasswordStrengthMeter: React.FC<{
  strength: ReturnType<typeof evaluatePasswordStrength>;
}> = ({ strength }) => {
  const barColors = [
    'bg-rose-400',
    'bg-amber-400',
    'bg-sky-400',
    'bg-emerald-400',
  ];
  const labelColor =
    strength.score <= 1
      ? 'text-rose-300'
      : strength.score === 2
        ? 'text-amber-300'
        : strength.score === 3
          ? 'text-sky-300'
          : 'text-emerald-300';

  return (
    <div className="mt-2 space-y-1.5" aria-live="polite">
      <div className="flex items-center gap-1.5">
        {[1, 2, 3, 4].map((level) => (
          <div
            key={level}
            className={`h-1 flex-1 rounded-full transition-colors ${
              strength.score >= level ? barColors[strength.score - 1] : 'bg-white/[0.1]'
            }`}
          />
        ))}
        <span className={`ml-1.5 text-[11px] font-medium ${labelColor}`}>
          {strength.label}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
        <span className={strength.checks.length ? 'text-emerald-300' : ''}>8+ characters</span>
        <span aria-hidden="true">·</span>
        <span className={strength.checks.hasLetter ? 'text-emerald-300' : ''}>Letter</span>
        <span aria-hidden="true">·</span>
        <span className={strength.checks.hasNumberOrSymbol ? 'text-emerald-300' : ''}>
          Number or symbol
        </span>
      </div>
    </div>
  );
};
