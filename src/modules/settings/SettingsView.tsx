import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  LogOut,
  Moon,
  Play,
  Sun,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { AuthUser, ThemeMode } from '../../types/contracts';
import { useTheme } from '../../contexts/ThemeContext';
import { clearAllHistory, updateSettings } from '../../services/workspaceService';
import { VoiceSettingsSection } from './VoiceSettingsSection';

interface SettingsViewProps {
  user: AuthUser;
  signingOut: boolean;
  onUserUpdated: (user: AuthUser) => void;
  onHistoryCleared: () => void;
  onSignOut: () => void;
  onSwitchToAccountAuth: () => void;
  onReplayIntro?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  signingOut,
  onUserUpdated,
  onHistoryCleared,
  onSignOut,
  onSwitchToAccountAuth,
  onReplayIntro,
}) => {
  const { theme, setTheme } = useTheme();
  const [name, setName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedMsg, setClearedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleThemeSelect = async (next: ThemeMode) => {
    setTheme(next);
    setError(null);
    try {
      await updateSettings({ theme: next });
    } catch {
      // Theme still applies immediately locally
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 2 || savingName) return;
    setError(null);
    setSavingName(true);
    setNameSaved(false);
    try {
      const res = await updateSettings({ name: trimmed });
      onUserUpdated(res.user);
      setNameSaved(true);
      window.setTimeout(() => setNameSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update display name.');
    } finally {
      setSavingName(false);
    }
  };

  const handleClearHistory = async () => {
    if (clearing) return;
    setClearing(true);
    setError(null);
    try {
      const count = await clearAllHistory();
      setConfirmClear(false);
      setClearedMsg(
        count > 0
          ? `Removed ${count} ${count === 1 ? 'conversation' : 'conversations'}.`
          : 'Your conversation history is already empty.',
      );
      onHistoryCleared();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear conversation history.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
          Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Manage your appearance, profile, and workspace history.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Appearance & Intro Replay */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Appearance</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Switch between Light and Dark themes for your PRISM AI workspace.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-3 max-w-sm">
            <button
              type="button"
              onClick={() => handleThemeSelect('light')}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                theme === 'light'
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-white/[0.05]'
              }`}
            >
              <Sun className="w-4 h-4" />
              <span>Light</span>
            </button>

            <button
              type="button"
              onClick={() => handleThemeSelect('dark')}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                theme === 'dark'
                  ? 'border-zinc-100 bg-zinc-100 text-zinc-950'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-white/[0.05]'
              }`}
            >
              <Moon className="w-4 h-4" />
              <span>Dark</span>
            </button>
          </div>
        </div>

        {onReplayIntro && (
          <div className="pt-4 border-t border-zinc-100 dark:border-[#272D36] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                PRISM AI Opening Showcase
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Replay the opening prismatic intro sequence anytime.
              </p>
            </div>
            <button
              type="button"
              onClick={onReplayIntro}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] hover:bg-zinc-100 dark:hover:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Experience the intro again</span>
            </button>
          </div>
        )}
      </section>

      {/* Voice Capabilities & Speech Settings */}
      <VoiceSettingsSection />

      {/* Account / Guest Profile */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Account</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {user.isGuest
              ? 'You are currently exploring PRISM AI in a Guest session.'
              : `Signed in via ${user.providers.join(', ')} · ${user.email}`}
          </p>
        </div>

        {user.isGuest ? (
          <div className="pt-1 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onSwitchToAccountAuth}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>Sign In or Create Account</span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSaveProfile} className="space-y-3 max-w-md">
            <div>
              <label
                htmlFor="settings-display-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                Display name
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="settings-display-name"
                  type="text"
                  minLength={2}
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
                />
                <button
                  type="submit"
                  disabled={savingName || name.trim().length < 2 || name.trim() === user.name}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer disabled:opacity-45"
                >
                  {savingName ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : nameSaved ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : null}
                  <span>{nameSaved ? 'Saved' : 'Update'}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </section>

      {/* History & Session Controls */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Clear Conversation History
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Permanently remove all past chats from your workspace. Saved items remain intact.
            </p>
            {clearedMsg && (
              <p className="mt-1.5 text-xs text-emerald-600 dark:text-emerald-400">{clearedMsg}</p>
            )}
          </div>

          {confirmClear ? (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleClearHistory}
                disabled={clearing}
                className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {clearing ? 'Clearing...' : 'Yes, clear all'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setClearedMsg(null);
                setConfirmClear(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] hover:border-rose-500/40 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer self-start sm:self-auto"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear History</span>
            </button>
          )}
        </div>

        <div className="pt-4 border-t border-zinc-100 dark:border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Session</h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              End your current {user.isGuest ? 'guest' : 'signed-in'} session on this browser.
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 self-start sm:self-auto"
          >
            {signingOut ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <LogOut className="w-3.5 h-3.5" />
            )}
            <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
          </button>
        </div>
      </section>
    </div>
  );
};
