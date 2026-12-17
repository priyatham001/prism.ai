import { useCallback, useEffect, useState } from 'react';
import { markdownToSpeechText } from './voiceUtils';

export interface VoiceSettings {
  enabled: boolean;
  voiceURI: string;
  rate: number;
  volume: number;
  autoRead: boolean;
  autoSendDictation: boolean;
  lang: string;
}

export const VOICE_SETTINGS_STORAGE_KEY = 'prism_voice_settings_v1';
const VOICE_SETTINGS_EVENT = 'prism-voice-settings-updated';

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: true,
  voiceURI: '',
  rate: 1.0,
  volume: 1.0,
  autoRead: false,
  autoSendDictation: false,
  lang: 'en-US',
};

export const SUPPORTED_SPEECH_LANGUAGES: Array<{ code: string; label: string }> = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'ja-JP', label: 'Japanese' },
];

export type MicPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported' | 'unknown';

export function loadVoiceSettings(): VoiceSettings {
  if (typeof window === 'undefined') return DEFAULT_VOICE_SETTINGS;
  try {
    const raw = window.localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      voiceURI: typeof parsed.voiceURI === 'string' ? parsed.voiceURI : '',
      rate:
        typeof parsed.rate === 'number' && parsed.rate >= 0.7 && parsed.rate <= 1.5
          ? parsed.rate
          : 1.0,
      volume:
        typeof parsed.volume === 'number' && parsed.volume >= 0 && parsed.volume <= 1
          ? parsed.volume
          : 1.0,
      autoRead: Boolean(parsed.autoRead),
      autoSendDictation: Boolean(parsed.autoSendDictation),
      lang: typeof parsed.lang === 'string' && parsed.lang.trim() ? parsed.lang : 'en-US',
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

export function saveVoiceSettings(next: VoiceSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(VOICE_SETTINGS_EVENT, { detail: next }));
  } catch {
    // ignore storage quota errors
  }
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function getAvailableSpeechVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) return [];
  try {
    return window.speechSynthesis.getVoices() || [];
  } catch {
    return [];
  }
}

export async function checkMicrophonePermission(): Promise<MicPermissionState> {
  if (typeof navigator === 'undefined') return 'unsupported';
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({
        name: 'microphone' as PermissionName,
      });
      if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
        return status.state;
      }
    }
    return 'prompt';
  } catch {
    return 'unknown';
  }
}

export async function testMicrophoneAccess(): Promise<{
  ok: boolean;
  state: MicPermissionState;
  message: string;
}> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return {
      ok: false,
      state: 'unsupported',
      message: 'This browser does not expose MediaDevices microphone capture.',
    };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return {
      ok: true,
      state: 'granted',
      message: 'Microphone access granted and audio stream verified.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Permission denied.';
    return {
      ok: false,
      state: 'denied',
      message: `Microphone blocked or unavailable: ${msg}`,
    };
  }
}

