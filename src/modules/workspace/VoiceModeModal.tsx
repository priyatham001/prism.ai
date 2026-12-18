import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  Mic,
  MicOff,
  Pause,
  Play,
  Radio,
  Send,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { AiConversation, AiWorkspaceMode } from '../../types/contracts';
import type { StudioSharedContext } from './AiWorkspaceView';
import { streamAiChatMessage } from '../../services/workspaceService';
import { requestGeminiLiveToken } from '../../services/reviewService';
import { PrismLogoMark } from '../../components/auth/ProviderIcons';
import { GeminiLiveVoiceSession } from './geminiLiveClient';
import {
  SpeechRecognitionInstance,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  markdownToSpeechText,
  pickPreferredVoice,
  popCompleteSentences,
} from './voiceUtils';
import {
  SUPPORTED_SPEECH_LANGUAGES,
  getAvailableSpeechVoices,
  useVoiceSettings,
} from './voiceSettings';

type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface VoiceModeModalProps {
  open: boolean;
  conversationId: string | null;
  projectId: string | null;
  mode: AiWorkspaceMode;
  studioContext?: StudioSharedContext | null;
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
  studioContext = null,
  onClose,
  onConversationUpdated,
  onSelectConversation,
  onWorkspaceMutated,
}) => {
  const { settings } = useVoiceSettings();
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [mutedOutput, setMutedOutput] = useState(false);
  const [speechPaused, setSpeechPaused] = useState(false);
  const [voiceEngine, setVoiceEngine] = useState<'browser' | 'gemini_live'>('browser');
  const [liveConnected, setLiveConnected] = useState(false);
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantSubtitle, setAssistantSubtitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [fallbackInput, setFallbackInput] = useState('');
  const [speechSupported] = useState(() => Boolean(getSpeechRecognitionCtor()));

  const liveSessionRef = useRef<GeminiLiveVoiceSession | null>(null);
  const activeConvIdRef = useRef<string | null>(conversationId);
  const voiceHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mutedRef = useRef(false);
  const openRef = useRef(open);
  const settingsRef = useRef(settings);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const levelRafRef = useRef<number>(0);
  const speechQueueCountRef = useRef<number>(0);
  const streamDoneRef = useRef<boolean>(false);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    activeConvIdRef.current = conversationId;
    if (!conversationId) {
      voiceHistoryRef.current = [];
    }
  }, [conversationId]);

  useEffect(() => {
    mutedRef.current = mutedOutput;
    liveSessionRef.current?.setMutedOutput(mutedOutput);
    if (mutedOutput && isSpeechSynthesisSupported()) {
      window.speechSynthesis.cancel();
      speechQueueCountRef.current = 0;
      setSpeechPaused(false);
    }
  }, [mutedOutput]);

  const stopGeminiLive = useCallback(() => {
    if (liveSessionRef.current) {
      liveSessionRef.current.close();
      liveSessionRef.current = null;
    }
    setLiveConnected(false);
  }, []);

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
    setSpeechPaused(false);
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
    const activeSettings = settingsRef.current;
    if (mutedRef.current || !activeSettings.enabled || !isSpeechSynthesisSupported()) return;
    const clean = markdownToSpeechText(sentence);
    if (!clean) return;

    const utterance = new SpeechSynthesisUtterance(clean);
    const availableVoices = getAvailableSpeechVoices();
    const chosenVoice = activeSettings.voiceURI
      ? availableVoices.find((v) => v.voiceURI === activeSettings.voiceURI)
      : pickPreferredVoice();
    if (chosenVoice) utterance.voice = chosenVoice;
    utterance.lang = activeSettings.lang || 'en-US';
    utterance.rate = activeSettings.rate;
    utterance.volume = activeSettings.volume;
    utterance.pitch = 1.0;

    speechQueueCountRef.current += 1;
    setSpeechPaused(false);
    setPhase('speaking');

    const handleEnd = () => {
      speechQueueCountRef.current = Math.max(0, speechQueueCountRef.current - 1);
      if (speechQueueCountRef.current === 0 && streamDoneRef.current && openRef.current) {
        setSpeechPaused(false);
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

      const workspaceSnippet =
        studioContext && studioContext.filesCount > 0 && studioContext.activeFile
          ? [
              {
                name: `studio:${studioContext.activeFile.path}`,
                mimeType: 'text/plain',
                size: Math.min(8000, studioContext.activeFile.content.length),
                content: `Workspace: ${studioContext.sourceLabel}\nActive file: ${studioContext.activeFile.path}\n${
                  studioContext.selectedFinding
                    ? `Selected finding (L${studioContext.selectedFinding.startLine}): ${studioContext.selectedFinding.title}\n`
                    : ''
                }\n${studioContext.activeFile.content.slice(0, 8000)}`,
              },
            ]
          : undefined;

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
            attachments: workspaceSnippet,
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
      studioContext,
    ],
  );

  const startListening = useCallback(() => {
    if (!settingsRef.current.enabled) {
      setError('Voice input is disabled in Voice Settings. Enable it in Settings to use the microphone.');
      setPhase('idle');
      return;
    }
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
    rec.lang = settingsRef.current.lang || 'en-US';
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

  const startGeminiLive = useCallback(async () => {
    stopRecognition();
    cancelAllSpeech();
    stopAudioMeter();
    stopGeminiLive();

    setError(null);
    setUserTranscript('');
    setAssistantSubtitle('');
    setPhase('thinking');

    const contextSummary =
      studioContext && studioContext.filesCount > 0
        ? `Workspace: ${studioContext.sourceLabel} (${studioContext.filesCount} files). Active file: ${
            studioContext.activeFile?.path || 'none'
          }.${
            studioContext.selectedFinding
              ? ` Selected finding L${studioContext.selectedFinding.startLine}: ${studioContext.selectedFinding.title}`
              : ''
          }`
        : '';

    try {
      const tokenRes = await requestGeminiLiveToken(contextSummary);
      if (!openRef.current) return;

      const live = new GeminiLiveVoiceSession({
        onStatus: (state) => {
          if (!openRef.current) return;
          if (state === 'connecting') setPhase('thinking');
          else if (state === 'listening') {
            setLiveConnected(true);
            setPhase('listening');
          } else if (state === 'speaking') {
            setPhase('speaking');
          } else {
            setLiveConnected(false);
            setPhase('idle');
          }
        },
        onInputTranscript: (txt) => {
          setUserTranscript((prev) => `${prev}${txt}`.trim());
        },
        onOutputTranscript: (txt) => {
          setAssistantSubtitle((prev) => `${prev}${txt}`);
        },
        onAudioLevel: (lvl) => {
          setAudioLevel(lvl);
        },
        onError: (msg) => {
          setError(msg);
          setPhase('idle');
          setLiveConnected(false);
        },
      });
      live.setMutedOutput(mutedRef.current);
      liveSessionRef.current = live;
      await live.connect(tokenRes.token, tokenRes.model);
    } catch (err) {
      setLiveConnected(false);
      setPhase('idle');
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to start Gemini Live real-time audio session.',
      );
    }
  }, [cancelAllSpeech, stopAudioMeter, stopGeminiLive, stopRecognition, studioContext]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Lifecycle when opening/closing modal
  useEffect(() => {
    if (open) {
      setError(null);
      setUserTranscript('');
      setAssistantSubtitle('');
      setSpeechPaused(false);
      if (speechSupported && settingsRef.current.enabled) {
        startListening();
      } else {
        setPhase('idle');
      }
    } else {
      abortRef.current?.abort();
      stopRecognition();
      cancelAllSpeech();
      stopAudioMeter();
      stopGeminiLive();
      setVoiceEngine('browser');
      setPhase('idle');
    }

    return () => {
      abortRef.current?.abort();
      stopRecognition();
      cancelAllSpeech();
      stopAudioMeter();
      stopGeminiLive();
    };
  }, [
    open,
    speechSupported,
    startListening,
    stopRecognition,
    cancelAllSpeech,
    stopAudioMeter,
    stopGeminiLive,
  ]);

  if (!open) return null;

  const orbScale =
    phase === 'listening'
      ? 1 + audioLevel * 0.24
      : phase === 'speaking' && !speechPaused
        ? 1.07
        : phase === 'thinking'
          ? 0.96
          : 1;

  const statusText =
    phase === 'listening'
      ? 'Listening...'
      : phase === 'thinking'
        ? 'Analyzing request...'
        : phase === 'speaking'
          ? speechPaused
            ? 'Speech paused'
            : 'Speaking · Tap orb to interrupt'
          : speechSupported
            ? 'Tap the orb to speak'
            : 'Type below — PRISM AI will reply aloud';

  const handleOrbClick = () => {
    if (voiceEngine === 'gemini_live') {
      if (liveConnected) {
        stopGeminiLive();
      } else {
        void startGeminiLive();
      }
      return;
    }
    if (phase === 'listening') {
      stopRecognition();
      setPhase('idle');
    } else if (speechSupported) {
      startListening();
    }
  };

  const handleToggleSpeechPause = () => {
    if (!isSpeechSynthesisSupported() || phase !== 'speaking') return;
    try {
      if (speechPaused) {
        window.speechSynthesis.resume();
        setSpeechPaused(false);
      } else {
        window.speechSynthesis.pause();
        setSpeechPaused(true);
      }
    } catch {
      // ignore unsupported browser pause
    }
  };

  const handleFallbackSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fallbackInput.trim()) return;
    const text = fallbackInput;
    setFallbackInput('');
    if (voiceEngine === 'gemini_live' && liveSessionRef.current && liveConnected) {
      setUserTranscript(text);
      setAssistantSubtitle('');
      liveSessionRef.current.sendText(text);
      return;
    }
    void submitVoicePrompt(text);
  };

  const langLabel =
    SUPPORTED_SPEECH_LANGUAGES.find((l) => l.code === settings.lang)?.label || settings.lang;

  const workspacePrompts =
    studioContext && studioContext.filesCount > 0
      ? [
          'Summarize the security risks in this codebase',
          `Explain ${studioContext.activeFile?.path || 'the open file'}`,
          'Suggest the highest-impact performance fix',
        ]
      : [
          'Explain how PRISM multi-agent review works',
          'Audit a sample Node API route for vulnerabilities',
          'Give me a checklist for secure authentication',
        ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="PRISM AI Voice Conversation"
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-zinc-50/96 dark:bg-[#0B0D10]/96 backdrop-blur-xl px-5 py-6 text-zinc-900 dark:text-[#F4F6F8]"
    >
      {/* Top Bar */}
      <div className="w-full max-w-2xl flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <PrismLogoMark className="w-6 h-6" />
          <div>
            <p className="font-display text-sm font-semibold tracking-[0.14em] text-zinc-950 dark:text-[#F4F6F8]">
              PRISM VOICE
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
              {studioContext && studioContext.filesCount > 0
                ? `Codebase active (${studioContext.activeFile?.path || studioContext.sourceLabel}) · ${langLabel}`
                : `Voice conversation · ${langLabel}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setVoiceEngine('browser');
                stopGeminiLive();
                if (speechSupported) startListening();
              }}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                voiceEngine === 'browser'
                  ? 'bg-zinc-900 text-white dark:bg-[#F4F6F8] dark:text-[#0B0D10]'
                  : 'text-zinc-500 dark:text-[#9BA4B0]'
              }`}
            >
              Browser Speech
            </button>
            <button
              type="button"
              onClick={() => {
                setVoiceEngine('gemini_live');
                void startGeminiLive();
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                voiceEngine === 'gemini_live'
                  ? 'bg-sky-600 text-white'
                  : 'text-zinc-500 dark:text-[#9BA4B0]'
              }`}
            >
              <Radio className="w-3 h-3" />
              <span>PRISM Live Voice</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            title="Close Voice Mode"
            aria-label="Close Voice Mode"
            className="p-2.5 rounded-full border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] hover:bg-zinc-100 dark:hover:bg-[#1f252e] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Center Reactive Prism Orb + Live Captions */}
      <div className="w-full max-w-xl flex flex-col items-center text-center my-auto py-4">
        <div className="relative flex items-center justify-center mb-8">
          {(phase === 'listening' || (phase === 'speaking' && !speechPaused)) && (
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

        <p className="text-xs font-medium uppercase tracking-[0.18em] text-zinc-500 dark:text-[#9BA4B0]">
          {statusText}
        </p>

        {/* Live Transcript & Streaming Subtitle */}
        <div className="mt-5 min-h-[96px] w-full max-w-lg space-y-3">
          {userTranscript && (
            <p className="text-sm text-zinc-500 dark:text-[#9BA4B0] italic leading-relaxed">
              &ldquo;{userTranscript}&rdquo;
            </p>
          )}
          {assistantSubtitle && (
            <p className="text-base sm:text-lg font-medium text-zinc-900 dark:text-[#F4F6F8] leading-relaxed max-h-40 overflow-y-auto">
              {assistantSubtitle}
            </p>
          )}
          {!userTranscript && !assistantSubtitle && (
            <div className="space-y-3">
              <p className="text-sm text-zinc-500 dark:text-[#9BA4B0]">
                Ask a question naturally or choose a quick voice prompt below.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {workspacePrompts.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => void submitVoicePrompt(sample)}
                    className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:bg-zinc-100 dark:hover:bg-[#171B22] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] transition-colors cursor-pointer"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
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
            className="flex items-center gap-2 rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] px-3 py-2"
          >
            <input
              type="text"
              value={fallbackInput}
              onChange={(e) => setFallbackInput(e.target.value)}
              placeholder="Type a message and hear PRISM AI respond..."
              className="flex-1 bg-transparent text-sm text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#9BA4B0] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!fallbackInput.trim() || phase === 'thinking'}
              aria-label="Send voice prompt"
              className="w-8 h-8 rounded-xl bg-zinc-900 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {speechSupported && (
            <button
              type="button"
              onClick={handleOrbClick}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                phase === 'listening'
                  ? 'bg-sky-600 text-white hover:bg-sky-700'
                  : 'border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22]'
              }`}
            >
              {phase === 'listening' ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              <span>{phase === 'listening' ? 'Stop Mic' : 'Speak'}</span>
            </button>
          )}

          {phase === 'speaking' && (
            <button
              type="button"
              onClick={handleToggleSpeechPause}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:bg-zinc-100 dark:hover:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] transition-colors cursor-pointer"
            >
              {speechPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              <span>{speechPaused ? 'Resume Audio' : 'Pause Audio'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setMutedOutput((prev) => !prev)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:bg-zinc-100 dark:hover:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] transition-colors cursor-pointer"
          >
            {mutedOutput ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span>{mutedOutput ? 'Voice Muted' : 'Voice On'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-[#F4F6F8] dark:hover:bg-white text-white dark:text-[#0B0D10] text-xs font-medium transition-colors cursor-pointer"
          >
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>
  );
};
