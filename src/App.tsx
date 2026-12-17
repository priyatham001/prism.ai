/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import {
  AuthUser,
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
  const [checkingSession, setCheckingSession] = useState<boolean>(true);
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

  const establishGuestForApp = useCallback(async (): Promise<boolean> => {
    setRetryingGuest(true);
    setGuestError(null);
    try {
      const res = await continueAsGuest();
      if (res.ok && res.user) {
        setUser(res.user);
        setGuestError(null);
        return true;
      }
      setGuestError(res.error || 'Unable to start a guest session right now.');
      return false;
    } catch (err) {
      setGuestError(
        err instanceof Error ? err.message : 'Unable to reach the authentication server.',
      );
      return false;
    } finally {
      setRetryingGuest(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [firebaseUser, serverSession] = await Promise.all([
        waitForFirebaseAuthReady(),
        fetchCurrentUser(),
      ]);
      if (!mounted) return;

      if (serverSession.authenticated && serverSession.user) {
        if (firebaseUser && firebaseUser.emailVerified) {
          void ensureFirestoreUserProfile(firebaseUser).catch(() => {});
        }
        setUser(serverSession.user);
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
            setUser(exchanged.user);
            if (
              route === 'app' ||
              (route === 'auth' && !urlTokens.verifyToken && !urlTokens.resetToken)
            ) {
              navigate('app');
            }
            return;
          }
        } catch {
          // Fall through to guest handling if on app route
        }
      }

      // Never force unauthenticated users on #/app back to the login page:
      // establish a real guest session via POST /api/auth/guest instead.
      if (route === 'app') {
        await establishGuestForApp();
      }
    })().finally(() => {
      if (mounted) setCheckingSession(false);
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
          setUser(verified.user);
          setGuestError(null);
          setRoute('app');
        } else {
          setRoute('app');
          await establishGuestForApp();
        }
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
  }, [establishGuestForApp]);

  const handleGetStarted = useCallback(() => {
    if (user) {
      navigate('app');
    } else {
      navigate('auth');
    }
  }, [navigate, user]);

  const handleAuthenticated = useCallback(
    (authenticatedUser: AuthUser) => {
      setUser(authenticatedUser);
      setGuestError(null);
      consumeUrlTokens();
      navigate('app');
    },
    [consumeUrlTokens, navigate],
  );

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logoutSession();
    } finally {
      setUser(null);
      setGuestError(null);
      setSigningOut(false);
      navigate('auth');
    }
  }, [navigate, signingOut]);

  const handleSwitchToAccountAuth = useCallback(async () => {
    try {
      await logoutSession();
    } finally {
      setUser(null);
      setGuestError(null);
      navigate('auth');
    }
  }, [navigate]);

  if ((checkingSession || retryingGuest) && route === 'app' && !user) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-200 flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-300" aria-label="Preparing workspace" />
        <p className="text-xs text-zinc-400">Starting PRISM AI workspace...</p>
      </div>
    );
  }

  const effectiveKey = route === 'intro' ? 'intro' : route === 'auth' ? 'auth' : 'app';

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
              onUserUpdated={setUser}
              onSignOut={handleSignOut}
              onSwitchToAccountAuth={handleSwitchToAccountAuth}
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
                {guestError || 'Could not establish a guest session with the backend.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void establishGuestForApp()}
                disabled={retryingGuest}
                className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-xl bg-white text-zinc-950 text-xs font-medium hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${retryingGuest ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{retryingGuest ? 'Retrying...' : 'Retry Guest Mode'}</span>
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
