import { formatByteCount } from './uploadConfig';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowUp,
  AudioLines,
  CheckCircle2,
  FileCode2,
  FolderUp,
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
import type { AuthUser } from '../../types/contracts';
import {
  collectDroppedFilesFromDataTransfer,
  type UploadNoticeState,
  type UploadProgressState,
  type UploadedFileEntry,
} from './ImportModals';
import { ProjectAnalysisPipeline } from './ProjectUploadVisuals';
import { VoiceRecordingBar } from '../workspace/VoiceRecordingBar';
import {
  SUPPORTED_SPEECH_LANGUAGES,
  useVoiceSettings,
} from '../workspace/voiceSettings';
import {
  emitConstellationEvent,
  getElementCenterCoords,
} from '../constellation/constellationBus';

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

interface DroppedPreviewChip {
  name: string;
  size: number;
}

interface InitialWorkspaceHeroProps {
  user?: AuthUser | null;
  isProcessingUpload?: boolean;
  processingStatusLabel?: string | null;
  onImportGitHub: () => void;
  onUploadFiles: (files: FileList | File[] | UploadedFileEntry[]) => void;
  uploadProgress?: UploadProgressState | null;
  onCancelUpload?: () => void;
  uploadNotice?: UploadNoticeState | null;
  onDismissUploadNotice?: () => void;
  onStartDemoReview: (focus?: 'all' | 'security') => void;
  onOpenPasteCode: () => void;
  onOpenVoiceMode: () => void;
  onOpenVoiceSettings: () => void;
  onSubmitPromptOrCode: (text: string, mode: 'ask' | 'review_code') => void;
}

function getLocalTimeGreeting(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 21) return 'Good evening';
  return 'Welcome back';
}

function extractSafeGoogleDisplayName(user?: AuthUser | null): string | null {
  if (!user) return null;
  if (user.isGuest === true) return null;
  if (Array.isArray(user.providers) && user.providers.includes('guest')) return null;
  const raw = typeof user.name === 'string' ? user.name.trim() : '';
  if (!raw || raw.includes('@')) return null;
  const lower = raw.toLowerCase();
  if (lower === 'guest' || lower === 'guest user' || lower === 'prism user') {
    return null;
  }
  const firstToken = raw.split(/\s+/)[0]?.trim() || raw;
  return firstToken.slice(0, 40);
}

