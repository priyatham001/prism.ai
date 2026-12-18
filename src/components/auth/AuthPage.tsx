import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Lock,
  Mail,
  Moon,
  Network,
  PauseCircle,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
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
import { useTheme } from '../../contexts/ThemeContext';
import { AuthBackdrop } from './AuthBackdrop';
import { HeroPrism3D, type PrismAuthFeedback, type PrismFocusZone } from './HeroPrism3D';
import {
  AppleIcon,
  GitHubIcon,
  GoogleIcon,
  MicrosoftIcon,
  PrismLogoMark,
} from './ProviderIcons';

type AuthView =
  | 'login'
  | 'signup'
  | 'verify-email'
  | 'forgot-password'
  | 'reset-password';

type AuthMethodHistoryId = OAuthProviderId | 'email';

const STORAGE_REMEMBERED_EMAIL = 'prism_remembered_email';
const STORAGE_LAST_PROVIDER = 'prism_last_auth_provider';
const STORAGE_REDUCE_MOTION = 'prism_reduce_motion';

export interface AuthPageProps {
  onAuthenticated: (user: AuthUser) => void;
  onReplayIntro?: () => void;
  initialVerifyToken?: string | null;
  initialResetToken?: string | null;
  onConsumeUrlTokens?: () => void;
  isExiting?: boolean;
}

const PRIMARY_OAUTH_PROVIDERS: Array<{
  id: 'github' | 'google';
  label: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'github', label: 'Continue with GitHub', Icon: GitHubIcon },
  { id: 'google', label: 'Continue with Google', Icon: GoogleIcon },
];

const OPTIONAL_OAUTH_PROVIDERS: Array<{
  id: 'apple' | 'microsoft';
  label: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'apple', label: 'Apple', Icon: AppleIcon },
  { id: 'microsoft', label: 'Microsoft', Icon: MicrosoftIcon },
];

function readInitialRememberedEmail(): string {
  try {
    return window.localStorage.getItem(STORAGE_REMEMBERED_EMAIL) || '';
  } catch {
    return '';
  }
}

function readInitialLastProvider(): AuthMethodHistoryId | null {
  try {
    const val = window.localStorage.getItem(STORAGE_LAST_PROVIDER);
    if (
      val === 'github' ||
      val === 'google' ||
      val === 'apple' ||
      val === 'microsoft' ||
      val === 'email'
    ) {
      return val;
    }
    return null;
  } catch {
    return null;
  }
}

function readInitialReduceMotion(): boolean {
  try {
    const stored = window.localStorage.getItem(STORAGE_REDUCE_MOTION);
    if (stored === 'true') return true;
    if (stored === 'false') return false;
  } catch {
    // Ignore storage read failure
  }
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}

