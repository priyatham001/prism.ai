import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  FileArchive,
  FileCode2,
  FilePlus2,
  FileUp,
  FolderUp,
  Github,
  Loader2,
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
import {
  emitConstellationEvent,
  getElementCenterCoords,
} from '../constellation/constellationBus';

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
  uploadNotice?: UploadNoticeState | null;
  onDismissUploadNotice?: () => void;
  onOpenPasteCode: () => void;
  onSubmitPromptOrCode: (text: string, mode: 'ask' | 'review_code') => void;
}

function getLocalTimeGreeting(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 21) return 'Good evening';
  return 'Welcome back';
}

function extractSafeDisplayName(user?: AuthUser | null): string | null {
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
  uploadNotice = null,
  onDismissUploadNotice,
  onOpenPasteCode,
  onSubmitPromptOrCode,
}) => {
  const [prompt, setPrompt] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [droppedChips, setDroppedChips] = useState<DroppedPreviewChip[]>([]);
  const [logoImgFailed, setLogoImgFailed] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const lastTypingEmitRef = useRef<number>(0);

  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  // Auto-expand textarea cleanly up to 220px without overlapping UI
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(84, Math.min(el.scrollHeight, 220))}px`;
  }, [prompt]);

  const greetingContent = useMemo(() => {
    const isGuest =
      !user ||
      user.isGuest === true ||
      (Array.isArray(user.providers) && user.providers.includes('guest'));
    if (isGuest) {
      return {
        heading: 'Welcome to PRISM AI',
        primarySub: 'Your intelligent code review and development workspace.',
      };
    }

    const displayName = extractSafeDisplayName(user);
    const timeGreeting = getLocalTimeGreeting(new Date().getHours());
    if (displayName) {
      return {
        heading: `${timeGreeting}, ${displayName}!`,
        primarySub: 'Welcome back to PRISM AI',
      };
    }
    return {
      heading: 'Welcome back to PRISM AI',
      primarySub: 'Your intelligent code review and development workspace.',
    };
  }, [user]);

  const logoRotating = Boolean(isProcessingUpload || uploadProgress?.active);
  const activeLogoStatus =
    processingStatusLabel ||
    (uploadProgress?.active ? uploadProgress.label : null);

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

  const isCodeDetected = looksLikeCodeSnippet(prompt);
  const hasPromptText = prompt.trim().length > 0;

  const handleSubmit = (modeOverride?: 'ask' | 'review_code') => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    emitConstellationEvent({
      type: 'send_message',
      ...getElementCenterCoords(composerRef.current),
    });
    const mode = modeOverride || (isCodeDetected ? 'review_code' : 'ask');
    setPrompt('');
    onSubmitPromptOrCode(trimmed, mode);
  };

  const isDropActive = dragOver || composerDragOver;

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
      {/* Centered Spacious Welcome Canvas */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <div className="w-full max-w-[760px] space-y-7 sm:space-y-8 -mt-4 sm:-mt-6">
          {/* PRISM AI Logo & Personalized Greeting */}
          <header className="relative text-center space-y-3 prism-hero-enter">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 w-[300px] sm:w-[440px] h-28 rounded-full blur-3xl opacity-35 dark:opacity-70"
              style={{
                background:
                  'radial-gradient(circle, rgba(53, 207, 255, 0.28) 0%, rgba(167, 139, 250, 0.26) 52%, transparent 76%)',
              }}
            />

            <div className="relative flex flex-col items-center justify-center gap-2 pb-0.5">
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
                      ? 'radial-gradient(circle, rgba(53, 207, 255, 0.52) 0%, rgba(167, 139, 250, 0.44) 48%, rgba(255, 100, 124, 0.22) 72%, transparent 82%)'
                      : 'radial-gradient(circle, rgba(99, 102, 241, 0.4) 0%, rgba(53, 207, 255, 0.22) 55%, transparent 78%)',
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
                  className="text-[11.5px] font-medium text-sky-600 dark:text-[#35CFFF] tracking-wide truncate max-w-xs"
                >
                  {activeLogoStatus}
                </p>
              )}
            </div>

            <div key={greetingContent.heading} className="prism-greeting-reveal space-y-1.5">
              <h1
                data-testid="prism-hero-greeting"
                className="relative font-display text-3xl sm:text-4xl lg:text-[2.6rem] font-semibold tracking-tight leading-[1.15] prism-hero-title-shimmer"
                style={{ textWrap: 'balance' }}
              >
                {greetingContent.heading}
              </h1>
              <p className="relative text-sm sm:text-[15px] font-medium text-zinc-600 dark:text-[#A8B1C7] max-w-lg mx-auto">
                {greetingContent.primarySub}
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
                <div className="flex items-center justify-between gap-2 text-sky-700 dark:text-[#35CFFF] font-medium">
                  <span className="inline-flex items-center gap-2 min-w-0 truncate">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{uploadProgress.label}</span>
                  </span>
                  <span className="tabular-nums shrink-0">{uploadProgress.percent}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-sky-500/20 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-[#35CFFF] via-indigo-400 to-[#A78BFA] transition-all duration-150"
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

          {/* Main Glassmorphic AI Composer */}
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
            className={`prism-studio-composer prism-composer-enter rounded-2xl border backdrop-blur-2xl px-4 pt-4 pb-3.5 sm:px-5 sm:pt-5 sm:pb-4 ${
              isDropActive
                ? 'border-[#35CFFF]/70 bg-sky-50/92 dark:bg-[#101627]/90 shadow-[0_0_48px_-10px_rgba(53,207,255,0.45)]'
                : 'border-zinc-200/90 dark:border-white/[0.1] bg-white/85 dark:bg-[#0c111d]/76 hover:border-zinc-300 dark:hover:border-white/[0.17] focus-within:bg-white/95 dark:focus-within:bg-[#0e1424]/86 shadow-[0_22px_60px_-24px_rgba(15,23,42,0.16)] dark:shadow-[0_28px_84px_-24px_rgba(0,0,0,0.88),0_0_38px_-18px_rgba(167,139,250,0.22)] focus-within:border-sky-400/50 dark:focus-within:border-[#35CFFF]/45 focus-within:shadow-[0_24px_72px_-20px_rgba(56,189,248,0.2)] dark:focus-within:shadow-[0_32px_92px_-20px_rgba(0,0,0,0.92),0_0_48px_-14px_rgba(53,207,255,0.3)]'
            }`}
          >
            {/* Inline Drop Indicator Overlay */}
            {isDropActive && (
              <div className="mb-3 rounded-xl border border-dashed border-[#35CFFF]/60 bg-sky-500/[0.09] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-sky-700 dark:text-[#35CFFF] transition-all">
                <span className="inline-flex items-center gap-2 font-medium">
                  <Upload className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span>Drop source files, folders, or .zip archives to open in PRISM AI Studio</span>
                </span>
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={3}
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
              className="w-full min-h-[84px] max-h-[220px] overflow-y-auto bg-transparent text-[15px] text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#A8B1C7]/60 resize-none focus:outline-none leading-relaxed font-body"
            />

            {/* Dropped/Selected File Chips While Processing */}
            {droppedChips.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {droppedChips.map((chip, idx) => (
                  <span
                    key={`${chip.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-zinc-100/80 dark:bg-white/[0.04] text-[11px] text-zinc-700 dark:text-zinc-300 max-w-[220px]"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-sky-500 dark:text-[#35CFFF] shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{chip.name}</span>
                    <span className="text-[10px] text-zinc-400 dark:text-[#A8B1C7] tabular-nums shrink-0">
                      {formatCompactBytes(chip.size)}
                    </span>
                  </span>
                ))}
              </div>
            )}

            {/* Smart Code Snippet Action Helper */}
            {isCodeDetected && (
              <div className="mt-2.5 px-3 py-2 rounded-xl border border-sky-500/25 bg-sky-500/[0.07] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11.5px] font-medium text-sky-700 dark:text-[#35CFFF]">
                  Code snippet detected. Run multi-agent review or ask directly in chat.
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleSubmit('ask')}
                    className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-white/[0.14] text-[11px] font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Ask in Chat
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSubmit('review_code')}
                    className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Load &amp; Review Code
                  </button>
                </div>
              </div>
            )}

            {/* Clean Attachment Controls + Send Action */}
            <div className="mt-3 pt-3 border-t border-zinc-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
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
                  aria-label="Upload Files"
                  className="prism-workspace-btn group inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50/85 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#A8B1C7] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-sky-400/40 dark:hover:border-[#35CFFF]/35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileUp className="w-4 h-4 text-zinc-500 dark:text-[#A8B1C7] group-hover:text-sky-600 dark:group-hover:text-[#35CFFF] transition-colors" strokeWidth={1.75} />
                  <span>Upload Files</span>
                </button>

                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  title="Upload project folder"
                  aria-label="Folder"
                  className="prism-workspace-btn group inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50/85 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#A8B1C7] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-sky-400/40 dark:hover:border-[#35CFFF]/35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FolderUp className="w-4 h-4 text-zinc-500 dark:text-[#A8B1C7] group-hover:text-sky-600 dark:group-hover:text-[#35CFFF] transition-colors" strokeWidth={1.75} />
                  <span>Folder</span>
                </button>

                <button
                  type="button"
                  onClick={() => zipInputRef.current?.click()}
                  title="Upload project ZIP archive"
                  aria-label="ZIP"
                  className="prism-workspace-btn group inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50/85 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#A8B1C7] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-sky-400/40 dark:hover:border-[#35CFFF]/35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileArchive className="w-4 h-4 text-zinc-500 dark:text-[#A8B1C7] group-hover:text-sky-600 dark:group-hover:text-[#35CFFF] transition-colors" strokeWidth={1.75} />
                  <span>ZIP</span>
                </button>

                <button
                  type="button"
                  onClick={onImportGitHub}
                  title="Import GitHub repository or Pull Request"
                  aria-label="GitHub"
                  className="prism-workspace-btn group inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50/85 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#A8B1C7] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-sky-400/40 dark:hover:border-[#35CFFF]/35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Github className="w-4 h-4 text-zinc-500 dark:text-[#A8B1C7] group-hover:text-sky-600 dark:group-hover:text-[#35CFFF] transition-colors" strokeWidth={1.75} />
                  <span>GitHub</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenPasteCode}
                  title="Create or paste a new source file"
                  aria-label="New File"
                  className="prism-workspace-btn group inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-xl border border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50/85 dark:bg-white/[0.03] text-xs font-medium text-zinc-600 dark:text-[#A8B1C7] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:border-sky-400/40 dark:hover:border-[#35CFFF]/35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FilePlus2 className="w-4 h-4 text-zinc-500 dark:text-[#A8B1C7] group-hover:text-sky-600 dark:group-hover:text-[#35CFFF] transition-colors" strokeWidth={1.75} />
                  <span>New File</span>
                </button>
              </div>

              <div className="flex items-center ml-auto">
                <button
                  type="button"
                  onClick={() => handleSubmit()}
                  disabled={!hasPromptText}
                  title="Send message"
                  aria-label="Send message"
                  className={`inline-flex items-center justify-center w-9 h-9 rounded-xl transition-all duration-150 shrink-0 ${
                    hasPromptText
                      ? 'bg-zinc-950 dark:bg-gradient-to-br dark:from-[#35CFFF] dark:via-indigo-400 dark:to-[#A78BFA] text-white dark:text-[#05060a] shadow-[0_6px_20px_-6px_rgba(53,207,255,0.55)] hover:opacity-95 active:scale-95 cursor-pointer'
                      : 'bg-zinc-200/80 dark:bg-white/[0.07] text-zinc-400 dark:text-[#A8B1C7]/45 cursor-not-allowed'
                  }`}
                >
                  <ArrowUp className="w-4 h-4" strokeWidth={2.2} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
