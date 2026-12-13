/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { LogOut, Loader2 } from 'lucide-react';
import {
  AuthUser,
  fetchCurrentUser,
  fetchProtectedSession,
  logoutSession,
} from './auth/authClient';
import { PrismIntroPage } from './components/PrismIntroPage';
import { AuthPage } from './components/auth/AuthPage';
import { PrismLogoMark } from './components/auth/ProviderIcons';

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

export default function App() {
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
      window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`);
    }
    setRoute(next);
  }, []);

  const consumeUrlTokens = useCallback(() => {
    if (window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
    }
    setUrlTokens({ verifyToken: null, resetToken: null });
  }, []);

  // Verify existing server-side session on initial load
  useEffect(() => {
    let mounted = true;
    fetchCurrentUser()
      .then((res) => {
        if (!mounted) return;
        if (res.authenticated && res.user) {
          setUser(res.user);
          // Do not repeat intro if the user already has a valid session and opened /#/auth or /#/app
          if (route === 'app' || (route === 'auth' && !urlTokens.verifyToken && !urlTokens.resetToken)) {
            navigate('app');
          }
        } else if (route === 'app') {
          // Protect authenticated application route: redirect unauthenticated visitors to login
          navigate('auth');
        }
      })
      .finally(() => {
        if (mounted) setCheckingSession(false);
      });

    return () => {
      mounted = false;
    };
    // Run once on startup to hydrate auth state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync with browser back/forward navigation while protecting #/app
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

  // PRISM AI INTRO -> GET STARTED -> LOGIN / SIGNUP PAGE (or straight to app if already signed in)
  const handleGetStarted = useCallback(() => {
    if (user) {
      navigate('app');
    } else {
      navigate('auth');
    }
  }, [navigate, user]);

  // SUCCESSFUL AUTHENTICATION -> PRISM AI MAIN APPLICATION (never repeats intro)
  const handleAuthenticated = useCallback(
    (authenticatedUser: AuthUser) => {
      setUser(authenticatedUser);
      consumeUrlTokens();
      navigate('app');
    },
    [consumeUrlTokens, navigate],
  );

  // Secure server-side logout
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

  if (checkingSession && route === 'app') {
    return (
      <div className="min-h-[100dvh] w-full bg-[#040712] text-slate-200 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-indigo-300" aria-label="Verifying session" />
      </div>
    );
  }

  if (route === 'intro') {
    return <PrismIntroPage onGetStarted={handleGetStarted} />;
  }

  if (route === 'auth') {
    return (
      <AuthPage
        onAuthenticated={handleAuthenticated}
        onReplayIntro={() => navigate('intro')}
        initialVerifyToken={urlTokens.verifyToken}
        initialResetToken={urlTokens.resetToken}
        onConsumeUrlTokens={consumeUrlTokens}
      />
    );
  }

  // Protected PRISM AI Application Entry Route (preserves clean entry slot — no fake dashboard)
  if (!user) {
    return (
      <AuthPage
        onAuthenticated={handleAuthenticated}
        onReplayIntro={() => navigate('intro')}
      />
    );
  }

  return (
    <div className="min-h-[100dvh] w-full bg-[#040712] text-slate-100 flex flex-col items-center justify-center px-6 text-center">
      <div className="w-full max-w-md rounded-2xl bg-[#0b1024]/80 border border-white/[0.1] p-8 shadow-2xl">
        <div className="flex items-center justify-center gap-2.5 mb-5">
          <PrismLogoMark className="w-7 h-7" />
          <span className="font-display text-lg font-semibold tracking-[0.16em] prism-brand-wordmark">
            PRISM AI
          </span>
        </div>

        <h1 className="font-display text-2xl font-semibold text-white">
          Welcome, {user.name}
        </h1>
        <p className="mt-2 text-sm text-slate-400 break-all">{user.email}</p>

        <div className="mt-4 text-xs text-slate-400 flex items-center justify-center gap-2">
          <span>Signed in via {user.providers.join(' / ')}</span>
          <span aria-hidden="true">·</span>
          <span>{user.emailVerified ? 'Verified account' : 'Pending verification'}</span>
        </div>

        <div className="mt-7 pt-6 border-t border-white/[0.08] flex flex-col sm:flex-row items-center justify-center gap-3">
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] rounded-full border border-white/15 bg-white/[0.05] hover:bg-white/[0.1] text-sm font-medium text-slate-100 transition-colors cursor-pointer disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            {signingOut ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LogOut className="w-4 h-4" aria-hidden="true" />
            )}
            <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
