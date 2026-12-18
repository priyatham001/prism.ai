import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  STORAGE_INTRO_COMPLETED,
  clearIntroCompleted,
  hasCompletedIntro,
  markIntroCompleted,
  resolveHashNavigationRoute,
  resolveInitialRoute,
} from '../src/auth/introGate';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('Mandatory First-Time Intro Gate', () => {
  it('forces brand-new users to the intro animation regardless of initial hash', () => {
    const storage = createMemoryStorage();
    assert.equal(hasCompletedIntro(storage), false);

    assert.equal(resolveInitialRoute({ hash: '', introCompleted: false }), 'intro');
    assert.equal(resolveInitialRoute({ hash: '#/auth', introCompleted: false }), 'intro');
    assert.equal(resolveInitialRoute({ hash: '#/app', introCompleted: false }), 'intro');
    assert.equal(resolveHashNavigationRoute({ hash: '#/auth', introCompleted: false }), 'intro');
    assert.equal(resolveHashNavigationRoute({ hash: '#/app', introCompleted: false }), 'intro');
  });

  it('replays intro on refresh if user has not completed it yet', () => {
    const storage = createMemoryStorage();
    // Simulate viewing intro without calling markIntroCompleted (e.g., refresh mid-intro)
    assert.equal(hasCompletedIntro(storage), false);
    assert.equal(
      resolveInitialRoute({ hash: '', introCompleted: hasCompletedIntro(storage) }),
      'intro',
    );
  });

  it('routes directly to auth when email verification or password reset tokens exist', () => {
    assert.equal(
      resolveInitialRoute({ hash: '', verifyToken: 'tok123', introCompleted: false }),
      'auth',
    );
    assert.equal(
      resolveInitialRoute({ hash: '', resetToken: 'rst456', introCompleted: false }),
      'auth',
    );
  });

  it('persists completion cleanly and lets returning visitors skip intro directly to login or app', () => {
    const storage = createMemoryStorage();
    markIntroCompleted(storage);

    assert.equal(storage.getItem(STORAGE_INTRO_COMPLETED), 'true');
    assert.equal(hasCompletedIntro(storage), true);
    assert.equal(resolveInitialRoute({ hash: '', introCompleted: true }), 'auth');
    assert.equal(resolveInitialRoute({ hash: '#/auth', introCompleted: true }), 'auth');
    assert.equal(resolveInitialRoute({ hash: '#/app', introCompleted: true }), 'app');

    // Clearing browser storage re-triggers the mandatory first-time intro
    clearIntroCompleted(storage);
    assert.equal(hasCompletedIntro(storage), false);
    assert.equal(
      resolveInitialRoute({ hash: '', introCompleted: hasCompletedIntro(storage) }),
      'intro',
    );
  });
});

describe('AuthPage Robot Showcase & Provider Order', () => {
  it('displays Google OAuth and Email/Password without Continue with GitHub while keeping HeroRobot3D', () => {
    const authPagePath = path.resolve(process.cwd(), 'src/components/auth/AuthPage.tsx');
    const source = fs.readFileSync(authPagePath, 'utf8');

    assert.match(source, /import\s+\{[^}]*HeroRobot3D[^}]*\}\s+from\s+'\.\/HeroRobot3D'/);
    assert.equal(source.includes('HeroPrism3D'), false);

    const googleIdx = source.indexOf("id: 'google', label: 'Continue with Google'");
    assert.ok(googleIdx > -1, 'Google provider entry must exist');
    assert.equal(source.includes('Continue with GitHub'), false, 'Continue with GitHub button must be removed');
    assert.equal(source.includes("id: 'github'"), false, 'GitHub OAuth login provider must be removed');

    const dividerIdx = source.indexOf('OR CONTINUE WITH EMAIL');
    const emailInputIdx = source.indexOf('id="login-email"');
    const logInButtonIdx = source.indexOf("loginLoading ? 'Logging in...' : 'Log In'");
    const skipSignInIdx = source.indexOf('Skip sign in (Guest)');
    assert.ok(
      dividerIdx > -1 &&
        emailInputIdx > dividerIdx &&
        logInButtonIdx > emailInputIdx &&
        skipSignInIdx > logInButtonIdx,
    );
  });

  it('keeps HeroRobot3D free of AISTA placeholder copy and old prism visuals', () => {
    const robotPath = path.resolve(process.cwd(), 'src/components/auth/HeroRobot3D.tsx');
    const source = fs.readFileSync(robotPath, 'utf8');
    assert.equal(source.includes('AISTA'), false);
    assert.match(source, /drawRobotFaceCanvas/);
    assert.match(source, /createPowerSymbolTexture/);
  });
});
