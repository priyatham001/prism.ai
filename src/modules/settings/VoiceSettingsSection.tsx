import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Mic,
  RotateCcw,
  ShieldAlert,
  Volume2,
} from 'lucide-react';
import {
  checkMicrophonePermission,
  prismSpeechController,
  SUPPORTED_SPEECH_LANGUAGES,
  testMicrophoneAccess,
  useVoiceSettings,
  type MicPermissionState,
} from '../workspace/voiceSettings';

export const VoiceSettingsSection: React.FC = () => {
  const {
    settings,
    updateSettings,
    resetSettings,
    voices,
    speechSupported,
    recognitionSupported,
  } = useVoiceSettings();

  const [micPermission, setMicPermission] = useState<MicPermissionState>('unknown');
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const [testingMic, setTestingMic] = useState(false);

  useEffect(() => {
    void checkMicrophonePermission().then(setMicPermission);
  }, []);

  const handleTestMic = async () => {
    setTestingMic(true);
    setMicNotice(null);
    const res = await testMicrophoneAccess();
    setMicPermission(res.state);
    setMicNotice(res.message);
    setTestingMic(false);
  };

  const handleTestVoice = () => {
    prismSpeechController.play(
      'PRISM AI voice playback is active and configured at your chosen speed and volume.',
      {
        id: 'settings-voice-test',
        settings,
      },
    );
  };

  return (
    <section
      aria-label="Voice Capabilities and Speech Settings"
      className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Volume2 className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              Voice Capabilities &amp; Speech Settings
            </h2>
          </div>
          <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-1">
            Configure speech recognition language, response playback voice, speed, volume, and microphone permissions.
          </p>
        </div>

        <button
          type="button"
          onClick={resetSettings}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Defaults</span>
        </button>
      </div>

      {/* Browser Capability & Microphone Permission Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3">
          <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">Speech Recognition</p>
          <p className="mt-1 font-medium text-zinc-900 dark:text-[#F4F6F8]">
            {recognitionSupported ? 'Browser Supported' : 'Unavailable in Browser'}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3">
          <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">Speech Synthesis</p>
          <p className="mt-1 font-medium text-zinc-900 dark:text-[#F4F6F8]">
            {speechSupported
              ? `Ready (${voices.length} ${voices.length === 1 ? 'voice' : 'voices'})`
              : 'Unavailable in Browser'}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">Microphone Access</p>
            <p
              className={`mt-1 font-medium capitalize ${
                micPermission === 'granted'
                  ? 'text-emerald-500'
                  : micPermission === 'denied'
                    ? 'text-rose-500'
                    : 'text-zinc-900 dark:text-[#F4F6F8]'
              }`}
            >
              {micPermission}
            </p>
          </div>
          <button
            type="button"
            disabled={testingMic}
            onClick={() => void handleTestMic()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-[11px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Mic className="w-3 h-3" />
            <span>{testingMic ? 'Testing...' : 'Check Mic'}</span>
          </button>
        </div>
      </div>

      {micNotice && (
        <div
          className={`rounded-xl border px-3 py-2 text-xs flex items-center gap-2 ${
            micPermission === 'granted'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          }`}
        >
          {micPermission === 'granted' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0" />
          )}
          <span>{micNotice}</span>
        </div>
      )}

      {/* Toggles */}
      <div className="space-y-3">
        <label className="flex items-center justify-between gap-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#171B22]/70 px-3.5 py-2.5 cursor-pointer">
          <div>
            <p className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8]">
              Enable Voice Input &amp; Spoken Output
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
              Allow microphone dictation and text-to-speech playback across PRISM AI.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => {
              if (!e.target.checked) prismSpeechController.stop();
              updateSettings({ enabled: e.target.checked });
            }}
            className="w-4 h-4 accent-sky-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#171B22]/70 px-3.5 py-2.5 cursor-pointer">
          <div>
            <p className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8]">
              Auto-Read AI Responses
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
              Automatically speak new assistant answers aloud while skipping raw code blocks.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.autoRead}
            onChange={(e) => updateSettings({ autoRead: e.target.checked })}
            className="w-4 h-4 accent-sky-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#171B22]/70 px-3.5 py-2.5 cursor-pointer">
          <div>
            <p className="text-xs font-medium text-zinc-900 dark:text-[#F4F6F8]">
              Auto-Send After Voice Dictation
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
              Submit dictated text automatically when speech ends (leave off to review transcript before sending).
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.autoSendDictation}
            onChange={(e) => updateSettings({ autoSendDictation: e.target.checked })}
            className="w-4 h-4 accent-sky-500 cursor-pointer"
          />
        </label>
      </div>

      {/* Dropdowns & Sliders */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
        <div>
          <label
            htmlFor="prism-voice-lang"
            className="block font-medium text-zinc-800 dark:text-[#F4F6F8] mb-1.5"
          >
            Speech Input &amp; Recognition Language
          </label>
          <select
            id="prism-voice-lang"
            value={settings.lang}
            onChange={(e) => updateSettings({ lang: e.target.value })}
            className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] px-3 py-2 text-xs text-zinc-900 dark:text-[#F4F6F8] focus:outline-none"
          >
            {SUPPORTED_SPEECH_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label} ({lang.code})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="prism-voice-select"
            className="block font-medium text-zinc-800 dark:text-[#F4F6F8] mb-1.5"
          >
            Preferred Output Voice
          </label>
          <div className="flex items-center gap-2">
            <select
              id="prism-voice-select"
              value={settings.voiceURI}
              onChange={(e) => updateSettings({ voiceURI: e.target.value })}
              className="flex-1 min-w-0 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] px-3 py-2 text-xs text-zinc-900 dark:text-[#F4F6F8] focus:outline-none"
            >
              <option value="">System Recommended English Voice</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!speechSupported || !settings.enabled}
              onClick={handleTestVoice}
              className="px-3 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1f252e] disabled:opacity-45 cursor-pointer shrink-0"
            >
              Test
            </button>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="prism-voice-rate" className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
              Speech Speed
            </label>
            <span className="font-mono-dev text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
              {settings.rate.toFixed(2)}x
            </span>
          </div>
          <input
            id="prism-voice-rate"
            type="range"
            min={0.7}
            max={1.5}
            step={0.05}
            value={settings.rate}
            onChange={(e) => updateSettings({ rate: Number(e.target.value) })}
            className="w-full accent-sky-500 cursor-pointer"
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="prism-voice-volume" className="font-medium text-zinc-800 dark:text-[#F4F6F8]">
              Speech Volume
            </label>
            <span className="font-mono-dev text-zinc-500 dark:text-[#9BA4B0] tabular-nums">
              {Math.round(settings.volume * 100)}%
            </span>
          </div>
          <input
            id="prism-voice-volume"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.volume}
            onChange={(e) => updateSettings({ volume: Number(e.target.value) })}
            className="w-full accent-sky-500 cursor-pointer"
          />
        </div>
      </div>
    </section>
  );
};
