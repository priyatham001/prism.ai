/**
 * Prompt ID: PRISM-PROMPT-ANTIGRAVITY-001
 * Standalone Voice Chat Bot Component for PRISM AI (Priyatham - Team CodeCatalysts)
 * Uses Web Speech API (SpeechRecognition / webkitSpeechRecognition) + SpeechSynthesis
 * and connects directly to existing POST /api/ai/chat without modifying Chat UI or server routes.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  Send,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { getInMemorySessionToken } from '../auth/sessionToken';

export type VoiceCommandType =
  | 'review_code'
  | 'check_security'
  | 'download_report'
  | 'stop';

export interface VoiceChatBotProps {
  projectId?: string | null;
  conversationId?: string | null;
  mode?: 'general' | 'code' | 'writing' | 'analyze';
  speed?: 'fast' | 'deep';
  onVoiceCommand?: (command: VoiceCommandType, rawTranscript: string) => void;
  onReplyReceived?: (replyText: string, conversationId?: string) => void;
  className?: string;
}

interface SpeechRecognitionAltLike {
  transcript: string;
}

interface SpeechRecognitionResLike {
  isFinal: boolean;
  0: SpeechRecognitionAltLike;
}

interface SpeechRecognitionEvLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResLike>;
}

interface SpeechRecognitionErrEvLike {
  error?: string;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEvLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrEvLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionConstructor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function cleanTextForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' Code snippet omitted for speech. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#*_~>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectVoiceCommand(input: string): VoiceCommandType | null {
  const normalized = input.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'stop' || normalized.includes('stop speaking') || normalized === 'stop listening') {
    return 'stop';
  }
  if (normalized.includes('review my code') || normalized.includes('review code')) {
    return 'review_code';
  }
  if (normalized.includes('check security') || normalized.includes('security check')) {
    return 'check_security';
  }
  if (normalized.includes('download report')) {
    return 'download_report';
  }
  return null;
}

const WAVE_BAR_DELAYS = ['0ms', '140ms', '280ms', '120ms', '240ms'];

export const VoiceChatBot: React.FC<VoiceChatBotProps> = ({
  projectId = null,
  conversationId: initialConversationId = null,
  mode = 'code',
  speed = 'fast',
  onVoiceCommand,
  onReplyReceived,
  className = '',
}) => {
  const [micEnabled, setMicEnabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [loadingReply, setLoadingReply] = useState(false);

  const [transcript, setTranscript] = useState('');
  const [typedInput, setTypedInput] = useState('');
  const [replyText, setReplyText] = useState('');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(initialConversationId);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const speakerEnabledRef = useRef(speakerEnabled);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    speakerEnabledRef.current = speakerEnabled;
  }, [speakerEnabled]);

  useEffect(() => {
    setActiveConvId(initialConversationId);
  }, [initialConversationId]);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, []);

  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped SpeechRecognition error
      }
      recognitionRef.current = null;
    }
    setListening(false);
    setMicEnabled(false);
  }, []);

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
      abortRef.current?.abort();
    };
  }, [stopListening, stopSpeaking]);

  const speakReplyAloud = useCallback((text: string) => {
    if (!speakerEnabledRef.current) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const spoken = cleanTextForSpeech(text);
    if (!spoken) return;

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(spoken.slice(0, 1400));
    utterance.rate = 1.02;
    utterance.pitch = 1.0;
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(utterance);
  }, []);

  const sendToPrismChat = useCallback(
    async (promptText: string) => {
      const trimmed = promptText.trim();
      if (!trimmed) return;

      const matchedCmd = detectVoiceCommand(trimmed);
      if (matchedCmd === 'stop') {
        stopListening();
        stopSpeaking();
        onVoiceCommand?.('stop', trimmed);
        setStatusNotice('Voice command recognized: Stopped audio & microphone.');
        return;
      }

      if (matchedCmd) {
        onVoiceCommand?.(matchedCmd, trimmed);
        if (matchedCmd === 'download_report') {
          const msg = 'Voice command recognized: Download report triggered.';
          setStatusNotice(msg);
          setReplyText(msg);
          speakReplyAloud(msg);
          return;
        }
        setStatusNotice(
          matchedCmd === 'review_code'
            ? 'Voice command recognized: Reviewing your code...'
            : 'Voice command recognized: Checking security vulnerabilities...',
        );
      } else {
        setStatusNotice(null);
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoadingReply(true);
      setErrorMsg(null);

      try {
        const token = getInMemorySessionToken();
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }

        const effectivePrompt =
          matchedCmd === 'check_security'
            ? `Check security vulnerabilities, hardcoded secrets, injection flaws, and auth risks: ${trimmed}`
            : matchedCmd === 'review_code'
              ? `Review my code for security, performance, and maintainability defects: ${trimmed}`
              : trimmed;

        const resp = await fetch('/api/ai/chat', {
          method: 'POST',
          credentials: 'include',
          signal: controller.signal,
          headers,
          body: JSON.stringify({
            prompt: effectivePrompt,
            mode,
            speed,
            voiceMode: true,
            projectId,
            conversationId: activeConvId,
          }),
        });

        const data = (await resp.json().catch(() => ({}))) as {
          error?: string;
          conversation?: { id: string };
          assistantMessage?: { content: string };
        };

        if (!resp.ok) {
          throw new Error(data.error || `Chat request failed (HTTP ${resp.status}).`);
        }

        const answer = data.assistantMessage?.content || 'Received an empty response from PRISM AI.';
        if (data.conversation?.id) {
          setActiveConvId(data.conversation.id);
        }
        setReplyText(answer);
        onReplyReceived?.(answer, data.conversation?.id);
        speakReplyAloud(answer);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reach /api/ai/chat.');
      } finally {
        setLoadingReply(false);
      }
    },
    [
      activeConvId,
      mode,
      onReplyReceived,
      onVoiceCommand,
      projectId,
      speakReplyAloud,
      speed,
      stopListening,
      stopSpeaking,
    ],
  );

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      setErrorMsg('Mic blocked. Please allow mic or type.');
      setMicEnabled(false);
      return;
    }

    stopSpeaking();
    setErrorMsg(null);
    setStatusNotice(null);

    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = 'en-US';
    recognitionRef.current = rec;

    let finalTranscript = '';

    rec.onstart = () => {
      setMicEnabled(true);
      setListening(true);
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const part = res[0]?.transcript || '';
        if (res.isFinal) {
          finalTranscript += `${part} `;
        } else {
          interim += part;
        }
      }
      const combined = `${finalTranscript}${interim}`.trim();
      setTranscript(combined);
    };

    rec.onerror = (event) => {
      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        setErrorMsg('Mic blocked. Please allow mic or type.');
      } else if (event.error && event.error !== 'aborted') {
        setErrorMsg(`Voice recognition error (${event.error}). Try again or type below.`);
      }
      setListening(false);
      setMicEnabled(false);
      recognitionRef.current = null;
    };

    rec.onend = () => {
      setListening(false);
      setMicEnabled(false);
      recognitionRef.current = null;
      const toSend = finalTranscript.trim();
      if (toSend) {
        void sendToPrismChat(toSend);
      }
    };

    try {
      rec.start();
    } catch {
      setErrorMsg('Mic blocked. Please allow mic or type.');
      setListening(false);
      setMicEnabled(false);
    }
  }, [sendToPrismChat, stopSpeaking]);

  const handleToggleMic = () => {
    if (listening || micEnabled) {
      stopListening();
    } else {
      startListening();
    }
  };

  const handleToggleSpeaker = () => {
    setSpeakerEnabled((prev) => {
      const next = !prev;
      if (!next) {
        stopSpeaking();
      }
      return next;
    });
  };

  const handleTypedSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = typedInput.trim();
    if (!cleaned || loadingReply) return;
    setTranscript(cleaned);
    setTypedInput('');
    void sendToPrismChat(cleaned);
  };

  return (
    <section
      aria-label="PRISM AI Voice Chat Bot"
      className={`rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#17181c] text-zinc-900 dark:text-zinc-100 p-4 sm:p-5 space-y-4 shadow-lg ${className}`}
    >
      {/* Header & Speaker Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold tracking-tight">PRISM AI Voice Assistant</h2>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Commands: &ldquo;Review my code&rdquo;, &ldquo;Check security&rdquo;, &ldquo;Download report&rdquo;, &ldquo;Stop&rdquo;
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleMic}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
              listening
                ? 'border-rose-500/40 bg-rose-500/12 text-rose-600 dark:text-rose-300'
                : 'border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
            }`}
          >
            {listening ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            <span>{listening ? 'Mic ON' : 'Mic OFF'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleSpeaker}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
              speakerEnabled
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-zinc-200 dark:border-white/[0.12] text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
            }`}
          >
            {speakerEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{speakerEnabled ? 'Speaker ON' : 'Speaker OFF'}</span>
          </button>

          <button
            type="button"
            onClick={stopSpeaking}
            disabled={!speaking}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Stop Speaking</span>
          </button>
        </div>
      </div>

      {/* Big Central Mic Trigger + Wave Animation */}
      <div className="flex flex-col items-center justify-center py-4 gap-3 rounded-xl bg-zinc-50 dark:bg-black/25 border border-zinc-200/70 dark:border-white/[0.06]">
        <button
          type="button"
          onClick={handleToggleMic}
          aria-label={listening ? 'Stop voice listening' : 'Start voice listening'}
          className={`relative w-20 h-20 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
            listening
              ? 'bg-rose-600 text-white shadow-[0_0_28px_rgba(225,29,72,0.55)] animate-pulse scale-105'
              : 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:scale-105 shadow-md'
          }`}
        >
          {loadingReply ? (
            <Loader2 className="w-8 h-8 animate-spin" />
          ) : (
            <Mic className="w-8 h-8" />
          )}
        </button>

        {/* Listening status + live wave animation */}
        <div className="min-h-[24px] flex items-center gap-2 text-xs font-medium">
          {listening ? (
            <>
              <span className="text-rose-600 dark:text-rose-400 font-semibold">Listening...</span>
              <span className="inline-flex items-end gap-1 h-4" aria-hidden="true">
                {WAVE_BAR_DELAYS.map((delay, idx) => (
                  <span
                    key={idx}
                    className="w-1 rounded-full bg-rose-500 animate-bounce"
                    style={{
                      height: idx % 2 === 0 ? '14px' : '9px',
                      animationDelay: delay,
                      animationDuration: '0.75s',
                    }}
                  />
                ))}
              </span>
            </>
          ) : speaking ? (
            <span className="text-emerald-600 dark:text-emerald-400">Speaking response...</span>
          ) : loadingReply ? (
            <span className="text-sky-600 dark:text-sky-400">Asking PRISM AI...</span>
          ) : (
            <span className="text-zinc-500 dark:text-zinc-400">
              Tap the microphone and speak naturally
            </span>
          )}
        </div>
      </div>

      {/* Blocked Mic / Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusNotice && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-700 dark:text-sky-200">
          {statusNotice}
        </div>
      )}

      {/* Live Transcript & AI Spoken Response */}
      {(transcript || replyText) && (
        <div className="space-y-2 text-xs">
          {transcript && (
            <div className="rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03] px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 mb-0.5">
                You said
              </p>
              <p className="text-zinc-800 dark:text-zinc-100">{transcript}</p>
            </div>
          )}
          {replyText && (
            <div className="rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-black/30 px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-sky-500 mb-1">
                PRISM AI Response
              </p>
              <p className="text-zinc-800 dark:text-zinc-100 whitespace-pre-wrap leading-relaxed">
                {replyText}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Fallback Typed Input (always accessible when mic is blocked) */}
      <form onSubmit={handleTypedSubmit} className="flex items-center gap-2">
        <input
          type="text"
          value={typedInput}
          onChange={(e) => setTypedInput(e.target.value)}
          disabled={loadingReply}
          placeholder="Type a question or voice command if mic is blocked..."
          className="flex-1 min-w-0 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#22242a] px-3 py-2 text-xs focus:outline-none focus:border-sky-500"
        />
        <button
          type="submit"
          disabled={loadingReply || !typedInput.trim()}
          aria-label="Send voice bot message"
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Send</span>
        </button>
      </form>
    </section>
  );
};

export default VoiceChatBot;
