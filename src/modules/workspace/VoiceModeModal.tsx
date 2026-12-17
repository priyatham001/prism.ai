import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  Mic,
  MicOff,
  Send,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { AiConversation, AiWorkspaceMode } from '../../types/contracts';
import { streamAiChatMessage } from '../../services/workspaceService';
import { PrismLogoMark } from '../../components/auth/ProviderIcons';
import {
  SpeechRecognitionInstance,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  markdownToSpeechText,
  pickPreferredVoice,
  popCompleteSentences,
} from './voiceUtils';

type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface VoiceModeModalProps {
  open: boolean;
  conversationId: string | null;
  projectId: string | null;
  mode: AiWorkspaceMode;
  onClose: () => void;
  onConversationUpdated: (conversation: AiConversation) => void;
  onSelectConversation: (conversationId: string) => void;
  onWorkspaceMutated: () => void;
}

export const VoiceModeModal: React.FC<VoiceModeModalProps> = ({
  open,
  conversationId,
  projectId,
  mode,
  onClose,
  onConversationUpdated,
  onSelectConversation,
  onWorkspaceMutated,
}) => {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [mutedOutput, setMutedOutput] = useState(false);
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantSubtitle, setAssistantSubtitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [fallbackInput, setFallbackInput] = useState('');
  const [speechSupported] = useState(() => Boolean(getSpeechRecognitionCtor()));

  const activeConvIdRef = useRef<string | null>(conversationId);
  const voiceHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mutedRef = useRef(false);
  const openRef = useRef(open);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const levelRafRef = useRef<number>(0);
  const speechQueueCountRef = useRef<number>(0);
  const streamDoneRef = useRef<boolean>(false);

  useEffect(() => {
    activeConvIdRef.current = conversationId;
    if (!conversationId) {
      voiceHistoryRef.current = [];
    }
  }, [conversationId]);

  useEffect(() => {
    mutedRef.current = mutedOutput;
    if (mutedOutput && isSpeechSynthesisSupported()) {
      window.speechSynthesis.cancel();
      speechQueueCountRef.current = 0;
    }
  }, [mutedOutput]);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const stopAudioMeter = useCallback(() => {
    if (levelRafRef.current) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = 0;
    }
    if (micStreamRef.current) {
      for (const t of micStreamRef.current.getTracks()) t.stop();
      micStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startAudioMeter = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    if (micStreamRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!openRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      micStreamRef.current = stream;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const sample = () => {
        if (!openRef.current) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) sum += data[i];
        const normalized = Math.min(1, sum / (data.length * 90));
        setAudioLevel((prev) => prev * 0.65 + normalized * 0.35);
        levelRafRef.current = requestAnimationFrame(sample);
      };
      levelRafRef.current = requestAnimationFrame(sample);
    } catch {
      // Microphone audio visualizer is optional; SpeechRecognition still works cleanly
    }
  }, []);

  const cancelAllSpeech = useCallback(() => {
    if (isSpeechSynthesisSupported()) {
      window.speechSynthesis.cancel();
    }
    speechQueueCountRef.current = 0;
  }, []);

  const stopRecognition = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore already stopped
      }
      recognitionRef.current = null;
    }
  }, []);

  const startListeningRef = useRef<() => void>(() => {});

  const queueSentenceToSpeak = useCallback((sentence: string) => {
    if (mutedRef.current || !isSpeechSynthesisSupported()) return;
    const clean = markdownToSpeechText(sentence);
    if (!clean) return;

    const utterance = new SpeechSynthesisUtterance(clean);
    const voice = pickPreferredVoice();
    if (voice) utterance.voice = voice;
    utterance.rate = 1.04;
    utterance.pitch = 1.0;

    speechQueueCountRef.current += 1;
    setPhase('speaking');

    const handleEnd = () => {
      speechQueueCountRef.current = Math.max(0, speechQueueCountRef.current - 1);
      if (speechQueueCountRef.current === 0 && streamDoneRef.current && openRef.current) {
        // Resume hands-free listening shortly after finishing reply
        window.setTimeout(() => {
          if (openRef.current) {
            startListeningRef.current();
          }
        }, 320);
      }
    };
    utterance.onend = handleEnd;
    utterance.onerror = handleEnd;
    window.speechSynthesis.speak(utterance);
  }, []);

  const submitVoicePrompt = useCallback(
    async (spokenText: string) => {
      const trimmed = spokenText.trim();
      if (!trimmed || !openRef.current) return;

      stopRecognition();
      cancelAllSpeech();
      abortRef.current?.abort();

      const controller = new AbortController();
      abortRef.current = controller;
      streamDoneRef.current = false;

      setError(null);
      setUserTranscript(trimmed);
      setAssistantSubtitle('');
      setPhase('thinking');

      let sentenceBuffer = '';
      let fullReply = '';

      try {
        const result = await streamAiChatMessage(
          {
            prompt: trimmed,
            mode,
            speed: 'fast',
            voiceMode: true,
            conversationId: activeConvIdRef.current,
            history:
              voiceHistoryRef.current.length > 0
                ? voiceHistoryRef.current.slice(-24)
                : undefined,
            projectId,
          },
          {
            signal: controller.signal,
            onDelta: (delta) => {
              if (!openRef.current) return;
              fullReply += delta;
              setAssistantSubtitle(fullReply);
              sentenceBuffer += delta;
              const { sentences, remainder } = popCompleteSentences(sentenceBuffer);
              sentenceBuffer = remainder;
              for (const s of sentences) {
                queueSentenceToSpeak(s);
              }
            },
          },
        );

        streamDoneRef.current = true;
        if (sentenceBuffer.trim() && openRef.current && !result.aborted) {
          queueSentenceToSpeak(sentenceBuffer.trim());
        }

        if (result.conversation) {
          activeConvIdRef.current = result.conversation.id;
          voiceHistoryRef.current = result.conversation.messages
            .slice(-24)
            .map((m) => ({ role: m.role, content: m.content }));
          onConversationUpdated(result.conversation);
          onSelectConversation(result.conversation.id);
          onWorkspaceMutated();
        }

        if (speechQueueCountRef.current === 0 && openRef.current && !result.aborted) {
          setPhase('idle');
        }
      } catch (err) {
        streamDoneRef.current = true;
        setError(err instanceof Error ? err.message : 'Unable to complete voice response.');
        setPhase('idle');
      }
    },
    [
      cancelAllSpeech,
      mode,
      onConversationUpdated,
      onSelectConversation,
      onWorkspaceMutated,
      projectId,
      queueSentenceToSpeak,
      stopRecognition,
    ],
  );

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setPhase('idle');
      return;
    }

    abortRef.current?.abort();
    cancelAllSpeech();
    stopRecognition();
    setError(null);

    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;

    let finalTranscript = '';

    rec.onstart = () => {
      if (!openRef.current) return;
      setPhase('listening');
      setUserTranscript('');
      void startAudioMeter();
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const text = res[0]?.transcript || '';
        if (res.isFinal) {
          finalTranscript += `${text} `;
        } else {
          interim += text;
        }
      }
      const combined = `${finalTranscript}${interim}`.trim();
      if (combined) {
        setUserTranscript(combined);
      }
    };

    rec.onerror = (event) => {
      if (!openRef.current) return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone permission was blocked. Allow mic access or type below to speak with PRISM AI.');
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setError(`Voice recognition paused (${event.error}). Tap the orb to try again.`);
      }
      setPhase('idle');
    };

    rec.onend = () => {
      recognitionRef.current = null;
      if (!openRef.current) return;
      const toSend = finalTranscript.trim();
      if (toSend) {
        void submitVoicePrompt(toSend);
      } else {
        setPhase((prev) => (prev === 'listening' ? 'idle' : prev));
      }
    };

    try {
      rec.start();
    } catch {
      setPhase('idle');
    }
  }, [cancelAllSpeech, startAudioMeter, stopRecognition, submitVoicePrompt]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Lifecycle when opening/closing modal
  useEffect(() => {
    if (open) {
      setError(null);
      setUserTranscript('');
      setAssistantSubtitle('');
      if (speechSupported) {
        startListening();
      } else {
        setPhase('idle');
      }
    } else {
      abortRef.current?.abort();
      stopRecognition();
      cancelAllSpeech();
      stopAudioMeter();
      setPhase('idle');
    }

    return () => {
      abortRef.current?.abort();
      stopRecognition();
      cancelAllSpeech();
      stopAudioMeter();
    };
  }, [open, speechSupported, startListening, stopRecognition, cancelAllSpeech, stopAudioMeter]);

  if (!open) return null;

  const orbScale =
    phase === 'listening'
      ? 1 + audioLevel * 0.24
      : phase === 'speaking'
        ? 1.07
        : phase === 'thinking'
          ? 0.96
          : 1;

  const statusText =
    phase === 'listening'
      ? 'Listening...'
      : phase === 'thinking'
        ? 'Thinking fast...'
        : phase === 'speaking'
          ? 'Speaking · Tap orb to interrupt'
          : speechSupported
            ? 'Tap the orb to speak'
            : 'Type below — PRISM AI will reply aloud';

  const handleOrbClick = () => {
    if (phase === 'listening') {
      stopRecognition();
      setPhase('idle');
    } else if (speechSupported) {
      startListening();
    }
  };

  const handleFallbackSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fallbackInput.trim()) return;
    const text = fallbackInput;
    setFallbackInput('');
    void submitVoicePrompt(text);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="PRISM AI Voice Conversation"
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-zinc-50/96 dark:bg-[#08090d]/96 backdrop-blur-xl px-5 py-6 text-zinc-900 dark:text-zinc-100"
    >
      {/* Top Bar */}
      <div className="w-full max-w-2xl flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <PrismLogoMark className="w-6 h-6" />
          <div>
            <p className="font-display text-sm font-semibold tracking-[0.14em] text-zinc-950 dark:text-white">
              PRISM VOICE
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Fast streaming voice assistant
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Voice Mode"
          className="p-2.5 rounded-full border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-white/[0.04] hover:bg-zinc-100 dark:hover:bg-white/[0.1] text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Center Reactive Prism Orb + Live Captions */}
      <div className="w-full max-w-xl flex flex-col items-center text-center my-auto py-6">
        <div className="relative flex items-center justify-center mb-9">
          {/* Outer optical halo rings */}
          {(phase === 'listening' || phase === 'speaking') && (
            <>
              <span
                aria-hidden="true"
                className="prism-voice-ring absolute w-44 h-44 rounded-full border border-sky-400/35 dark:border-sky-300/30"
              />
              <span
                aria-hidden="true"
                style={{ animationDelay: '0.8s' }}
                className="prism-voice-ring absolute w-44 h-44 rounded-full border border-violet-400/30 dark:border-violet-300/25"
              />
            </>
          )}

          {/* Core Interactive Orb */}
          <motion.button
            type="button"
            onClick={handleOrbClick}
            animate={{ scale: orbScale }}
            transition={{ type: 'spring', stiffness: 260, damping: 22 }}
            aria-label={phase === 'listening' ? 'Stop listening' : 'Start speaking'}
            className="relative w-36 h-36 sm:w-40 sm:h-40 rounded-full flex items-center justify-center cursor-pointer shadow-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            style={{
              background:
                phase === 'listening'
                  ? 'radial-gradient(circle at 32% 28%, rgba(255,255,255,0.95), rgba(56,189,248,0.78) 42%, rgba(99,102,241,0.88) 76%, rgba(15,23,42,0.95))'
                  : phase === 'speaking'
                    ? 'radial-gradient(circle at 32% 28%, rgba(255,255,255,0.96), rgba(167,139,250,0.82) 40%, rgba(56,189,248,0.82) 72%, rgba(16,185,129,0.78))'
                    : phase === 'thinking'
                      ? 'radial-gradient(circle at 32% 28%, rgba(255,255,255,0.9), rgba(251,191,36,0.68) 45%, rgba(99,102,241,0.82) 82%, rgba(15,23,42,0.95))'
                      : 'radial-gradient(circle at 32% 28%, rgba(244,244,245,0.95), rgba(161,161,170,0.55) 48%, rgba(39,39,42,0.92))',
            }}
          >
            <span className="w-12 h-12 rounded-full bg-white/25 backdrop-blur-md flex items-center justify-center text-white shadow-inner">
              {phase === 'listening' ? (
                <Mic className="w-5 h-5" />
              ) : phase === 'speaking' ? (
                <Volume2 className="w-5 h-5" />
              ) : (
                <Mic className="w-5 h-5 opacity-90" />
              )}
            </span>
          </motion.button>
        </div>

        <p className="text-xs font-medium uppercase tracking-[0.18em] text-zinc-500 dark:text-zinc-400">
          {statusText}
        </p>

        {/* Live Transcript & Streaming Subtitle */}
        <div className="mt-5 min-h-[110px] w-full max-w-lg space-y-3">
          {userTranscript && (
            <p className="text-sm text-zinc-500 dark:text-zinc-400 italic leading-relaxed">
              “{userTranscript}”
            </p>
          )}
          {assistantSubtitle && (
            <p className="text-base sm:text-lg font-medium text-zinc-900 dark:text-zinc-100 leading-relaxed max-h-44 overflow-y-auto">
              {assistantSubtitle}
            </p>
          )}
          {!userTranscript && !assistantSubtitle && (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Ask anything naturally — PRISM AI streams its voice answer immediately and saves the full thread to your chat.
            </p>
          )}
        </div>

        {error && (
          <div className="mt-4 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200 max-w-md">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
            <span className="text-left">{error}</span>
          </div>
        )}
      </div>

      {/* Bottom Controls + Optional Text Fallback */}
      <div className="w-full max-w-lg space-y-3">
        {(!speechSupported || error) && (
          <form
            onSubmit={handleFallbackSubmit}
            className="flex items-center gap-2 rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#121318] px-3 py-2"
          >
            <input
              type="text"
              value={fallbackInput}
              onChange={(e) => setFallbackInput(e.target.value)}
              placeholder="Type a message and hear PRISM AI respond..."
              className="flex-1 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!fallbackInput.trim() || phase === 'thinking'}
              aria-label="Send voice prompt"
              className="w-8 h-8 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        <div className="flex items-center justify-center gap-3">
          {speechSupported && (
            <button
              type="button"
              onClick={handleOrbClick}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                phase === 'listening'
                  ? 'bg-sky-600 text-white hover:bg-sky-700'
                  : 'border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-white/[0.05] text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.1]'
              }`}
            >
              {phase === 'listening' ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              <span>{phase === 'listening' ? 'Pause Mic' : 'Speak'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setMutedOutput((prev) => !prev)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-white/[0.05] hover:bg-zinc-100 dark:hover:bg-white/[0.1] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer"
          >
            {mutedOutput ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span>{mutedOutput ? 'Voice Muted' : 'Voice On'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
          >
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>
  );
};
