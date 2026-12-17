/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import {
  AuthUser,
  consumeFirebaseRedirectResult,
  continueAsGuest,
  exchangeFirebaseIdToken,
  fetchCurrentUser,
  fetchProtectedSession,
  logoutSession,
} from './auth/authClient';
import { waitForFirebaseAuthReady } from './firebase/firebase';
import { ensureFirestoreUserProfile } from './firebase/firestoreWorkspace';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ThemeProvider } from './contexts/ThemeContext';
import { AuthPage } from './components/auth/AuthPage';

const PrismIntroPage = lazy(() =>
  import('./components/PrismIntroPage').then((m) => ({ default: m.PrismIntroPage })),
);

const PrismAppShell = lazy(() =>
  import('./modules/app/PrismAppShell').then((m) => ({ default: m.PrismAppShell })),
);

type AppRoute = 'intro' | 'auth' | 'app';
type AuthStatus = 'checking' | 'authenticated' | 'guest' | 'signed_out';

function deriveAuthStatus(user: AuthUser | null): Exclude<AuthStatus, 'checking'> {
  if (!user) return 'signed_out';
  if (user.isGuest === true || (Array.isArray(user.providers) && user.providers.includes('guest'))) {
    return 'guest';
  }
  return 'authenticated';
}

function readUrlTokens(): { verifyToken: string | null; resetToken: string | null } {
  if (typeof window === 'undefined') return { verifyToken: null, resetToken: null };
  const params = new URLSearchParams(window.location.search);
  return {
    verifyToken: params.get('verify'),
    resetToken: params.get('reset'),
  };
}

function readInitialRoute(): AppRoute {
  if (typeof window === 'undefined') return 'intro';
  const { verifyToken, resetToken } = readUrlTokens();
  if (verifyToken || resetToken) return 'auth';
  if (window.location.hash === '#/auth') return 'auth';
  if (window.location.hash === '#/app') return 'app';
  return 'intro';
}

