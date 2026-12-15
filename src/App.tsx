/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Loader2 } from 'lucide-react';
import {
  AuthUser,
  exchangeFirebaseIdToken,
  fetchCurrentUser,
  fetchProtectedSession,
  logoutSession,
} from './auth/authClient';
import { waitForFirebaseAuthReady } from './firebase/firebase';
import { ensureFirestoreUserProfile } from './firebase/firestoreWorkspace';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ThemeProvider } from './contexts/ThemeContext';
import { PrismIntroPage } from './components/PrismIntroPage';
import { AuthPage } from './components/auth/AuthPage';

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
          // Fall through to unauthenticated handling
        }
      }

      if (route === 'app') {
        navigate('auth');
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
          setRoute('app');
        } else {
          setUser(null);
          navigate('auth');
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
  }, [navigate]);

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
      setSigningOut(false);
      navigate('auth');
    }
  }, [navigate, signingOut]);

  const handleSwitchToAccountAuth = useCallback(async () => {
    try {
      await logoutSession();
    } finally {
      setUser(null);
      navigate('auth');
    }
  }, [navigate]);

  if (checkingSession && route === 'app') {
    return (
      <div className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-200 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-300" aria-label="Verifying session" />
      </div>
    );
  }

  const effectiveKey = route === 'intro' ? 'intro' : route === 'auth' || !user ? 'auth' : 'app';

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
          <PrismIntroPage onGetStarted={handleGetStarted} />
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