export function useVoiceSettings() {
  const [settings, setSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => getAvailableSpeechVoices());

  useEffect(() => {
    const handleSync = (event: Event) => {
      const custom = event as CustomEvent<VoiceSettings>;
      if (custom.detail) {
        setSettings(custom.detail);
      } else {
        setSettings(loadVoiceSettings());
      }
    };
    window.addEventListener(VOICE_SETTINGS_EVENT, handleSync);
    window.addEventListener('storage', handleSync);
    return () => {
      window.removeEventListener(VOICE_SETTINGS_EVENT, handleSync);
      window.removeEventListener('storage', handleSync);
    };
  }, []);

  useEffect(() => {
    if (!isSpeechSynthesisSupported()) return;
    const refreshVoices = () => {
      setVoices(getAvailableSpeechVoices());
    };
    refreshVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', refreshVoices);
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<VoiceSettings>) => {
    setSettings((prev) => {
      const next: VoiceSettings = {
        ...prev,
        ...patch,
        rate:
          typeof (patch.rate ?? prev.rate) === 'number'
            ? Math.min(1.5, Math.max(0.7, Number((patch.rate ?? prev.rate).toFixed(2))))
            : 1.0,
        volume:
          typeof (patch.volume ?? prev.volume) === 'number'
            ? Math.min(1, Math.max(0, Number((patch.volume ?? prev.volume).toFixed(2))))
            : 1.0,
      };
      saveVoiceSettings(next);
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    saveVoiceSettings(DEFAULT_VOICE_SETTINGS);
    setSettings(DEFAULT_VOICE_SETTINGS);
  }, []);

  return {
    settings,
    updateSettings,
    resetSettings,
    voices,
    speechSupported: isSpeechSynthesisSupported(),
    recognitionSupported: isSpeechRecognitionSupported(),
  };
}

export type SpeechPlaybackStatus = 'idle' | 'speaking' | 'paused';

interface SpeechSnapshot {
  status: SpeechPlaybackStatus;
  activeId: string | null;
}

class PrismSpeechController {
  private snapshot: SpeechSnapshot = { status: 'idle', activeId: null };
  private listeners = new Set<() => void>();
  private currentEndCb: (() => void) | undefined;

  private emit() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SpeechSnapshot => {
    return this.snapshot;
  };

  stop = () => {
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore cancel errors
      }
    }
    this.currentEndCb = undefined;
    if (this.snapshot.status !== 'idle' || this.snapshot.activeId !== null) {
      this.snapshot = { status: 'idle', activeId: null };
      this.emit();
    }
  };

  pause = () => {
    if (!isSpeechSynthesisSupported() || this.snapshot.status !== 'speaking') return;
    try {
      window.speechSynthesis.pause();
      this.snapshot = { ...this.snapshot, status: 'paused' };
      this.emit();
    } catch {
      // fallback: some browsers do not support pause properly
    }
  };

  resume = () => {
    if (!isSpeechSynthesisSupported() || this.snapshot.status !== 'paused') return;
    try {
      window.speechSynthesis.resume();
      this.snapshot = { ...this.snapshot, status: 'speaking' };
      this.emit();
    } catch {
      // ignore resume errors
    }
  };

  togglePause = () => {
    if (this.snapshot.status === 'speaking') {
      this.pause();
    } else if (this.snapshot.status === 'paused') {
      this.resume();
    }
  };

  play = (
    rawMarkdownText: string,
    options: {
      id: string;
      settings: VoiceSettings;
      onEnd?: () => void;
      onError?: (msg: string) => void;
    },
  ) => {
    if (!options.settings.enabled) {
      options.onError?.('Voice output is disabled in Voice Settings.');
      return;
    }
    if (!isSpeechSynthesisSupported()) {
      options.onError?.('Speech synthesis is unavailable in this browser.');
      return;
    }
    const cleanText = markdownToSpeechText(rawMarkdownText);
    if (!cleanText) {
      options.onEnd?.();
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = options.settings.rate;
    utterance.volume = options.settings.volume;
    utterance.lang = options.settings.lang || 'en-US';

    const voices = getAvailableSpeechVoices();
    if (options.settings.voiceURI) {
      const selected = voices.find((v) => v.voiceURI === options.settings.voiceURI);
      if (selected) utterance.voice = selected;
    } else {
      const preferred =
        voices.find(
          (v) =>
            v.lang.toLowerCase().startsWith((options.settings.lang || 'en').slice(0, 2).toLowerCase()) &&
            /natural|neural|google|samantha|aria|jenny|daniel/i.test(v.name),
        ) ||
        voices.find((v) =>
          v.lang.toLowerCase().startsWith((options.settings.lang || 'en').slice(0, 2).toLowerCase()),
        );
      if (preferred) utterance.voice = preferred;
    }

    this.currentEndCb = options.onEnd;
    utterance.onstart = () => {
      this.snapshot = { status: 'speaking', activeId: options.id };
      this.emit();
    };
    utterance.onpause = () => {
      if (this.snapshot.activeId === options.id) {
        this.snapshot = { status: 'paused', activeId: options.id };
        this.emit();
      }
    };
    utterance.onresume = () => {
      if (this.snapshot.activeId === options.id) {
        this.snapshot = { status: 'speaking', activeId: options.id };
        this.emit();
      }
    };
    utterance.onend = () => {
      const cb = this.currentEndCb;
      this.currentEndCb = undefined;
      this.snapshot = { status: 'idle', activeId: null };
      this.emit();
      cb?.();
    };
    utterance.onerror = () => {
      this.currentEndCb = undefined;
      this.snapshot = { status: 'idle', activeId: null };
      this.emit();
    };

    this.snapshot = { status: 'speaking', activeId: options.id };
    this.emit();
    window.speechSynthesis.speak(utterance);
  };
}

export const prismSpeechController = new PrismSpeechController();

export function useSpeechController() {
  const [snapshot, setSnapshot] = useState<SpeechSnapshot>(() =>
    prismSpeechController.getSnapshot(),
  );

  useEffect(() => {
    setSnapshot(prismSpeechController.getSnapshot());
    return prismSpeechController.subscribe(() => {
      setSnapshot(prismSpeechController.getSnapshot());
    });
  }, []);

  return {
    ...snapshot,
    play: prismSpeechController.play,
    pause: prismSpeechController.pause,
    resume: prismSpeechController.resume,
    togglePause: prismSpeechController.togglePause,
    stop: prismSpeechController.stop,
  };
}

/**
 * Real Web Audio API frequency/amplitude meter.
 * Returns flat zeros whenever active is false (never animates fake bars while idle).
 */
export function useRealAudioLevels(active: boolean, barCount = 12): number[] {
  const [levels, setLevels] = useState<number[]>(() => Array(barCount).fill(0));

  useEffect(() => {
    if (!active) {
      setLevels(Array(barCount).fill(0));
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setLevels(Array(barCount).fill(0));
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;

    const startAnalyser = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const AudioContextCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextCtor) return;

        audioCtx = new AudioContextCtor();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        let lastFrame = 0;

        const tick = (now: number) => {
          if (cancelled) return;
          if (now - lastFrame >= 45) {
            lastFrame = now;
            analyser.getByteFrequencyData(dataArray);
            const nextBars: number[] = [];
            const usableBins = Math.max(barCount, Math.floor(dataArray.length * 0.75));
            const step = Math.max(1, Math.floor(usableBins / barCount));
            for (let i = 0; i < barCount; i += 1) {
              let sum = 0;
              for (let j = 0; j < step; j += 1) {
                sum += dataArray[i * step + j] || 0;
              }
              const avg = sum / step;
              nextBars.push(Math.min(1, Math.max(0.06, avg / 185)));
            }
            setLevels(nextBars);
          }
          rafId = window.requestAnimationFrame(tick);
        };

        rafId = window.requestAnimationFrame(tick);
      } catch {
        setLevels(Array(barCount).fill(0));
      }
    };

    void startAnalyser();

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      if (audioCtx && audioCtx.state !== 'closed') {
        void audioCtx.close().catch(() => {});
      }
      setLevels(Array(barCount).fill(0));
    };
  }, [active, barCount]);

  return levels;
}