function AppContent() {
  const [route, setRoute] = useState<AppRoute>(readInitialRoute);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [guestRecoveryError, setGuestRecoveryError] = useState<string | null>(null);
  const [recoveringGuest, setRecoveringGuest] = useState<boolean>(false);
  const [signingOut, setSigningOut] = useState<boolean>(false);
  const [guestError, setGuestError] = useState<string | null>(null);
  const [retryingGuest, setRetryingGuest] = useState<boolean>(false);
  const [urlTokens, setUrlTokens] = useState(readUrlTokens);

  const navigate = useCallback((next: AppRoute) => {
    const hashMap: Record<AppRoute, string> = {
      intro: '',
      auth: '#/auth',
      app: '#/app',
    };
    const nextHash = hashMap[next];
    if (window.location.hash !== nextHash) {
      window.history.pushState(
        null,
        '',
        `${window.location.pathname}${window.location.search}${nextHash}`,
      );
    }
    setRoute(next);
  }, []);

  const consumeUrlTokens = useCallback(() => {
    if (window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
    }
    setUrlTokens({ verifyToken: null, resetToken: null });
  }, []);

  const applyResolvedUser = useCallback((nextUser: AuthUser | null) => {
    setUser(nextUser);
    setAuthStatus(deriveAuthStatus(nextUser));
    if (nextUser) {
      setGuestRecoveryError(null);
    }
  }, []);

  const establishGuestSession = useCallback(async (): Promise<{
    ok: boolean;
    user?: AuthUser;
    error?: string;
  }> => {
    setRecoveringGuest(true);
    setGuestRecoveryError(null);
    try {
      const res = await continueAsGuest();
      if (res.ok && res.user) {
        applyResolvedUser(res.user);
        return { ok: true, user: res.user };
      }
      const errMsg = res.error || 'Unable to start a guest session right now.';
      setGuestRecoveryError(errMsg);
      return { ok: false, error: errMsg };
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : 'Unable to reach authentication server.';
      setGuestRecoveryError(errMsg);
      return { ok: false, error: errMsg };
    } finally {
      setRecoveringGuest(false);
    }
  }, [applyResolvedUser]);
  useEffect(() => {
    let mounted = true;
    (async () => {
      const redirectRes = await consumeFirebaseRedirectResult().catch(() => ({
        ok: false as const,
        user: undefined,
      }));
      if (!mounted) return;
      if (redirectRes.ok && redirectRes.user) {
        applyResolvedUser(redirectRes.user);
        navigate('app');
        return;
      }

      const [firebaseUser, serverSession] = await Promise.all([
        waitForFirebaseAuthReady().catch(() => null),
        fetchCurrentUser(),
      ]);
      if (!mounted) return;

      if (serverSession.authenticated && serverSession.user) {
        if (firebaseUser && firebaseUser.emailVerified && !serverSession.user.isGuest) {
          void ensureFirestoreUserProfile(firebaseUser).catch(() => {});
        }
        applyResolvedUser(serverSession.user);
        if (
          route === 'app' ||
          (route === 'auth' && !urlTokens.verifyToken && !urlTokens.resetToken)
        ) {
          navigate('app');
        }
        return;
      }

      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          const idToken = await firebaseUser.getIdToken();
          const exchanged = await exchangeFirebaseIdToken(idToken);
          if (!mounted) return;
          if (exchanged.ok && exchanged.user) {
            void ensureFirestoreUserProfile(firebaseUser).catch(() => {});
            applyResolvedUser(exchanged.user);
            if (
              route === 'app' ||
              (route === 'auth' && !urlTokens.verifyToken && !urlTokens.resetToken)
            ) {
              navigate('app');
            }
            return;
          }
        } catch {
          // Firebase exchange failed; do not block guest mode below
        }
      }

      // Never bounce an #/app visitor or refreshed guest tab straight to #/auth:
      // automatically establish a backend guest session when entering #/app.
      if (route === 'app') {
        const guestResult = await establishGuestSession();
        if (!mounted) return;
        if (!guestResult.ok) {
          setAuthStatus('signed_out');
        }
        return;
      }

      setAuthStatus('signed_out');
    })().catch(() => {
      if (mounted) setAuthStatus('signed_out');
    });

    return () => {
      mounted = false;
    };
    // Run once on startup to hydrate auth state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPopOrHash = async () => {
      const next = readInitialRoute();
      if (next === 'app') {
        const verified = await fetchProtectedSession();
        if (verified.authenticated && verified.user) {
          applyResolvedUser(verified.user);
          setRoute('app');
          return;
        }
        const guestResult = await establishGuestSession();
        if (guestResult.ok) {
          setRoute('app');
          return;
        }
        applyResolvedUser(null);
        setRoute('app');
        return;
      }
      setRoute(next);
    };

    window.addEventListener('hashchange', onPopOrHash);
    window.addEventListener('popstate', onPopOrHash);
    return () => {
      window.removeEventListener('hashchange', onPopOrHash);
      window.removeEventListener('popstate', onPopOrHash);
    };
  }, [applyResolvedUser, establishGuestSession]);

  const handleGetStarted = useCallback(() => {
    if (user && (authStatus === 'authenticated' || authStatus === 'guest')) {
      navigate('app');
    } else {
      navigate('auth');
    }
  }, [authStatus, navigate, user]);

  const handleAuthenticated = useCallback(
    (authenticatedUser: AuthUser) => {
      applyResolvedUser(authenticatedUser);
      consumeUrlTokens();
      navigate('app');
    },
    [applyResolvedUser, consumeUrlTokens, navigate],
  );

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logoutSession();
    } finally {
      applyResolvedUser(null);
      setSigningOut(false);
      navigate('auth');
    }
  }, [applyResolvedUser, navigate, signingOut]);

  const handleSwitchToAccountAuth = useCallback(async () => {
    try {
      await logoutSession();
    } finally {
      applyResolvedUser(null);
      navigate('auth');
    }
  }, [applyResolvedUser, navigate]);

  const handleReplayIntro = useCallback(() => {
    navigate('intro');
  }, [navigate]);

  if (authStatus === 'checking' && route === 'app') {
    return (
      <div className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-200 flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-300" aria-label="Verifying session" />
        <p className="text-xs text-zinc-400">Preparing your Prism AI workspace...</p>
      </div>
    );
  }

  const effectiveKey =
    route === 'intro'
      ? 'intro'
      : route === 'auth'
        ? 'auth'
        : user && (authStatus === 'authenticated' || authStatus === 'guest')
          ? 'app'
          : 'guest-recovery';

  return (
    <AnimatePresence mode="wait">
      {effectiveKey === 'intro' && (
        <motion.div
          key="intro"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.015 }}
          transition={{ duration: 0.34, ease: [0.16, 1, 0.3, 1] }}
        >
          <Suspense
            fallback={
              <div className="min-h-[100dvh] w-full bg-[#060708] text-zinc-300 flex items-center justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-zinc-400" aria-label="Loading PRISM AI intro" />
              </div>
            }
          >
            <PrismIntroPage onGetStarted={handleGetStarted} />
          </Suspense>
        </motion.div>
      )}

      {effectiveKey === 'auth' && (
        <motion.div
          key="auth"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        >
          <AuthPage
            onAuthenticated={handleAuthenticated}
            onReplayIntro={() => navigate('intro')}
            initialVerifyToken={urlTokens.verifyToken}
            initialResetToken={urlTokens.resetToken}
            onConsumeUrlTokens={consumeUrlTokens}
          />
        </motion.div>
      )}

      {effectiveKey === 'guest-recovery' && (
        <motion.div
          key="guest-recovery"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
          className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-100 flex items-center justify-center px-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-[#111318] border border-white/10 p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h1 className="text-base font-semibold text-white">
                  Unable to start guest workspace
                </h1>
                <p className="mt-1 text-sm text-zinc-300 leading-relaxed">
                  {guestRecoveryError ||
                    'Your session could not be verified automatically. Retry opening guest mode or sign in with an account.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void establishGuestSession()}
                disabled={recoveringGuest}
                className="flex-1 min-h-[42px] px-4 py-2 rounded-xl bg-white text-zinc-950 text-sm font-medium hover:bg-zinc-200 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {recoveringGuest ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
                <span>{recoveringGuest ? 'Connecting...' : 'Retry Guest Mode'}</span>
              </button>

              <button
                type="button"
                onClick={() => navigate('auth')}
                disabled={recoveringGuest}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-white/15 text-sm font-medium text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-60"
              >
                Sign in
              </button>
            </div>
          </div>
        </motion.div>
      )}

      {effectiveKey === 'app' && user && (
        <motion.div
          key="app"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        >
          <Suspense
            fallback={
              <div className="min-h-[100dvh] w-full bg-zinc-50 dark:bg-[#09090b] flex items-center justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-zinc-400" aria-label="Loading PRISM AI" />
              </div>
            }
          >
            <PrismAppShell
              user={user}
              signingOut={signingOut}
              onUserUpdated={applyResolvedUser}
              onSignOut={handleSignOut}
              onSwitchToAccountAuth={handleSwitchToAccountAuth}
              onRecoverGuestSession={establishGuestSession}
              onReplayIntro={handleReplayIntro}
            />
          </Suspense>
        </motion.div>
      )}

      {effectiveKey === 'app' && !user && (
        <motion.div
          key="app-guest-recovery"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-100 flex items-center justify-center px-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/[0.1] bg-[#111216] p-6 space-y-4 text-center">
            <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" aria-hidden="true" />
            <div className="space-y-1.5">
              <h1 className="font-display text-lg font-semibold text-white">
                Unable to start guest session
              </h1>
              <p className="text-xs leading-relaxed text-zinc-400">
                {guestRecoveryError || 'Could not establish a guest session with the backend.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void establishGuestSession()}
                disabled={recoveringGuest}
                className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-xl bg-white text-zinc-950 text-xs font-medium hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${recoveringGuest ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{recoveringGuest ? 'Retrying...' : 'Retry Guest Mode'}</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('auth')}
                className="px-4 py-2 min-h-[40px] rounded-xl border border-white/[0.14] text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
              >
                Sign In Instead
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </ErrorBoundary>
  );
}
