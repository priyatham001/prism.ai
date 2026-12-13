/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { PrismIntroPage } from './components/PrismIntroPage';

/**
 * Preserve original application starting route hook.
 * When integrated into an existing PRISM AI application, replace or connect
 * the route target below to the app's existing entry route without modifying
 * dashboard, auth, API, or backend modules.
 */
function readInitialRouteEntered(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hash === '#/app';
}

export default function App() {
  const [enteredAppRoute, setEnteredAppRoute] = useState<boolean>(readInitialRouteEntered);

  useEffect(() => {
    const onHashChange = () => {
      setEnteredAppRoute(window.location.hash === '#/app');
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleGetStarted = useCallback(() => {
    // Preserve existing browser history & route cleanly to the original app entry route
    if (window.location.hash !== '#/app') {
      window.location.hash = '#/app';
    }
    setEnteredAppRoute(true);
  }, []);

  const handleReturnToIntro = useCallback(() => {
    if (window.location.hash !== '') {
      window.history.pushState(null, '', window.location.pathname + window.location.search);
    }
    setEnteredAppRoute(false);
  }, []);

  if (enteredAppRoute) {
    // Original application starting route slot (no fake destination dashboard created)
    return (
      <div className="min-h-[100dvh] w-full bg-[#040712] text-slate-100 flex flex-col items-center justify-center px-6 text-center">
        <p className="font-display text-2xl sm:text-3xl font-semibold tracking-[0.14em] text-white">
          PRISM AI
        </p>
        <p className="mt-3 text-sm sm:text-base text-slate-400 max-w-md leading-relaxed">
          Connected to your application&apos;s starting route.
        </p>
        <button
          type="button"
          onClick={handleReturnToIntro}
          className="mt-6 px-5 py-2.5 min-h-[44px] rounded-full border border-white/15 bg-white/5 hover:bg-white/10 text-sm font-medium text-slate-200 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
        >
          Back to Introduction
        </button>
      </div>
    );
  }

  return <PrismIntroPage onGetStarted={handleGetStarted} />;
}
