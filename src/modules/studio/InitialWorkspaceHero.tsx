import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowUp,
  CheckCircle2,
  Code2,
  FileCode2,
  GitBranch,
  Loader2,
  Mic,
  MicOff,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  collectDroppedFilesFromDataTransfer,
  type UploadNoticeState,
  type UploadProgressState,
  type UploadedFileEntry,
} from './ImportModals';
import { CodeUploadDropzone, ProjectAnalysisPipeline } from './ProjectUploadVisuals';
import { PrismLogoMark } from '../../components/auth/ProviderIcons';
import { VoiceRecordingBar } from '../workspace/VoiceRecordingBar';
import {
  SUPPORTED_SPEECH_LANGUAGES,
  useVoiceSettings,
} from '../workspace/voiceSettings';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

interface InitialWorkspaceHeroProps {
  onImportGitHub: () => void;
  onUploadFiles: (files: FileList | File[] | UploadedFileEntry[]) => void;
  uploadProgress?: UploadProgressState | null;
  uploadNotice?: UploadNoticeState | null;
  onDismissUploadNotice?: () => void;
  onStartDemoReview: (focus?: 'all' | 'security') => void;
  onOpenPasteCode: () => void;
  onOpenVoiceMode: () => void;
  onOpenVoiceSettings: () => void;
  onSubmitPromptOrCode: (text: string, mode: 'ask' | 'review_code') => void;
}

function looksLikeCodeSnippet(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lines = trimmed.split(/\r?\n/);
  if (lines.length >= 3 && /[{};=()<>]|def\s+\w+|class\s+\w+|import\s+|SELECT\s+|#include/i.test(trimmed)) {
    return true;
  }
  return false;
}