function looksLikeCodeSnippet(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lines = trimmed.split(/\r?\n/);
  if (
    lines.length >= 3 &&
    /[{};=()<>]|def\s+\w+|class\s+\w+|import\s+|SELECT\s+|#include/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function formatCompactBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const InitialWorkspaceHero: React.FC<InitialWorkspaceHeroProps> = ({
  user = null,
  isProcessingUpload = false,
  processingStatusLabel = null,
  onImportGitHub,
  onUploadFiles,
  uploadProgress = null,
  onCancelUpload,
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
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [droppedChips, setDroppedChips] = useState<DroppedPreviewChip[]>([]);
  const [isListening, setIsListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [logoImgFailed, setLogoImgFailed] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const preDictationPromptRef = useRef<string>('');
  const cancelledDictationRef = useRef<boolean>(false);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const lastTypingEmitRef = useRef<number>(0);

  const { settings, recognitionSupported } = useVoiceSettings();

  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  const greetingContent = useMemo(() => {
    const isGuest =
      !user ||
      user.isGuest === true ||
      (Array.isArray(user.providers) && user.providers.includes('guest'));
    if (isGuest) {
      return {
        heading: 'Welcome to PRISM AI.',
        primarySub: 'Your intelligent code review and development workspace.',
        secondarySub:
          'Analyze code. Discover vulnerabilities. Improve performance. Build with confidence.',
      };
    }

    const displayName = extractSafeGoogleDisplayName(user);
    const timeGreeting = getLocalTimeGreeting(new Date().getHours());
    if (displayName) {
      return {
        heading: `${timeGreeting}, ${displayName}!`,
        primarySub: 'Welcome back to PRISM AI.',
        secondarySub: 'What are we building today?',
      };
    }
    return {
      heading: 'Welcome back to PRISM AI.',
      primarySub: 'What are we building today?',
      secondarySub:
        'Analyze code. Discover vulnerabilities. Improve performance. Build with confidence.',
    };
  }, [user]);

  const logoRotating = Boolean(isProcessingUpload || uploadProgress?.active);
  const activeLogoStatus =
    processingStatusLabel ||
    (uploadProgress?.active ? uploadProgress.label : null);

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

  useEffect(() => {
    if (!uploadProgress?.active && droppedChips.length > 0) {
      const timer = window.setTimeout(() => setDroppedChips([]), 900);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [droppedChips.length, uploadProgress?.active]);

  const dispatchUploadedFiles = (files: FileList | File[] | UploadedFileEntry[]) => {
    const preview: DroppedPreviewChip[] = [];
    if ('length' in files) {
      for (let i = 0; i < Math.min(files.length, 6); i += 1) {
        const item = files[i] as File | UploadedFileEntry;
        if (item && 'file' in item) {
          preview.push({ name: item.relativePath || item.file.name, size: item.file.size });
        } else if (item && 'name' in item) {
          preview.push({ name: item.name, size: item.size });
        }
      }
    }
    if (preview.length > 0) {
      setDroppedChips(preview);
      const hasZip = preview.some((p) => p.name.toLowerCase().endsWith('.zip'));
      const hasFolder = preview.some((p) => p.name.includes('/'));
      emitConstellationEvent({
        type: 'upload_reaction',
        ...getElementCenterCoords(composerRef.current),
        kind: hasZip ? 'zip' : hasFolder ? 'folder' : 'file',
      });
    }
    onUploadFiles(files);
  };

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
    emitConstellationEvent({
      type: 'send_message',
      ...getElementCenterCoords(composerRef.current),
    });
    const mode = modeOverride || (isCodeDetected ? 'review_code' : 'ask');
    setPrompt('');
    onSubmitPromptOrCode(trimmed, mode);
  };

  const langLabel =
    SUPPORTED_SPEECH_LANGUAGES.find((l) => l.code === settings.lang)?.label || settings.lang;

  const isDropActive = dragOver || composerDragOver;

  const quickShortcuts: Array<{
    id: string;
    label: string;
    hint: string;
    onClick: () => void;
    Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    accentClass: string;
    glowClass: string;
  }> = [
    {
      id: 'import-repo',
      label: 'Import Repository',
      hint: 'Browse GitHub & branches',
      onClick: onImportGitHub,
      Icon: GitBranch,
      accentClass: 'text-sky-600 dark:text-sky-400',
      glowClass: 'hover:border-sky-400/50 dark:hover:border-sky-400/40 hover:shadow-[0_10px_28px_-14px_rgba(56,189,248,0.45)]',
    },
    {
      id: 'upload-project',
      label: 'Upload Project',
      hint: 'Source files or ZIP',
      onClick: () => fileInputRef.current?.click(),
      Icon: Upload,
      accentClass: 'text-indigo-600 dark:text-indigo-400',
      glowClass: 'hover:border-indigo-400/50 dark:hover:border-indigo-400/40 hover:shadow-[0_10px_28px_-14px_rgba(99,102,241,0.45)]',
    },
    {
      id: 'start-review',
      label: 'Start Code Review',
      hint: 'Multi-agent analysis',
      onClick: () => onStartDemoReview('all'),
      Icon: Play,
      accentClass: 'text-cyan-600 dark:text-cyan-400',
      glowClass: 'hover:border-cyan-400/50 dark:hover:border-cyan-400/40 hover:shadow-[0_10px_28px_-14px_rgba(34,211,238,0.4)]',
    },
    {
      id: 'security-analysis',
      label: 'Security Analysis',
      hint: 'Secrets, SQLi & OSV',
      onClick: () => onStartDemoReview('security'),
      Icon: ShieldCheck,
      accentClass: 'text-violet-600 dark:text-violet-400',
      glowClass: 'hover:border-violet-400/50 dark:hover:border-violet-400/40 hover:shadow-[0_10px_28px_-14px_rgba(167,139,250,0.45)]',
    },
  ];

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        setComposerDragOver(false);
        void collectDroppedFilesFromDataTransfer(e.dataTransfer).then((entries) => {
          if (entries.length > 0) {
            dispatchUploadedFiles(entries);
          }
        });
      }}
      className="relative flex-1 min-h-0 flex flex-col overflow-hidden bg-transparent"
    >

      {/* Scrollable Centered Studio Landing Canvas */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <div className="w-full max-w-[780px] space-y-6 sm:space-y-7">
          {/* PRISM AI Centered Hero with Official Logo & Personalized Greeting */}
          <header className="relative text-center space-y-3 prism-hero-enter">
            {/* Soft Ambient Blue-Violet Glow Behind Heading */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-8 -translate-x-1/2 w-[300px] sm:w-[440px] h-28 rounded-full blur-3xl opacity-35 dark:opacity-70"
              style={{
                background:
                  'radial-gradient(circle, rgba(99, 102, 241, 0.36) 0%, rgba(56, 189, 248, 0.22) 48%, transparent 76%)',
              }}
            />

            {/* Official PRISM AI Logo directly above heading */}
            <div className="relative flex flex-col items-center justify-center gap-2 pb-1">
              <div className="relative flex items-center justify-center w-14 h-14 sm:w-16 sm:h-16">
                <div
                  aria-hidden="true"
                  className={`prism-hero-logo-glow pointer-events-none absolute -inset-3 rounded-full blur-xl ${
                    logoRotating
                      ? 'prism-hero-logo-glow--active opacity-90'
                      : 'prism-hero-logo-glow--idle opacity-45 dark:opacity-65'
                  }`}
                  style={{
                    background: logoRotating
                      ? 'radial-gradient(circle, rgba(56, 189, 248, 0.52) 0%, rgba(168, 85, 247, 0.44) 48%, rgba(244, 63, 94, 0.22) 72%, transparent 82%)'
                      : 'radial-gradient(circle, rgba(99, 102, 241, 0.4) 0%, rgba(56, 189, 248, 0.2) 55%, transparent 78%)',
                  }}
                />
                {logoImgFailed ? (
                  <div
                    className={`prism-hero-logo-img relative w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-[#070910] border border-white/15 shadow-xl flex items-center justify-center text-white font-display font-bold text-lg ${
                      logoRotating ? 'prism-hero-logo-img--spinning' : ''
                    }`}
                    aria-label="PRISM AI Logo"
                  >
                    P
                  </div>
                ) : (
                  <img
                    src="/assets/aistudio/image_3916696a.png"
                    alt="PRISM AI"
                    referrerPolicy="no-referrer"
                    onError={() => setLogoImgFailed(true)}
                    data-testid="prism-hero-logo"
                    data-spinning={logoRotating ? 'true' : 'false'}
                    className={`prism-hero-logo-img relative w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-cover shadow-[0_10px_32px_-8px_rgba(0,0,0,0.65)] ring-1 ring-white/15 select-none ${
                      logoRotating ? 'prism-hero-logo-img--spinning' : ''
                    }`}
                  />
                )}
              </div>

              {logoRotating && activeLogoStatus && (
                <p
                  role="status"
                  aria-live="polite"
                  data-testid="prism-logo-status-label"
                  className="text-[11.5px] font-medium text-sky-600 dark:text-sky-300 tracking-wide truncate max-w-xs"
                >
                  {activeLogoStatus}
                </p>
              )}
            </div>

            <div key={greetingContent.heading} className="prism-greeting-reveal space-y-2">
              <h1
                data-testid="prism-hero-greeting"
                className="relative font-display text-3xl sm:text-4xl lg:text-[2.65rem] font-semibold tracking-tight leading-[1.14] prism-hero-title-shimmer"
                style={{ textWrap: 'balance' }}
              >
                {greetingContent.heading}
              </h1>
              <p className="relative text-sm sm:text-base font-medium text-zinc-800 dark:text-[#E6ECF5] max-w-xl mx-auto">
                {greetingContent.primarySub}
              </p>
              <p className="relative text-xs sm:text-[13.5px] text-zinc-500 dark:text-[#9BA4B0] max-w-xl mx-auto leading-relaxed">
                {greetingContent.secondarySub}
              </p>
            </div>
          </header>

          {/* Real Upload Progress & Pipeline Status */}
          {uploadProgress?.active && (
            <div className="space-y-3">
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl border border-sky-500/30 bg-sky-500/[0.08] backdrop-blur-md px-3.5 py-2.5 text-xs space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-sky-700 dark:text-sky-300 font-medium">
                  <span className="inline-flex items-center gap-2 min-w-0 truncate">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{uploadProgress.label}</span>
                  </span>
                  <div className="flex items-center gap-2 font-mono-dev text-[11px] tabular-nums shrink-0">
                    <span>{uploadProgress.processed}/{uploadProgress.total} files</span>
                    {typeof uploadProgress.uploadedBytes === 'number' && uploadProgress.uploadedBytes > 0 && (
                      <span>{formatByteCount(uploadProgress.uploadedBytes)}</span>
                    )}
                    {typeof uploadProgress.extractedBytes === 'number' && uploadProgress.extractedBytes > 0 && (
                      <span>(Decompressed {formatByteCount(uploadProgress.extractedBytes)})</span>
                    )}
                    <span>{uploadProgress.percent}%</span>
                    {onCancelUpload && (
                      <button
                        type="button"
                        onClick={onCancelUpload}
                        className="px-2 py-0.5 rounded border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 font-sans text-[10.5px] font-medium cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-sky-500/20 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-sky-400 via-indigo-400 to-violet-400 transition-all duration-150"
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

          {/* Upload / Validation Notice */}
          {uploadNotice && (
            <div
              role={uploadNotice.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-xl border backdrop-blur-md px-3.5 py-2.5 text-xs flex items-start justify-between gap-2 ${
                uploadNotice.tone === 'error'
                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-200'
                  : uploadNotice.tone === 'warning'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                {uploadNotice.tone === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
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
                  <X className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>
          )}

          {/* Central Glassmorphic AI Composer with Integrated Drag-and-Drop & Upload Controls */}
          <div
            ref={composerRef}
            data-testid="studio-main-composer"
            data-drag-over={isDropActive ? 'true' : 'false'}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!composerDragOver) setComposerDragOver(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (e.currentTarget.contains(e.relatedTarget as Node)) return;
              setComposerDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragOver(false);
              setComposerDragOver(false);
              void collectDroppedFilesFromDataTransfer(e.dataTransfer).then((entries) => {
                if (entries.length > 0) {
                  dispatchUploadedFiles(entries);
                }
              });
            }}
            className={`prism-studio-composer prism-composer-enter rounded-2xl border backdrop-blur-xl p-4 sm:p-5 ${
              isDropActive
                ? 'border-indigo-400/70 bg-sky-50/90 dark:bg-[#111728]/88 shadow-[0_0_44px_-12px_rgba(99,102,241,0.55)]'
                : 'border-zinc-200/85 dark:border-white/[0.11] bg-white/82 dark:bg-[#0c101b]/72 hover:border-zinc-300 dark:hover:border-white/[0.18] focus-within:bg-white/95 dark:focus-within:bg-[#0e1322]/84 shadow-[0_24px_64px_-24px_rgba(15,23,42,0.16)] dark:shadow-[0_28px_84px_-24px_rgba(0,0,0,0.88),0_0_42px_-20px_rgba(99,102,241,0.22)] focus-within:shadow-[0_24px_72px_-20px_rgba(79,70,229,0.22)] dark:focus-within:shadow-[0_32px_92px_-20px_rgba(0,0,0,0.92),0_0_50px_-16px_rgba(99,102,241,0.34)]'
            }`}
          >
            {/* Prominent Drop Zone Header */}
            <div
              data-testid="drop-project-zone"
              className={`mb-3 rounded-xl border border-dashed px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition-all ${
                isDropActive
                  ? 'border-cyan-400/80 bg-cyan-500/12 text-cyan-800 dark:text-cyan-100'
                  : 'border-zinc-300/85 dark:border-white/[0.12] bg-zinc-50/75 dark:bg-white/[0.02] text-zinc-600 dark:text-[#9BA4B0]'
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Upload className="w-4 h-4 text-cyan-500 dark:text-cyan-400 shrink-0" strokeWidth={1.75} />
                <span className="min-w-0">
                  <strong className="font-semibold tracking-wide text-zinc-900 dark:text-[#F4F6F8]">
                    DROP YOUR PROJECT HERE
                  </strong>{' '}
                  <span className="hidden sm:inline">
                    — Upload a ZIP archive or drag an entire project folder.
                  </span>
                </span>
              </span>
            </div>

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
              onChange={(e) => {
                setPrompt(e.target.value);
                const now = performance.now();
                if (now - lastTypingEmitRef.current > 140) {
                  lastTypingEmitRef.current = now;
                  emitConstellationEvent({
                    type: 'typing',
                    ...getElementCenterCoords(composerRef.current),
                  });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder="Ask PRISM AI anything, paste your code, or describe what you want to analyze..."
              aria-label="PRISM AI workspace prompt and code input"
              className="w-full bg-transparent text-sm sm:text-[14.5px] text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#9BA4B0]/65 resize-none focus:outline-none leading-relaxed font-body"
            />

            {/* Compact Dropped/Selected File Chips While Processing */}
            {droppedChips.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {droppedChips.map((chip, idx) => (
                  <span
                    key={`${chip.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-zinc-100/80 dark:bg-white/[0.04] text-[11px] text-zinc-700 dark:text-zinc-300 max-w-[220px]"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{chip.name}</span>
                    <span className="text-[10px] text-zinc-400 dark:text-[#9BA4B0] tabular-nums shrink-0">
                      {formatCompactBytes(chip.size)}
                    </span>
                  </span>
                ))}
              </div>
            )}

            {isCodeDetected && (
              <div className="mt-2.5 px-3 py-2 rounded-xl border border-sky-500/25 bg-sky-500/[0.07] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-sky-700 dark:text-sky-300">
                  Code snippet detected. Launch it directly into the Code Workspace for multi-agent review or ask in chat.
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleSubmit('ask')}
                    className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-[#272D36] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#171B22] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Ask Assistant
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSubmit('review_code')}
                    className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Load &amp; Run Review
                  </button>
                </div>
              </div>
            )}

            {voiceFeedback && (
              <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">{voiceFeedback}</p>
            )}

            {/* Integrated Upload & Voice / Submit Action Bar */}
            <div className="mt-3.5 pt-3 border-t border-zinc-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) dispatchUploadedFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) dispatchUploadedFiles(e.target.files);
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
                    if (e.target.files?.length) dispatchUploadedFiles(e.target.files);
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Upload source code files"
                  aria-label="Upload source code files"
                  className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" strokeWidth={1.75} />
                  <span>Upload Files</span>
                </button>

                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  title="Upload project folder"
                  aria-label="Upload project folder"
                  className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FolderUp className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" strokeWidth={1.75} />
                  <span>Upload Folder</span>
                </button>

                <button
                  type="button"
                  onClick={() => zipInputRef.current?.click()}
                  title="Upload project ZIP archive"
                  aria-label="Upload project ZIP archive"
                  className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Archive className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" strokeWidth={1.75} />
                  <span>Upload ZIP</span>
                </button>

                <button
                  type="button"
                  onClick={onImportGitHub}
                  title="Import GitHub repository or Pull Request"
                  aria-label="Import GitHub repository"
                  className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <GitBranch className="w-3.5 h-3.5 text-cyan-500 dark:text-cyan-400" strokeWidth={1.75} />
                  <span>Import GitHub Repository</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenPasteCode}
                  title="Create or paste a new source file"
                  aria-label="New File"
                  className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileCode2 className="w-3.5 h-3.5 text-violet-500 dark:text-violet-400" strokeWidth={1.75} />
                  <span>New File</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 ml-auto">
                <button
                  type="button"
                  onClick={toggleDictation}
                  title={isListening ? 'Stop voice dictation' : 'Start voice dictation'}
                  aria-label={isListening ? 'Stop voice dictation' : 'Start voice dictation'}
                  className={`prism-workspace-btn inline-flex items-center justify-center w-[34px] h-[34px] rounded-lg border cursor-pointer ${
                    isListening
                      ? 'border-rose-500/45 bg-rose-500/15 text-rose-500'
                      : 'border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {isListening ? (
                    <MicOff className="w-4 h-4" strokeWidth={1.75} />
                  ) : (
                    <Mic className="w-4 h-4" strokeWidth={1.75} />
                  )}
                </button>

                <button
                  type="button"
                  onClick={onOpenVoiceMode}
                  title="Open live hands-free Voice Assistant"
                  aria-label="Voice Mode"
                  className="prism-workspace-btn inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <AudioLines className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" strokeWidth={1.75} />
                  <span>Voice Mode</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenVoiceSettings}
                  title="Voice settings"
                  aria-label="Voice settings"
                  className="prism-workspace-btn inline-flex items-center justify-center w-[34px] h-[34px] rounded-lg border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmit()}
                  disabled={!prompt.trim()}
                  title="Send to PRISM AI"
                  aria-label="Send to PRISM AI"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-zinc-950 dark:bg-gradient-to-br dark:from-indigo-400 dark:via-sky-300 dark:to-violet-300 text-white dark:text-[#05060a] shadow-sm hover:opacity-95 active:scale-95 disabled:opacity-30 disabled:active:scale-100 transition-all duration-150 cursor-pointer shrink-0"
                >
                  <ArrowUp className="w-4 h-4" strokeWidth={2} />
                </button>
              </div>
            </div>
          </div>

          {/* Compact Quick-Action Shortcuts */}
          <div
            aria-label="Quick actions"
            className="prism-shortcuts-enter grid grid-cols-2 lg:grid-cols-4 gap-2.5"
          >
            {quickShortcuts.map(({ id, label, hint, onClick, Icon, accentClass, glowClass }) => (
              <button
                key={id}
                type="button"
                onClick={onClick}
                className={`prism-quick-shortcut text-left px-3.5 py-2.5 rounded-xl border border-zinc-200/85 dark:border-white/[0.08] bg-white/80 dark:bg-[#0d1018]/75 backdrop-blur-md hover:bg-white dark:hover:bg-[#131726]/90 ${glowClass} cursor-pointer group`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-7 h-7 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.04] flex items-center justify-center shrink-0">
                    <Icon className={`w-3.5 h-3.5 ${accentClass}`} strokeWidth={1.75} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8] truncate">
                      {label}
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] truncate">
                      {hint}
                    </p>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {/* Subtle Drag & Drop Hint */}
          <p className="text-center text-[11px] text-zinc-500 dark:text-[#9BA4B0]/80">
            Drag and drop source files, project folders, or a .zip archive directly onto the composer to open PRISM AI Studio.
          </p>
        </div>
      </div>
    </div>
  );
};