export const AuthPage: React.FC<AuthPageProps> = ({
  onAuthenticated,
  onReplayIntro,
  initialVerifyToken,
  initialResetToken,
  onConsumeUrlTokens,
  isExiting = false,
}) => {
  const { theme, toggleTheme } = useTheme();
  const isLight = theme === 'light';

  const [view, setView] = useState<AuthView>(() => {
    if (initialVerifyToken) return 'verify-email';
    if (initialResetToken) return 'reset-password';
    return 'login';
  });

  const [reduceMotion, setReduceMotion] = useState<boolean>(readInitialReduceMotion);
  const [focusZone, setFocusZone] = useState<PrismFocusZone>('idle');
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [lastUsedProvider, setLastUsedProvider] = useState<AuthMethodHistoryId | null>(
    readInitialLastProvider,
  );

  const glassCardRef = useRef<HTMLDivElement | null>(null);
  const finePointerRef = useRef(true);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    finePointerRef.current = !coarse && !reduceMotion;
  }, [reduceMotion]);

  const handleToggleReduceMotion = useCallback(() => {
    setReduceMotion((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_REDUCE_MOTION, String(next));
      } catch {
        // Non-fatal
      }
      return next;
    });
  }, []);

  const handleCardSurfaceMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!finePointerRef.current || reduceMotion || e.pointerType === 'touch' || isExiting) return;
      const card = glassCardRef.current;
      if (!card) return;
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      card.style.setProperty('--card-mx', `${x.toFixed(1)}px`);
      card.style.setProperty('--card-my', `${y.toFixed(1)}px`);

      const dx = Math.max(0, rect.left - e.clientX, e.clientX - rect.right);
      const dy = Math.max(0, rect.top - e.clientY, e.clientY - rect.bottom);
      const dist = Math.hypot(dx, dy);
      const prox = Math.max(0, Math.min(1, 1 - dist / 260));
      card.style.setProperty('--card-prox', prox.toFixed(3));
    },
    [isExiting, reduceMotion],
  );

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
  const [authSucceeded, setAuthSucceeded] = useState(false);

  // Email Login state (pre-populated only if user previously opted into Remember me)
  const initialRemembered = useMemo(readInitialRememberedEmail, []);
  const [loginEmail, setLoginEmail] = useState<string>(initialRemembered);
  const [loginPassword, setLoginPassword] = useState('');
  const [rememberMe, setRememberMe] = useState<boolean>(Boolean(initialRemembered));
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
      setFocusZone('idle');
      setView(next);
    },
    [clearFeedback],
  );

  const completeAuthentication = useCallback(
    (user: AuthUser, methodUsed?: AuthMethodHistoryId) => {
      if (methodUsed) {
        try {
          window.localStorage.setItem(STORAGE_LAST_PROVIDER, methodUsed);
          setLastUsedProvider(methodUsed);
        } catch {
          // Ignore storage write failure
        }
      }
      setAuthSucceeded(true);
      onAuthenticated(user);
    },
    [onAuthenticated],
  );

  // Load real provider readiness status & backend health
  useEffect(() => {
    let active = true;
    fetchAuthProviders()
      .then((res) => {
        if (active) setProviderStatuses(res.providers);
      })
      .catch(() => {
        // Non-fatal: clicking any provider still queries the backend directly
      });

    fetch('/api/health', { method: 'GET', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data && data.ok === true) {
          setApiHealthy(true);
        }
      })
      .catch(() => {
        if (active) setApiHealthy(false);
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
          setSuccessMessage('Your email has been verified. Entering PRISM AI...');
          window.setTimeout(() => {
            completeAuthentication(res.user!, 'email');
          }, 500);
        } else {
          setErrorMessage(res.error || 'Verification link is invalid or has expired.');
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to verify email.');
      } finally {
        setVerifyLoading(false);
      }
    },
    [clearFeedback, completeAuthentication, onConsumeUrlTokens],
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
        const finishedProvider = activeOAuthProvider || undefined;
        stopPopupPolling();
        popupRef.current = null;
        try {
          const me = await fetchCurrentUser();
          setActiveOAuthProvider(null);
          if (me.authenticated && me.user) {
            completeAuthentication(me.user, finishedProvider);
          } else {
            setErrorMessage(
              'Sign-in completed, but the session cookie could not be verified. Ensure cookies are enabled for this browser.',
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
  }, [activeOAuthProvider, completeAuthentication, stopPopupPolling]);

  // Real OAuth provider click handler (Google & GitHub use Firebase Auth with server OAuth fallback)
  const handleOAuthClick = async (provider: OAuthProviderId) => {
    if (activeOAuthProvider || loginLoading || skippingSignIn) return;
    clearFeedback();
    setActiveOAuthProvider(provider);

    if (provider === 'google') {
      try {
        const res = await signInWithFirebaseGoogle();
        if (res.redirecting) return;
        setActiveOAuthProvider(null);
        if (res.ok && res.user) {
          completeAuthentication(res.user, 'google');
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
        if (res.redirecting) return;
        if (res.ok && res.user) {
          setActiveOAuthProvider(null);
          completeAuthentication(res.user, 'github');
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

        try {
          const me = await fetchCurrentUser();
          if (me.authenticated && me.user) {
            completeAuthentication(me.user, provider);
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
    if (skippingSignIn || activeOAuthProvider || loginLoading) return;
    clearFeedback();
    setSkippingSignIn(true);
    try {
      const res = await continueAsGuest();
      if (res.ok && res.user) {
        completeAuthentication(res.user);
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
    if (loginLoading || activeOAuthProvider || skippingSignIn) return;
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
        try {
          if (rememberMe) {
            window.localStorage.setItem(STORAGE_REMEMBERED_EMAIL, trimmedEmail);
          } else {
            window.localStorage.removeItem(STORAGE_REMEMBERED_EMAIL);
          }
        } catch {
          // Ignore storage error
        }
        completeAuthentication(res.user, 'email');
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
    if (
      !signupStrength.checks.length ||
      !signupStrength.checks.hasLetter ||
      !signupStrength.checks.hasNumberOrSymbol
    ) {
      setErrorMessage(
        'Password must be at least 8 characters and include a letter and a number or symbol.',
      );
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
          completeAuthentication(res.user, 'email');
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
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to resend verification email.',
      );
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
    if (
      !resetStrength.checks.length ||
      !resetStrength.checks.hasLetter ||
      !resetStrength.checks.hasNumberOrSymbol
    ) {
      setErrorMessage(
        'New password must be at least 8 characters and include a letter and a number or symbol.',
      );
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
        setView('login');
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

  const isAnySubmitting =
    loginLoading ||
    signupLoading ||
    forgotLoading ||
    resetLoading ||
    verifyLoading ||
    skippingSignIn ||
    activeOAuthProvider !== null;

  const prismAuthState: PrismAuthFeedback = authSucceeded
    ? 'success'
    : isAnySubmitting
      ? 'loading'
      : errorMessage
        ? 'error'
        : 'idle';

  const configuredOptionalProviders = OPTIONAL_OAUTH_PROVIDERS.filter(
    (item) => providerStatuses?.[item.id]?.configured,
  );

  // Dual-theme classes keeping razor-sharp contrast in both Dark Space and Light Atmosphere
  const inputBaseClass = isLight
    ? 'w-full min-h-[44px] py-2.5 rounded-xl bg-white/85 border border-slate-300/85 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-cyan-400/30 transition-colors'
    : 'w-full min-h-[44px] py-2.5 rounded-xl bg-[#040B1C]/80 border border-white/[0.12] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400/80 focus:ring-2 focus:ring-cyan-400/20 transition-colors';

  const labelClass = isLight
    ? 'block text-xs font-medium text-slate-700 mb-1.5'
    : 'block text-xs font-medium text-slate-300 mb-1.5';

  const inputIconClass = isLight ? 'text-slate-400' : 'text-slate-400';

  const secondaryLinkClass = isLight
    ? 'text-xs font-medium text-blue-600 hover:text-blue-700 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded'
    : 'text-xs font-medium text-cyan-300 hover:text-cyan-200 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded';

  return (
    <main
      onPointerMove={handleCardSurfaceMove}
      onPointerLeave={handleCardSurfaceLeave}
      className={`relative min-h-[100dvh] w-full flex flex-col justify-between overflow-x-hidden ${
        reduceMotion ? 'prism-reduce-motion' : ''
      } ${isLight ? 'text-slate-900' : 'text-slate-100'}`}
      aria-label="PRISM AI Authentication"
    >
      <AuthBackdrop
        reduceMotion={reduceMotion}
        focusZone={focusZone}
        isAuthenticating={isAnySubmitting || authSucceeded}
        theme={theme}
      />

      {/* Top Navigation & Utility Bar */}
      <header className="relative z-20 w-full max-w-[1380px] mx-auto px-4 sm:px-8 pt-4 sm:pt-5 flex items-center justify-between gap-4">
        {/* Brand Identity Lockup */}
        <div className="flex items-center gap-3">
          <div className="relative flex items-center justify-center w-9 h-9 shrink-0">
            <span
              aria-hidden="true"
              className="prism-auth-mark-glow pointer-events-none absolute -inset-2 rounded-full"
            />
            <PrismLogoMark className="relative w-8 h-8 shrink-0 prism-auth-mark-icon" />
          </div>
          <div className="leading-tight">
            <span
              className={`font-display block text-base sm:text-lg font-semibold tracking-[0.16em] ${
                isLight ? 'text-slate-900' : 'prism-brand-wordmark prism-auth-wordmark-sweep'
              }`}
            >
              PRISM AI
            </span>
            <span
              className={`block text-[11px] tracking-[0.12em] ${
                isLight ? 'text-slate-600' : 'text-cyan-200/75'
              }`}
            >
              Build &bull; Analyze &bull; Innovate
            </span>
          </div>
        </div>

        {/* Top-Right Accessibility & Theme Controls */}
        <div className="flex items-center gap-2">
          {onReplayIntro && (
            <button
              type="button"
              onClick={onReplayIntro}
              className={`hidden sm:inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 ${
                isLight
                  ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-900/5 focus-visible:ring-blue-500'
                  : 'text-slate-300/85 hover:text-white hover:bg-white/[0.06] focus-visible:ring-cyan-400'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Intro</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleReduceMotion}
            aria-pressed={reduceMotion}
            title={reduceMotion ? 'Resume animations' : 'Reduce motion animations'}
            className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 ${
              isLight
                ? 'bg-white/75 hover:bg-white border-slate-300/80 text-slate-700 focus-visible:ring-blue-500'
                : 'bg-white/[0.05] hover:bg-white/[0.09] border-white/[0.12] text-slate-200 focus-visible:ring-cyan-400'
            } ${reduceMotion ? (isLight ? 'ring-1 ring-blue-500/40' : 'ring-1 ring-cyan-400/50') : ''}`}
          >
            {reduceMotion ? (
              <PauseCircle className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden xs:inline sm:inline">Reduce Motion</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isLight ? 'Switch to dark space theme' : 'Switch to light theme'}
            title={isLight ? 'Switch to dark mode' : 'Switch to light mode'}
            className={`inline-flex items-center justify-center w-[38px] h-[38px] rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 ${
              isLight
                ? 'bg-white/75 hover:bg-white border-slate-300/80 text-slate-700 focus-visible:ring-blue-500'
                : 'bg-white/[0.05] hover:bg-white/[0.09] border-white/[0.12] text-slate-200 focus-visible:ring-cyan-400'
            }`}
          >
            {isLight ? (
              <Moon className="w-4 h-4 text-slate-700" aria-hidden="true" />
            ) : (
              <Sun className="w-4 h-4 text-amber-300" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Main Split-Screen Stage */}
      <div className="relative z-10 w-full max-w-[1380px] mx-auto px-4 sm:px-8 py-6 lg:py-8 flex-1 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          {/* =============================================================== */}
          {/* LEFT HERO SECTION: Welcome Copy + 3D Crystal Prism + Features   */}
          {/* =============================================================== */}
          <motion.section
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={isExiting ? { opacity: 0, x: -16 } : { opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-7 flex flex-col justify-center space-y-5 lg:space-y-6 order-1"
            aria-label="PRISM AI Overview"
          >
            {/* Welcome Heading */}
            <div className="text-center lg:text-left max-w-2xl mx-auto lg:mx-0">
              <h1
                className={`font-display text-3xl sm:text-4xl xl:text-[2.75rem] font-semibold tracking-tight leading-[1.12] [text-wrap:balance] ${
                  isLight ? 'text-slate-900' : 'text-white'
                }`}
              >
                Welcome to{' '}
                <span className={isLight ? 'prism-auth-gradient-text--light' : 'prism-auth-gradient-text'}>
                  PRISM AI
                </span>{' '}
                Studio
              </h1>
              <p
                className={`mt-2.5 text-sm sm:text-base leading-relaxed ${
                  isLight ? 'text-slate-600' : 'text-slate-300/85'
                }`}
              >
                Your Complete AI-Powered Development Environment
              </p>
            </div>

            {/* Interactive 3D Floating Crystal Prism Centerpiece */}
            <div className="relative w-full h-[180px] sm:h-[235px] lg:h-[280px] xl:h-[300px] flex items-center justify-center lg:justify-start">
              <HeroPrism3D
                reduceMotion={reduceMotion}
                focusZone={focusZone}
                authState={prismAuthState}
                theme={theme}
                className="w-full max-w-[440px] h-full"
              />
            </div>

            {/* Three Feature Glass Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-2xl mx-auto lg:mx-0">
              {/* Feature 1: Multi-Agent Code Review */}
              <div
                className={`prism-auth-feature-card rounded-xl p-3.5 sm:p-4 border backdrop-blur-md ${
                  isLight
                    ? 'bg-white/70 border-violet-300/60 hover:border-violet-400 shadow-sm'
                    : 'bg-[#081228]/65 border-violet-400/25 hover:border-violet-400/55 shadow-[0_8px_28px_-12px_rgba(139,53,255,0.35)]'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      isLight
                        ? 'bg-violet-100 text-violet-700'
                        : 'bg-violet-500/15 border border-violet-400/30 text-violet-300'
                    }`}
                  >
                    <Network className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <span className="flex items-center gap-1" aria-hidden="true">
                    <span className="w-1.5 h-1.5 rounded-full bg-violet-400/80 animate-pulse" />
                    <span className="w-3 h-[1px] bg-violet-400/40" />
                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-400/80" />
                  </span>
                </div>
                <h2
                  className={`text-xs sm:text-[13px] font-semibold leading-snug ${
                    isLight ? 'text-slate-900' : 'text-white'
                  }`}
                >
                  Multi-Agent Code Review
                </h2>
                <p
                  className={`mt-1 text-[11.5px] leading-relaxed ${
                    isLight ? 'text-slate-600' : 'text-slate-400'
                  }`}
                >
                  Collaborative AI for better code.
                </p>
              </div>

              {/* Feature 2: GitHub Sync */}
              <div
                className={`prism-auth-feature-card rounded-xl p-3.5 sm:p-4 border backdrop-blur-md ${
                  isLight
                    ? 'bg-white/70 border-cyan-300/70 hover:border-cyan-500 shadow-sm'
                    : 'bg-[#081228]/65 border-cyan-400/25 hover:border-cyan-400/55 shadow-[0_8px_28px_-12px_rgba(0,207,255,0.3)]'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      isLight
                        ? 'bg-cyan-100 text-cyan-700'
                        : 'bg-cyan-500/15 border border-cyan-400/30 text-cyan-300'
                    }`}
                  >
                    <GitHubIcon className="w-4 h-4" />
                  </div>
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-6 rounded-full bg-gradient-to-r from-cyan-400/70 to-blue-500/40"
                  />
                </div>
                <h2
                  className={`text-xs sm:text-[13px] font-semibold leading-snug ${
                    isLight ? 'text-slate-900' : 'text-white'
                  }`}
                >
                  GitHub Sync
                </h2>
                <p
                  className={`mt-1 text-[11.5px] leading-relaxed ${
                    isLight ? 'text-slate-600' : 'text-slate-400'
                  }`}
                >
                  Connect and sync seamlessly.
                </p>
              </div>

              {/* Feature 3: AI Workspace */}
              <div
                className={`prism-auth-feature-card rounded-xl p-3.5 sm:p-4 border backdrop-blur-md ${
                  isLight
                    ? 'bg-white/70 border-blue-300/70 hover:border-blue-500 shadow-sm'
                    : 'bg-[#081228]/65 border-blue-400/25 hover:border-blue-400/55 shadow-[0_8px_28px_-12px_rgba(59,130,246,0.32)]'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      isLight
                        ? 'bg-blue-100 text-blue-700'
                        : 'bg-blue-500/15 border border-blue-400/30 text-blue-300'
                    }`}
                  >
                    <Terminal className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-4 rounded-full bg-gradient-to-r from-blue-400/70 to-violet-400/70"
                  />
                </div>
                <h2
                  className={`text-xs sm:text-[13px] font-semibold leading-snug ${
                    isLight ? 'text-slate-900' : 'text-white'
                  }`}
                >
                  AI Workspace
                </h2>
                <p
                  className={`mt-1 text-[11.5px] leading-relaxed ${
                    isLight ? 'text-slate-600' : 'text-slate-400'
                  }`}
                >
                  Build, analyze and deploy faster.
                </p>
              </div>
            </div>
          </motion.section>

          {/* =============================================================== */}
          {/* RIGHT AUTH SECTION: Frosted Glassmorphism Login Card            */}
          {/* =============================================================== */}
          <motion.section
            initial={reduceMotion ? false : { opacity: 0, y: 16, scale: 0.985 }}
            animate={
              isExiting
                ? { opacity: 0, y: -6, scale: 0.955 }
                : { opacity: 1, y: 0, scale: 1 }
            }
            transition={{ duration: isExiting ? 0.36 : 0.44, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-5 flex justify-center lg:justify-end order-2"
            aria-label="Sign in card"
          >
            <div
              ref={glassCardRef}
              className={`prism-auth-glass-card w-full max-w-[440px] relative overflow-hidden rounded-2xl ${
                isLight ? 'prism-auth-glass-card--light' : ''
              }`}
            >
              {/* Holographic Spectral Top Border Accent */}
              <div className="prism-spectrum-line h-[2.5px] w-full opacity-95" aria-hidden="true" />

              <div className="relative z-10 px-6 py-7 sm:px-8 sm:py-8">
                <AnimatePresence mode="wait">
                  {/* ======================================================= */}
                  {/* VIEW 1: UNIFIED LOGIN (OAuth + Email & Password)        */}
                  {/* ======================================================= */}
                  {view === 'login' && (
                    <motion.div
                      key="login"
                      initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, y: -6 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <div className="text-center mb-5">
                        <h2
                          className={`font-display text-2xl font-semibold tracking-tight ${
                            isLight ? 'text-slate-900' : 'text-white'
                          }`}
                        >
                          Welcome Back
                        </h2>
                        <p
                          className={`mt-1 text-xs sm:text-sm ${
                            isLight ? 'text-slate-600' : 'text-slate-300/85'
                          }`}
                        >
                          Sign in to continue your journey with PRISM AI.
                        </p>
                      </div>

                      {errorMessage && (
                        <ErrorBanner message={errorMessage} isLight={isLight}>
                          {unverifiedEmail && (
                            <button
                              type="button"
                              onClick={() => handleResendVerification(unverifiedEmail)}
                              disabled={resendLoading}
                              className={`mt-2 inline-flex items-center gap-1.5 text-xs font-medium underline underline-offset-4 cursor-pointer ${
                                isLight
                                  ? 'text-blue-700 hover:text-blue-800'
                                  : 'text-cyan-300 hover:text-cyan-200'
                              }`}
                            >
                              {resendLoading ? 'Sending link...' : 'Resend verification link'}
                            </button>
                          )}
                        </ErrorBanner>
                      )}
                      {successMessage && <SuccessBanner message={successMessage} isLight={isLight} />}

                      {configNotice && (
                        <ProviderSetupBanner
                          notice={configNotice}
                          copied={copiedCallback}
                          isLight={isLight}
                          onCopy={handleCopyCallback}
                          onDismiss={() => setConfigNotice(null)}
                        />
                      )}

                      {/* OAuth Social Providers */}
                      <div className="space-y-2.5">
                        {PRIMARY_OAUTH_PROVIDERS.map(({ id, label, Icon }) => {
                          const isBusy = activeOAuthProvider === id;
                          const isDisabled = isAnySubmitting;
                          const status = providerStatuses?.[id];
                          const isLastUsed = lastUsedProvider === id;

                          return (
                            <button
                              key={id}
                              type="button"
                              onClick={() => handleOAuthClick(id)}
                              disabled={isDisabled}
                              className={`prism-provider-btn w-full min-h-[44px] px-4 py-2.5 rounded-xl border text-sm font-medium flex items-center justify-between gap-3 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 whitespace-nowrap ${
                                isLight
                                  ? 'bg-white/90 hover:bg-white border-slate-300/90 text-slate-800 focus-visible:ring-blue-500'
                                  : 'bg-white/[0.045] hover:bg-white/[0.09] border-white/[0.12] text-slate-100 focus-visible:ring-cyan-400'
                              }`}
                            >
                              <span className="flex items-center gap-2.5">
                                {isBusy ? (
                                  <Loader2
                                    className={`w-[18px] h-[18px] animate-spin shrink-0 ${
                                      isLight ? 'text-blue-600' : 'text-cyan-300'
                                    }`}
                                  />
                                ) : (
                                  <Icon className="w-[18px] h-[18px] shrink-0" />
                                )}
                                <span>
                                  {isBusy
                                    ? `Connecting to ${status?.label || (id === 'github' ? 'GitHub' : 'Google')}...`
                                    : label}
                                </span>
                              </span>
                              {isLastUsed ? (
                                <span
                                  className={`text-[11px] font-medium ${
                                    isLight ? 'text-blue-600' : 'text-cyan-300/90'
                                  }`}
                                >
                                  Last used
                                </span>
                              ) : (
                                <ArrowRight
                                  className={`w-3.5 h-3.5 opacity-60 shrink-0 ${
                                    isLight ? 'text-slate-500' : 'text-slate-400'
                                  }`}
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          );
                        })}

                        {configuredOptionalProviders.length > 0 && (
                          <div className="grid grid-cols-2 gap-2">
                            {configuredOptionalProviders.map(({ id, label, Icon }) => {
                              const isBusy = activeOAuthProvider === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  onClick={() => handleOAuthClick(id)}
                                  disabled={isAnySubmitting}
                                  className={`prism-provider-btn min-h-[42px] px-3 py-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55 ${
                                    isLight
                                      ? 'bg-white/85 hover:bg-white border-slate-300/85 text-slate-800'
                                      : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.11] text-slate-200'
                                  }`}
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Icon className="w-4 h-4 shrink-0" />
                                  )}
                                  <span>{label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Clean Divider */}
                      <div className="my-4.5 flex items-center gap-3" aria-hidden="true">
                        <div className={`h-px flex-1 ${isLight ? 'bg-slate-300/80' : 'bg-white/[0.1]'}`} />
                        <span
                          className={`text-[10.5px] font-medium tracking-[0.14em] uppercase ${
                            isLight ? 'text-slate-500' : 'text-slate-400'
                          }`}
                        >
                          OR CONTINUE WITH EMAIL
                        </span>
                        <div className={`h-px flex-1 ${isLight ? 'bg-slate-300/80' : 'bg-white/[0.1]'}`} />
                      </div>

                      {/* Direct Email & Password Sign-In Form */}
                      <form onSubmit={handleEmailLoginSubmit} noValidate className="space-y-3.5">
                        <div>
                          <label htmlFor="login-email" className={labelClass}>
                            Email address
                          </label>
                          <div className="relative">
                            <Mail
                              className={`pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 ${inputIconClass}`}
                              aria-hidden="true"
                            />
                            <input
                              id="login-email"
                              type="email"
                              autoComplete="email"
                              required
                              value={loginEmail}
                              onFocus={() => setFocusZone('email')}
                              onBlur={() => setFocusZone('idle')}
                              onChange={(e) => setLoginEmail(e.target.value)}
                              placeholder="you@example.com"
                              className={`${inputBaseClass} pl-10 pr-3.5`}
                            />
                          </div>
                        </div>

                        <div>
                          <label htmlFor="login-password" className={labelClass}>
                            Password
                          </label>
                          <div className="relative">
                            <Lock
                              className={`pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 ${inputIconClass}`}
                              aria-hidden="true"
                            />
                            <input
                              id="login-password"
                              type={showLoginPassword ? 'text' : 'password'}
                              autoComplete="current-password"
                              required
                              value={loginPassword}
                              onFocus={() => setFocusZone('password')}
                              onBlur={() => setFocusZone('idle')}
                              onChange={(e) => setLoginPassword(e.target.value)}
                              placeholder="Enter your password"
                              className={`${inputBaseClass} pl-10 pr-11`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowLoginPassword((s) => !s)}
                              aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                              className={`absolute right-1.5 top-1/2 -translate-y-1/2 p-2 transition-colors cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 ${
                                isLight
                                  ? 'text-slate-500 hover:text-slate-800 focus-visible:ring-blue-500'
                                  : 'text-slate-400 hover:text-slate-200 focus-visible:ring-cyan-400'
                              }`}
                            >
                              {showLoginPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Remember me + Forgot password */}
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <label className="inline-flex items-center gap-2 cursor-pointer select-none min-h-[32px]">
                            <input
                              type="checkbox"
                              checked={rememberMe}
                              onChange={(e) => setRememberMe(e.target.checked)}
                              className="w-4 h-4 rounded border-slate-400 text-cyan-500 focus:ring-cyan-400 accent-cyan-500 cursor-pointer"
                            />
                            <span
                              className={`text-xs ${
                                isLight ? 'text-slate-600' : 'text-slate-300'
                              }`}
                            >
                              Remember email
                            </span>
                          </label>

                          <button
                            type="button"
                            onClick={() => {
                              setForgotEmail(loginEmail);
                              setForgotSent(false);
                              setPreviewResetUrl(null);
                              switchView('forgot-password');
                            }}
                            className={secondaryLinkClass}
                          >
                            Forgot password?
                          </button>
                        </div>

                        <button
                          type="submit"
                          disabled={isAnySubmitting}
                          className="prism-auth-primary-btn w-full min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 whitespace-nowrap"
                        >
                          {loginLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                          <span>{loginLoading ? 'Signing in...' : 'Sign In'}</span>
                          {!loginLoading && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                        </button>
                      </form>

                      {/* Create Account + Guest Access Footer Links */}
                      <div
                        className={`mt-5 pt-4 border-t flex flex-col items-center gap-2.5 text-center ${
                          isLight ? 'border-slate-200/90' : 'border-white/[0.08]'
                        }`}
                      >
                        <p className={`text-xs ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>
                          New to PRISM AI?{' '}
                          <button
                            type="button"
                            onClick={() => switchView('signup')}
                            disabled={isAnySubmitting}
                            className={`font-semibold underline-offset-4 hover:underline transition-colors cursor-pointer disabled:opacity-55 ${
                              isLight
                                ? 'text-blue-600 hover:text-blue-700'
                                : 'text-white hover:text-cyan-300'
                            }`}
                          >
                            Create Account
                          </button>
                        </p>

                        <button
                          type="button"
                          onClick={handleSkipSignIn}
                          disabled={isAnySubmitting}
                          className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-55 ${
                            isLight
                              ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-900/5'
                              : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
                          }`}
                        >
                          {skippingSignIn && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>{skippingSignIn ? 'Opening workspace...' : 'Skip sign in (Guest)'}</span>
                          {!skippingSignIn && <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />}
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* VIEW 2: SIGNUP                                          */}
                  {/* ======================================================= */}
                  {view === 'signup' && (
                    <motion.div
                      key="signup"
                      initial={reduceMotion ? false : { opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, x: -10 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <div className="text-center mb-5">
                        <h2
                          className={`font-display text-2xl font-semibold tracking-tight ${
                            isLight ? 'text-slate-900' : 'text-white'
                          }`}
                        >
                          Create your account
                        </h2>
                        <p
                          className={`mt-1 text-xs sm:text-sm ${
                            isLight ? 'text-slate-600' : 'text-slate-300/85'
                          }`}
                        >
                          Start your journey with PRISM AI Studio.
                        </p>
                      </div>

                      {errorMessage && (
                        <ErrorBanner message={errorMessage} isLight={isLight}>
                          {existingAccountEmail && (
                            <button
                              type="button"
                              onClick={() => {
                                setLoginEmail(existingAccountEmail);
                                switchView('login');
                              }}
                              className={`mt-2 inline-flex items-center text-xs font-medium underline underline-offset-4 cursor-pointer ${
                                isLight
                                  ? 'text-blue-700 hover:text-blue-800'
                                  : 'text-cyan-300 hover:text-cyan-200'
                              }`}
                            >
                              Sign in with {existingAccountEmail}
                            </button>
                          )}
                        </ErrorBanner>
                      )}

                      <form onSubmit={handleSignupSubmit} noValidate className="space-y-3.5">
                        <div>
                          <label htmlFor="signup-name" className={labelClass}>
                            Full name
                          </label>
                          <input
                            id="signup-name"
                            type="text"
                            autoComplete="name"
                            required
                            value={signupName}
                            onFocus={() => setFocusZone('email')}
                            onBlur={() => setFocusZone('idle')}
                            onChange={(e) => setSignupName(e.target.value)}
                            placeholder="Alex Rivera"
                            className={`${inputBaseClass} px-3.5`}
                          />
                        </div>

                        <div>
                          <label htmlFor="signup-email" className={labelClass}>
                            Email address
                          </label>
                          <input
                            id="signup-email"
                            type="email"
                            autoComplete="email"
                            required
                            value={signupEmail}
                            onFocus={() => setFocusZone('email')}
                            onBlur={() => setFocusZone('idle')}
                            onChange={(e) => setSignupEmail(e.target.value)}
                            placeholder="you@example.com"
                            className={`${inputBaseClass} px-3.5`}
                          />
                        </div>

                        <div>
                          <label htmlFor="signup-password" className={labelClass}>
                            Password
                          </label>
                          <div className="relative">
                            <input
                              id="signup-password"
                              type={showSignupPassword ? 'text' : 'password'}
                              autoComplete="new-password"
                              required
                              value={signupPassword}
                              onFocus={() => setFocusZone('password')}
                              onBlur={() => setFocusZone('idle')}
                              onChange={(e) => setSignupPassword(e.target.value)}
                              placeholder="Create a strong password"
                              className={`${inputBaseClass} pl-3.5 pr-11`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowSignupPassword((s) => !s)}
                              aria-label={showSignupPassword ? 'Hide password' : 'Show password'}
                              className={`absolute right-1.5 top-1/2 -translate-y-1/2 p-2 rounded-lg cursor-pointer ${
                                isLight
                                  ? 'text-slate-500 hover:text-slate-800'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {showSignupPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>

                          {signupPassword.length > 0 && (
                            <PasswordStrengthMeter strength={signupStrength} isLight={isLight} />
                          )}
                        </div>

                        <div>
                          <label htmlFor="signup-confirm" className={labelClass}>
                            Confirm password
                          </label>
                          <div className="relative">
                            <input
                              id="signup-confirm"
                              type={showSignupConfirm ? 'text' : 'password'}
                              autoComplete="new-password"
                              required
                              value={signupConfirm}
                              onFocus={() => setFocusZone('password')}
                              onBlur={() => setFocusZone('idle')}
                              onChange={(e) => setSignupConfirm(e.target.value)}
                              placeholder="Re-enter your password"
                              className={`${inputBaseClass} pl-3.5 pr-11`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowSignupConfirm((s) => !s)}
                              aria-label={
                                showSignupConfirm ? 'Hide confirm password' : 'Show confirm password'
                              }
                              className={`absolute right-1.5 top-1/2 -translate-y-1/2 p-2 rounded-lg cursor-pointer ${
                                isLight
                                  ? 'text-slate-500 hover:text-slate-800'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {showSignupConfirm ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                          {signupConfirm.length > 0 && signupPassword !== signupConfirm && (
                            <p className={`mt-1.5 text-xs ${isLight ? 'text-rose-600' : 'text-rose-300'}`}>
                              Passwords do not match.
                            </p>
                          )}
                        </div>

                        <div className="pt-1">
                          <button
                            type="submit"
                            disabled={signupLoading}
                            className="prism-auth-primary-btn w-full min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-65 disabled:cursor-not-allowed whitespace-nowrap"
                          >
                            {signupLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                            <span>{signupLoading ? 'Creating account...' : 'Create Account'}</span>
                          </button>
                        </div>
                      </form>

                      <div className="mt-5 flex flex-col items-center gap-2 text-center">
                        <button
                          type="button"
                          onClick={() => switchView('login')}
                          className={`inline-flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer py-1 ${
                            isLight
                              ? 'text-slate-600 hover:text-slate-900'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Back to Sign In</span>
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* VIEW 3: EMAIL VERIFICATION                              */}
                  {/* ======================================================= */}
                  {view === 'verify-email' && (
                    <motion.div
                      key="verify-email"
                      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, y: -8 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                      className="text-center"
                    >
                      <div
                        className={`mx-auto mb-4 w-12 h-12 rounded-2xl border flex items-center justify-center ${
                          isLight
                            ? 'bg-blue-50 border-blue-200'
                            : 'bg-cyan-500/15 border-cyan-400/30'
                        }`}
                      >
                        {verifyLoading ? (
                          <Loader2
                            className={`w-5 h-5 animate-spin ${
                              isLight ? 'text-blue-600' : 'text-cyan-300'
                            }`}
                          />
                        ) : (
                          <Mail
                            className={`w-5 h-5 ${isLight ? 'text-blue-600' : 'text-cyan-300'}`}
                          />
                        )}
                      </div>

                      <h2
                        className={`font-display text-2xl font-semibold tracking-tight ${
                          isLight ? 'text-slate-900' : 'text-white'
                        }`}
                      >
                        {verifyLoading ? 'Verifying your email' : 'Verify your email'}
                      </h2>

                      <p
                        className={`mt-2 text-sm leading-relaxed ${
                          isLight ? 'text-slate-600' : 'text-slate-300/90'
                        }`}
                      >
                        {verifyLoading
                          ? 'Confirming your PRISM AI verification token...'
                          : verifyEmailDelivered
                            ? `We sent a verification link to ${pendingVerifyEmail || 'your email address'}. Open the link to activate your account.`
                            : `Your account for ${pendingVerifyEmail || 'your email'} has been created and requires email verification before signing in.`}
                      </p>

                      <div className="mt-4 text-left">
                        {errorMessage && <ErrorBanner message={errorMessage} isLight={isLight} />}
                        {successMessage && (
                          <SuccessBanner message={successMessage} isLight={isLight} />
                        )}
                      </div>

                      {!verifyLoading && previewVerifyUrl && (
                        <div
                          className={`mt-4 p-3.5 rounded-xl border text-left ${
                            isLight
                              ? 'bg-slate-100/80 border-slate-200'
                              : 'bg-white/[0.04] border-white/[0.1]'
                          }`}
                        >
                          <p
                            className={`text-xs font-medium ${
                              isLight ? 'text-slate-900' : 'text-slate-200'
                            }`}
                          >
                            Email delivery not configured yet
                          </p>
                          <p
                            className={`mt-1 text-xs leading-relaxed ${
                              isLight ? 'text-slate-600' : 'text-slate-400'
                            }`}
                          >
                            Configure <code className="font-mono">RESEND_API_KEY</code> and{' '}
                            <code className="font-mono">EMAIL_FROM</code> for inbox delivery. You
                            can complete token verification directly below:
                          </p>
                          <button
                            type="button"
                            onClick={() => handlePreviewLinkClick(previewVerifyUrl, 'verify')}
                            className={`mt-3 w-full min-h-[42px] px-4 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                              isLight
                                ? 'bg-blue-600 hover:bg-blue-700 border-blue-600 text-white'
                                : 'bg-cyan-500/20 hover:bg-cyan-500/30 border-cyan-400/40 text-cyan-100'
                            }`}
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
                              className={`${secondaryLinkClass} py-1 disabled:opacity-50`}
                            >
                              {resendLoading ? 'Sending new link...' : 'Resend verification link'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => switchView('login')}
                            className={`inline-flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer py-1 ${
                              isLight
                                ? 'text-slate-600 hover:text-slate-900'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Return to Sign In</span>
                          </button>
                        </div>
                      )}
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* VIEW 4: FORGOT PASSWORD                                 */}
                  {/* ======================================================= */}
                  {view === 'forgot-password' && (
                    <motion.div
                      key="forgot-password"
                      initial={reduceMotion ? false : { opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, x: -10 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <div className="text-center mb-6">
                        <h2
                          className={`font-display text-2xl font-semibold tracking-tight ${
                            isLight ? 'text-slate-900' : 'text-white'
                          }`}
                        >
                          Reset your password
                        </h2>
                        <p
                          className={`mt-1.5 text-sm ${
                            isLight ? 'text-slate-600' : 'text-slate-300/85'
                          }`}
                        >
                          Enter your email address and we&apos;ll send a secure recovery link.
                        </p>
                      </div>

                      {errorMessage && <ErrorBanner message={errorMessage} isLight={isLight} />}
                      {successMessage && (
                        <SuccessBanner message={successMessage} isLight={isLight} />
                      )}

                      {!forgotSent ? (
                        <form onSubmit={handleForgotSubmit} noValidate className="space-y-4">
                          <div>
                            <label htmlFor="forgot-email" className={labelClass}>
                              Email address
                            </label>
                            <input
                              id="forgot-email"
                              type="email"
                              autoComplete="email"
                              required
                              value={forgotEmail}
                              onFocus={() => setFocusZone('email')}
                              onBlur={() => setFocusZone('idle')}
                              onChange={(e) => setForgotEmail(e.target.value)}
                              placeholder="you@example.com"
                              className={`${inputBaseClass} px-3.5`}
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={forgotLoading}
                            className="prism-auth-primary-btn w-full min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-65 whitespace-nowrap"
                          >
                            {forgotLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                            <span>
                              {forgotLoading ? 'Sending recovery link...' : 'Send Recovery Link'}
                            </span>
                          </button>
                        </form>
                      ) : (
                        <div className="space-y-4">
                          {!resetEmailDelivered && previewResetUrl && (
                            <div
                              className={`p-3.5 rounded-xl border text-left ${
                                isLight
                                  ? 'bg-slate-100/80 border-slate-200'
                                  : 'bg-white/[0.04] border-white/[0.1]'
                              }`}
                            >
                              <p
                                className={`text-xs font-medium ${
                                  isLight ? 'text-slate-900' : 'text-slate-200'
                                }`}
                              >
                                Preview password recovery link
                              </p>
                              <p
                                className={`mt-1 text-xs leading-relaxed ${
                                  isLight ? 'text-slate-600' : 'text-slate-400'
                                }`}
                              >
                                Add <code className="font-mono">RESEND_API_KEY</code> and{' '}
                                <code className="font-mono">EMAIL_FROM</code> for inbox delivery, or
                                continue the token reset flow below:
                              </p>
                              <button
                                type="button"
                                onClick={() => handlePreviewLinkClick(previewResetUrl, 'reset')}
                                className={`mt-3 w-full min-h-[42px] px-4 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                                  isLight
                                    ? 'bg-blue-600 hover:bg-blue-700 border-blue-600 text-white'
                                    : 'bg-cyan-500/20 hover:bg-cyan-500/30 border-cyan-400/40 text-cyan-100'
                                }`}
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
                            className={`w-full min-h-[44px] rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                              isLight
                                ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                                : 'bg-white/[0.05] hover:bg-white/[0.09] border-white/[0.1] text-slate-200'
                            }`}
                          >
                            Try a different email
                          </button>
                        </div>
                      )}

                      <div className="mt-6 text-center">
                        <button
                          type="button"
                          onClick={() => switchView('login')}
                          className={`inline-flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer py-1 ${
                            isLight
                              ? 'text-slate-600 hover:text-slate-900'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Return to Sign In</span>
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* VIEW 5: RESET PASSWORD (TOKEN FORM)                     */}
                  {/* ======================================================= */}
                  {view === 'reset-password' && (
                    <motion.div
                      key="reset-password"
                      initial={reduceMotion ? false : { opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, x: -10 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <div className="text-center mb-6">
                        <h2
                          className={`font-display text-2xl font-semibold tracking-tight ${
                            isLight ? 'text-slate-900' : 'text-white'
                          }`}
                        >
                          Choose a new password
                        </h2>
                        <p
                          className={`mt-1.5 text-sm ${
                            isLight ? 'text-slate-600' : 'text-slate-300/85'
                          }`}
                        >
                          Set a strong new password for your PRISM AI account.
                        </p>
                      </div>

                      {errorMessage && <ErrorBanner message={errorMessage} isLight={isLight} />}
                      {successMessage && (
                        <SuccessBanner message={successMessage} isLight={isLight} />
                      )}

                      <form onSubmit={handleResetSubmit} noValidate className="space-y-4">
                        <div>
                          <label htmlFor="reset-password" className={labelClass}>
                            New password
                          </label>
                          <div className="relative">
                            <input
                              id="reset-password"
                              type={showResetPassword ? 'text' : 'password'}
                              autoComplete="new-password"
                              required
                              value={resetPasswordVal}
                              onFocus={() => setFocusZone('password')}
                              onBlur={() => setFocusZone('idle')}
                              onChange={(e) => setResetPasswordVal(e.target.value)}
                              placeholder="Create a strong password"
                              className={`${inputBaseClass} pl-3.5 pr-11`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowResetPassword((s) => !s)}
                              aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                              className={`absolute right-1.5 top-1/2 -translate-y-1/2 p-2 rounded-lg cursor-pointer ${
                                isLight
                                  ? 'text-slate-500 hover:text-slate-800'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {showResetPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                          {resetPasswordVal.length > 0 && (
                            <PasswordStrengthMeter strength={resetStrength} isLight={isLight} />
                          )}
                        </div>

                        <div>
                          <label htmlFor="reset-confirm" className={labelClass}>
                            Confirm new password
                          </label>
                          <input
                            id="reset-confirm"
                            type={showResetPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            required
                            value={resetConfirmVal}
                            onFocus={() => setFocusZone('password')}
                            onBlur={() => setFocusZone('idle')}
                            onChange={(e) => setResetConfirmVal(e.target.value)}
                            placeholder="Re-enter your new password"
                            className={`${inputBaseClass} px-3.5`}
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={resetLoading}
                          className="prism-auth-primary-btn w-full min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-65 whitespace-nowrap"
                        >
                          {resetLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                          <span>{resetLoading ? 'Updating password...' : 'Update Password'}</span>
                        </button>
                      </form>

                      <div className="mt-6 text-center">
                        <button
                          type="button"
                          onClick={() => switchView('login')}
                          className={`inline-flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer py-1 ${
                            isLight
                              ? 'text-slate-600 hover:text-slate-900'
                              : 'text-slate-300 hover:text-white'
                          }`}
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
          </motion.section>
        </div>
      </div>

      {/* Minimal Bottom Status Footer */}
      <footer className="relative z-10 w-full max-w-[1380px] mx-auto px-4 sm:px-8 pb-4 pt-2 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11.5px]">
        <div
          className={`flex items-center gap-2 ${
            isLight ? 'text-slate-600' : 'text-slate-400'
          }`}
        >
          <ShieldCheck
            className={`w-3.5 h-3.5 shrink-0 ${isLight ? 'text-blue-600' : 'text-cyan-400'}`}
            aria-hidden="true"
          />
          <span>Secure &amp; Encrypted</span>
          <span aria-hidden="true">&bull;</span>
          <span>Powered by Advanced AI</span>
        </div>

        <div
          className={`flex items-center gap-2 ${
            isLight ? 'text-slate-600' : 'text-slate-400'
          }`}
        >
          {apiHealthy === true && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
              aria-hidden="true"
            />
          )}
          <span>PRISM AI Studio</span>
          {onReplayIntro && (
            <button
              type="button"
              onClick={onReplayIntro}
              className={`sm:hidden underline underline-offset-4 ml-2 cursor-pointer ${
                isLight ? 'text-blue-600' : 'text-cyan-300'
              }`}
            >
              Replay Intro
            </button>
          )}
        </div>
      </footer>
    </main>
  );
};

/* ------------------------------------------------------------------------- */
/* Subcomponents                                                             */
/* ------------------------------------------------------------------------- */

const ErrorBanner: React.FC<{
  message: string;
  isLight?: boolean;
  children?: React.ReactNode;
}> = ({ message, isLight = false, children }) => (
  <div
    role="alert"
    className={`mb-4 p-3.5 rounded-xl border text-left ${
      isLight
        ? 'bg-rose-50 border-rose-200 text-rose-900'
        : 'bg-rose-500/12 border-rose-400/30 text-rose-100'
    }`}
  >
    <div className="flex items-start gap-2.5">
      <AlertCircle
        className={`w-4 h-4 shrink-0 mt-0.5 ${isLight ? 'text-rose-600' : 'text-rose-300'}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="text-xs leading-relaxed">{message}</p>
        {children}
      </div>
    </div>
  </div>
);

const SuccessBanner: React.FC<{ message: string; isLight?: boolean }> = ({
  message,
  isLight = false,
}) => (
  <div
    role="status"
    className={`mb-4 p-3.5 rounded-xl border text-left ${
      isLight
        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
        : 'bg-emerald-500/12 border-emerald-400/30 text-emerald-100'
    }`}
  >
    <div className="flex items-start gap-2.5">
      <CheckCircle2
        className={`w-4 h-4 shrink-0 mt-0.5 ${
          isLight ? 'text-emerald-600' : 'text-emerald-300'
        }`}
        aria-hidden="true"
      />
      <p className="text-xs leading-relaxed">{message}</p>
    </div>
  </div>
);

const ProviderSetupBanner: React.FC<{
  notice: ProviderConfigNotice;
  copied: boolean;
  isLight?: boolean;
  onCopy: (url: string) => void;
  onDismiss: () => void;
}> = ({ notice, copied, isLight = false, onCopy, onDismiss }) => (
  <div
    role="alert"
    className={`mb-4 p-4 rounded-xl border text-left space-y-2.5 ${
      isLight
        ? 'bg-blue-50/90 border-blue-200 text-slate-800'
        : 'bg-indigo-950/60 border-indigo-400/30 text-slate-200'
    }`}
  >
    <div className="flex items-start justify-between gap-2">
      <p className={`text-xs font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>
        {notice.label} OAuth Setup Required
      </p>
      <button
        type="button"
        onClick={onDismiss}
        className={`text-xs cursor-pointer ${
          isLight ? 'text-slate-500 hover:text-slate-900' : 'text-slate-400 hover:text-white'
        }`}
        aria-label="Dismiss setup instructions"
      >
        Dismiss
      </button>
    </div>

    <p className={`text-xs leading-relaxed ${isLight ? 'text-slate-600' : 'text-slate-300'}`}>
      Add these environment variables in{' '}
      <span className={`font-medium ${isLight ? 'text-slate-900' : 'text-white'}`}>
        Settings &gt; Secrets
      </span>
      :
    </p>
    <div className="flex flex-wrap gap-x-2 gap-y-1 font-mono text-[11px]">
      {notice.requiredEnvVars.map((envVar) => (
        <code
          key={envVar}
          className={`px-1.5 py-0.5 rounded border ${
            isLight
              ? 'bg-white border-blue-200 text-blue-800'
              : 'bg-white/[0.06] border-white/[0.1] text-cyan-200'
          }`}
        >
          {envVar}
        </code>
      ))}
    </div>

    <div className="pt-1">
      <p className={`text-[11px] mb-1 ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
        Authorized Redirect / Callback URL:
      </p>
      <div className="flex items-center gap-1.5">
        <code
          className={`flex-1 truncate px-2 py-1.5 rounded-lg border font-mono text-[11px] ${
            isLight
              ? 'bg-white border-slate-300 text-slate-800'
              : 'bg-[#040816] border-white/[0.1] text-slate-200'
          }`}
        >
          {notice.callbackUrl}
        </code>
        <button
          type="button"
          onClick={() => onCopy(notice.callbackUrl)}
          className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 ${
            isLight
              ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
              : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.1] text-slate-200'
          }`}
          aria-label="Copy callback URL"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    </div>

    {notice.docsUrl && (
      <a
        href={notice.docsUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-1 text-xs font-medium transition-colors ${
          isLight ? 'text-blue-600 hover:text-blue-700' : 'text-cyan-300 hover:text-cyan-200'
        }`}
      >
        <span>Open {notice.label} Developer Console</span>
        <ExternalLink className="w-3 h-3" aria-hidden="true" />
      </a>
    )}
  </div>
);

const PasswordStrengthMeter: React.FC<{
  strength: ReturnType<typeof evaluatePasswordStrength>;
  isLight?: boolean;
}> = ({ strength, isLight = false }) => {
  const barColors = ['bg-rose-400', 'bg-amber-400', 'bg-sky-400', 'bg-emerald-400'];
  const labelColor =
    strength.score <= 1
      ? isLight
        ? 'text-rose-600'
        : 'text-rose-300'
      : strength.score === 2
        ? isLight
          ? 'text-amber-600'
          : 'text-amber-300'
        : strength.score === 3
          ? isLight
            ? 'text-sky-600'
            : 'text-sky-300'
          : isLight
            ? 'text-emerald-600'
            : 'text-emerald-300';

  return (
    <div className="mt-2 space-y-1.5" aria-live="polite">
      <div className="flex items-center gap-1.5">
        {[1, 2, 3, 4].map((level) => (
          <div
            key={level}
            className={`h-1 flex-1 rounded-full transition-colors ${
              strength.score >= level
                ? barColors[strength.score - 1]
                : isLight
                  ? 'bg-slate-200'
                  : 'bg-white/[0.1]'
            }`}
          />
        ))}
        <span className={`ml-1.5 text-[11px] font-medium ${labelColor}`}>{strength.label}</span>
      </div>
      <div
        className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] ${
          isLight ? 'text-slate-500' : 'text-slate-400'
        }`}
      >
        <span
          className={
            strength.checks.length ? (isLight ? 'text-emerald-600' : 'text-emerald-300') : ''
          }
        >
          8+ characters
        </span>
        <span aria-hidden="true">&middot;</span>
        <span
          className={
            strength.checks.hasLetter ? (isLight ? 'text-emerald-600' : 'text-emerald-300') : ''
          }
        >
          Letter
        </span>
        <span aria-hidden="true">&middot;</span>
        <span
          className={
            strength.checks.hasNumberOrSymbol
              ? isLight
                ? 'text-emerald-600'
                : 'text-emerald-300'
              : ''
          }
        >
          Number or symbol
        </span>
      </div>
    </div>
  );
};