export const InitialWorkspaceHero: React.FC<InitialWorkspaceHeroProps> = ({
  onImportGitHub,
  onUploadFiles,
  uploadProgress = null,
  uploadNotice = null,
  onDismissUploadNotice,
  onStartDemoReview,
  onOpenPasteCode,
  onOpenVoiceMode,
  onOpenVoiceSettings,
  onSubmitPromptOrCode,
}) => {
  const [prompt, setPrompt] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);
  const [interimTranscript, setInterimTranscript] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const preDictationPromptRef = useRef<string>('');
  const cancelledDictationRef = useRef<boolean>(false);

  const { settings, recognitionSupported } = useVoiceSettings();

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort?.();
        recognitionRef.current?.stop();
      } catch {
        // ignore unmount cleanup
      }
    };
  }, []);

  const stopDictation = (cancel = false) => {
    cancelledDictationRef.current = cancel;
    try {
      if (cancel && recognitionRef.current?.abort) {
        recognitionRef.current.abort();
      } else {
        recognitionRef.current?.stop();
      }
    } catch {
      // ignore stop errors
    }
    setIsListening(false);
    setInterimTranscript('');
    if (cancel) {
      setPrompt(preDictationPromptRef.current);
    }
  };

  const toggleDictation = () => {
    if (!settings.enabled) {
      setVoiceFeedback('Voice capabilities are disabled in Settings. Enable them to use dictation.');
      return;
    }
    if (!recognitionSupported) {
      setVoiceFeedback('Speech recognition is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    if (isListening) {
      stopDictation(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const RecCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!RecCtor) return;

    setVoiceFeedback(null);
    preDictationPromptRef.current = prompt;
    cancelledDictationRef.current = false;

    const rec = new RecCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = settings.lang || 'en-US';
    let finalCaptured = '';

    rec.onresult = (ev) => {
      if (cancelledDictationRef.current) return;
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        if (res.isFinal) {
          finalCaptured += (finalCaptured ? ' ' : '') + res[0].transcript.trim();
        } else {
          interim += res[0].transcript;
        }
      }
      const combined = [preDictationPromptRef.current.trim(), finalCaptured, interim.trim()]
        .filter(Boolean)
        .join(' ');
      setInterimTranscript(interim.trim() || finalCaptured);
      setPrompt(combined);
    };

    rec.onerror = (ev) => {
      setIsListening(false);
      setInterimTranscript('');
      if (ev.error === 'not-allowed') {
        setVoiceFeedback('Microphone access was denied. Check browser permissions.');
      } else if (ev.error !== 'aborted') {
        setVoiceFeedback(`Speech dictation paused (${ev.error || 'audio error'}).`);
      }
    };

    rec.onend = () => {
      setIsListening(false);
      setInterimTranscript('');
      if (!cancelledDictationRef.current && settings.autoSendDictation && finalCaptured.trim()) {
        const payload = [preDictationPromptRef.current.trim(), finalCaptured.trim()]
          .filter(Boolean)
          .join(' ');
        if (payload) {
          setPrompt('');
          onSubmitPromptOrCode(payload, looksLikeCodeSnippet(payload) ? 'review_code' : 'ask');
        }
      }
    };

    try {
      rec.start();
      recognitionRef.current = rec;
      setIsListening(true);
    } catch {
      setVoiceFeedback('Unable to start microphone capture.');
    }
  };

  const isCodeDetected = looksLikeCodeSnippet(prompt);

  const handleSubmit = (modeOverride?: 'ask' | 'review_code') => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    if (isListening) stopDictation(false);
    const mode = modeOverride || (isCodeDetected ? 'review_code' : 'ask');
    setPrompt('');
    onSubmitPromptOrCode(trimmed, mode);
  };

  const langLabel =
    SUPPORTED_SPEECH_LANGUAGES.find((l) => l.code === settings.lang)?.label || settings.lang;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void collectDroppedFilesFromDataTransfer(e.dataTransfer).then((entries) => {
          if (entries.length > 0) {
            onUploadFiles(entries);
          }
        });
      }}
      className={`flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center px-4 sm:px-6 py-8 transition-colors ${
        dragOver ? 'bg-sky-500/[0.05]' : 'bg-[#fafafa] dark:bg-[#0B0D10]'
      }`}
    >
      <div className="w-full max-w-3xl space-y-7">
        {/* Clean Brand Hero */}
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-sm mx-auto">
            <PrismLogoMark className="w-6 h-6" />
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 dark:text-[#F4F6F8]">
            PRISM AI
          </h1>
          <p className="text-sm sm:text-base font-medium text-zinc-700 dark:text-[#F4F6F8]/90">
            Your intelligent code review and development workspace.
          </p>
          <p className="text-xs sm:text-sm text-zinc-500 dark:text-[#9BA4B0] max-w-xl mx-auto">
            Analyze code. Discover vulnerabilities. Improve performance. Build with confidence.
          </p>
        </div>

        {/* Upload Progress & Real-Stage Pipeline */}
        {uploadProgress?.active && (
          <div className="space-y-3">
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl border border-sky-500/30 bg-sky-500/[0.07] px-3.5 py-2.5 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-sky-700 dark:text-sky-300 font-medium">
                <span className="inline-flex items-center gap-2 min-w-0 truncate">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span className="truncate">{uploadProgress.label}</span>
                </span>
                <span className="tabular-nums shrink-0">{uploadProgress.percent}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-sky-500/20 overflow-hidden">
                <div
                  className="h-full bg-sky-500 transition-all duration-150"
                  style={{ width: `${Math.max(5, Math.min(100, uploadProgress.percent))}%` }}
                />
              </div>
            </div>
            <ProjectAnalysisPipeline
              uploadProgress={uploadProgress}
              fileCount={0}
              analyzing={false}
              report={null}
              analysisError={null}
            />
          </div>
        )}

        {uploadNotice && (
          <div
            role={uploadNotice.tone === 'error' ? 'alert' : 'status'}
            className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start justify-between gap-2 ${
              uploadNotice.tone === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200'
                : uploadNotice.tone === 'warning'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
            }`}
          >
            <div className="flex items-start gap-2 min-w-0">
              {uploadNotice.tone === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold">{uploadNotice.title}</p>
                {uploadNotice.detail && <p className="text-[11px] opacity-90">{uploadNotice.detail}</p>}
              </div>
            </div>
            {onDismissUploadNotice && (
              <button
                type="button"
                onClick={onDismissUploadNotice}
                aria-label="Dismiss notification"
                className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Main Prompt & Code Composer */}
        <div
          className={`rounded-2xl border transition-colors bg-white dark:bg-[#111419] p-3.5 shadow-sm ${
            dragOver
              ? 'border-sky-500 ring-2 ring-sky-500/20'
              : 'border-zinc-200 dark:border-[#272D36] focus-within:border-zinc-400 dark:focus-within:border-zinc-500'
          }`}
        >
          <VoiceRecordingBar
            active={isListening}
            transcript={interimTranscript}
            langLabel={langLabel}
            settings={settings}
            onStop={() => stopDictation(false)}
            onCancel={() => stopDictation(true)}
            onOpenSettings={onOpenVoiceSettings}
          />

          <textarea
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Ask PRISM AI anything, paste your code, or describe what you want to analyze..."
            aria-label="PRISM AI workspace prompt and code input"
            className="w-full bg-transparent text-sm text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#9BA4B0]/70 resize-none focus:outline-none leading-relaxed font-body"
          />

          {isCodeDetected && (
            <div className="mt-2 px-3 py-2 rounded-xl border border-sky-500/25 bg-sky-500/[0.06] flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-sky-700 dark:text-sky-300">
                Code snippet detected. Launch it directly into the Code Workspace for multi-agent review or ask in chat.
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSubmit('ask')}
                  className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-[#272D36] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
                >
                  Ask Assistant
                </button>
                <button
                  type="button"
                  onClick={() => handleSubmit('review_code')}
                  className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium cursor-pointer"
                >
                  Load & Run Review
                </button>
              </div>
            </div>
          )}

          {voiceFeedback && (
            <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">{voiceFeedback}</p>
          )}

          <div className="mt-3 pt-2.5 border-t border-zinc-200/75 dark:border-[#272D36] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) onUploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={zipInputRef}
                type="file"
                multiple
                accept=".zip,application/zip,application/x-zip-compressed"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) onUploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Upload source code files"
                aria-label="Upload source code files"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Files</span>
              </button>

              <button
                type="button"
                onClick={() => zipInputRef.current?.click()}
                title="Upload project ZIP archive"
                aria-label="Upload project ZIP archive"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>ZIP</span>
              </button>

              <button
                type="button"
                onClick={onImportGitHub}
                title="Import GitHub repository or Pull Request"
                aria-label="Import GitHub repository"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>GitHub</span>
              </button>

              <button
                type="button"
                onClick={onOpenPasteCode}
                title="Open structured code paste dialog"
                aria-label="Paste named source file"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>New File</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleDictation}
                title={isListening ? 'Stop voice dictation' : 'Start voice dictation'}
                aria-label={isListening ? 'Stop voice dictation' : 'Start voice dictation'}
                className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                  isListening
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-500'
                    : 'border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22]'
                }`}
              >
                {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={onOpenVoiceMode}
                title="Open live hands-free Voice Assistant"
                aria-label="Open live Voice Assistant"
                className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              >
                Voice Mode
              </button>

              <button
                type="button"
                onClick={onOpenVoiceSettings}
                title="Voice settings"
                aria-label="Voice settings"
                className="p-2 rounded-lg border border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => handleSubmit()}
                disabled={!prompt.trim()}
                title="Send to PRISM AI"
                aria-label="Send to PRISM AI"
                className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] hover:opacity-90 disabled:opacity-35 transition-opacity cursor-pointer"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Glassmorphic Code Dropzone */}
        <CodeUploadDropzone
          onDropFiles={onUploadFiles}
          onBrowseFiles={() => fileInputRef.current?.click()}
          onBrowseZip={() => zipInputRef.current?.click()}
          uploading={Boolean(uploadProgress?.active)}
        />

        {/* 4 Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={onImportGitHub}
            className="text-left p-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:border-zinc-400 dark:hover:border-sky-500/40 hover:bg-zinc-50 dark:hover:bg-[#171B22] transition-all cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] flex items-center justify-center mb-3">
              <GitBranch className="w-4 h-4 text-sky-500" />
            </div>
            <h2 className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
              Import Repository
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] mt-1 leading-relaxed">
              Connect GitHub to browse public & private repositories, choose a branch, and import the full project.
            </p>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="text-left p-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:border-zinc-400 dark:hover:border-indigo-500/40 hover:bg-zinc-50 dark:hover:bg-[#171B22] transition-all cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] flex items-center justify-center mb-3">
              <Upload className="w-4 h-4 text-indigo-400" />
            </div>
            <h2 className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
              Upload Code
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] mt-1 leading-relaxed">
              Drop files or select source files and ZIP archives (C, C++, Java, Python, JS/TS, Go, Rust).
            </p>
          </button>

          <button
            type="button"
            onClick={() => onStartDemoReview('all')}
            className="text-left p-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:border-zinc-400 dark:hover:border-emerald-500/40 hover:bg-zinc-50 dark:hover:bg-[#171B22] transition-all cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] flex items-center justify-center mb-3">
              <Play className="w-4 h-4 text-emerald-400" />
            </div>
            <h2 className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
              Start Code Review
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] mt-1 leading-relaxed">
              Launch an interactive sample project through Coordinator, Performance, and Quality agents.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onStartDemoReview('security')}
            className="text-left p-4 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:border-zinc-400 dark:hover:border-rose-500/40 hover:bg-zinc-50 dark:hover:bg-[#171B22] transition-all cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] flex items-center justify-center mb-3">
              <ShieldCheck className="w-4 h-4 text-rose-400" />
            </div>
            <h2 className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
              Security Analysis
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] mt-1 leading-relaxed">
              Inspect SQL injection, secret exposure, XSS, and live OSV.dev dependency vulnerabilities.
            </p>
          </button>
        </div>

        <div className="flex items-center justify-center gap-2 text-[11px] text-zinc-400 dark:text-[#9BA4B0]">
          <Code2 className="w-3.5 h-3.5" />
          <span>Tip: Drag and drop code files or a .zip archive anywhere on this workspace to open the IDE.</span>
        </div>
      </div>
    </div>
  );
};
