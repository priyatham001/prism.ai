import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  AudioLines,
  Bookmark,
  Brain,
  Check,
  Code2,
  Copy,
  FileArchive,
  FileCode2,
  FileDiff,
  FileText,
  FolderGit2,
  FolderKanban,
  Lightbulb,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  PenLine,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type {
  AiAttachment,
  AiConversation,
  AiProcessStep,
  AiSpeedMode,
  AiWorkspaceMode,
  AuthUser,
  ImportedWorkspaceDetail,
  PrismProject,
} from '../../types/contracts';
import type { PlusImportTab } from './PlusImportModal';

const PlusImportModal = lazy(() =>
  import('./PlusImportModal').then((m) => ({ default: m.PlusImportModal })),
);
import {
  saveItem,
  streamAiChatMessage,
} from '../../services/workspaceService';
import { PrismLogoMark } from '../../components/auth/ProviderIcons';
import { MarkdownMessage } from './MarkdownMessage';
import { ProcessStepsPanel } from './ProcessStepsPanel';
import { VoiceModeModal } from './VoiceModeModal';
import {
  SpeechRecognitionInstance,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  markdownToSpeechText,
  pickPreferredVoice,
} from './voiceUtils';

interface AiWorkspaceViewProps {
  user: AuthUser;
  conversations: AiConversation[];
  projects: PrismProject[];
  activeConversationId: string | null;
  selectedProjectId: string | null;
  speed: AiSpeedMode;
  mode: AiWorkspaceMode;
  voiceModalOpen: boolean;
  pendingQuickPrompt: { prompt: string; mode: AiWorkspaceMode } | null;
  onModeChange: (mode: AiWorkspaceMode) => void;
  onSpeedChange: (speed: AiSpeedMode) => void;
  onVoiceModalChange: (open: boolean) => void;
  onClearPendingQuickPrompt: () => void;
  onSelectConversation: (conversationId: string | null) => void;
  onSelectProject: (projectId: string | null) => void;
  onWorkspaceMutated: () => void;
  onConversationUpdated: (conversation: AiConversation) => void;
  activeImport?: ImportedWorkspaceDetail | null;
  selectedImportPaths?: string[];
  onSetImportContext?: (detail: ImportedWorkspaceDetail | null, paths: string[]) => void;
  onRunCodeReviewForImport?: (detail: ImportedWorkspaceDetail, paths: string[]) => void;
}

const QUICK_STARTERS: Array<{
  label: string;
  prompt: string;
  mode: AiWorkspaceMode;
  Icon: React.FC<{ className?: string }>;
  accentClass: string;
}> = [
  {
    label: 'Write clean code',
    prompt:
      'Write a clean, reusable React hook `useDebouncedValue<T>(value: T, delayMs: number)` with TypeScript types and a concise usage example.',
    mode: 'code',
    Icon: Code2,
    accentClass: 'text-sky-500',
  },
  {
    label: 'Brainstorm ideas',
    prompt:
      'Give me 5 sharp, practical ideas for making an AI workspace feel effortless for students and builders.',
    mode: 'general',
    Icon: Lightbulb,
    accentClass: 'text-amber-500',
  },
  {
    label: 'Analyze & compare',
    prompt:
      'Compare REST, GraphQL, and tRPC for a fast-moving TypeScript web app in a clean comparison table with clear recommendations.',
    mode: 'analyze',
    Icon: FileText,
    accentClass: 'text-emerald-500',
  },
  {
    label: 'Polish writing',
    prompt:
      'Rewrite this launch note to sound crisp, confident, and executive-ready: We shipped real-time streaming answers, hands-free voice chat, and a cleaner workspace.',
    mode: 'writing',
    Icon: PenLine,
    accentClass: 'text-violet-500',
  },
];

const MODE_LABELS: Record<AiWorkspaceMode, string> = {
  general: 'General',
  code: 'Code',
  writing: 'Writing',
  analyze: 'Analyze',
};

const ALLOWED_TEXT_EXTENSIONS =
  /\.(txt|md|markdown|json|ts|tsx|js|jsx|py|java|go|rs|c|cpp|h|css|html|xml|yaml|yml|csv|sql|sh|env\.example)$/i;

interface StreamingState {
  userPrompt: string;
  attachmentNames: string[];
  text: string;
  thoughts: string;
  steps: AiProcessStep[];
  startedAt: number;
}

export const AiWorkspaceView: React.FC<AiWorkspaceViewProps> = ({
  user,
  conversations,
  projects,
  activeConversationId,
  selectedProjectId,
  speed,
  mode,
  voiceModalOpen,
  pendingQuickPrompt,
  onModeChange,
  onSpeedChange,
  onVoiceModalChange,
  onClearPendingQuickPrompt,
  onSelectConversation,
  onSelectProject,
  onWorkspaceMutated,
  onConversationUpdated,
  activeImport = null,
  selectedImportPaths = [],
  onSetImportContext,
  onRunCodeReviewForImport,
}) => {
  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) || null;

  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<AiAttachment[]>([]);
  const [streaming, setStreaming] = useState<StreamingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [dictating, setDictating] = useState(false);
  const [toolsPopoverOpen, setToolsPopoverOpen] = useState(false);
  const [importModalState, setImportModalState] = useState<{ open: boolean; tab: PlusImportTab }>({
    open: false,
    tab: 'github',
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const dictationRef = useRef<SpeechRecognitionInstance | null>(null);
  const dictationBasePromptRef = useRef<string>('');
  const toolsPopoverRef = useRef<HTMLDivElement | null>(null);

  const isGenerating = Boolean(streaming);
  const activeProject = projects.find((p) => p.id === selectedProjectId) || null;
  const hasMessages = Boolean((activeConversation && activeConversation.messages.length > 0) || streaming);

  // Sync mode when switching conversations
  useEffect(() => {
    if (activeConversation?.mode) {
      onModeChange(activeConversation.mode);
    }
  }, [activeConversation?.id, activeConversation?.mode, onModeChange]);

  // Auto-resize textarea smoothly (ChatGPT behavior)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [prompt, hasMessages]);

  // Keep latest streaming tokens gently scrolled into view
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
  }, [activeConversation?.messages.length, streaming?.text.length, streaming?.steps.length]);

  // Close tools popover on outside click
  useEffect(() => {
    if (!toolsPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (toolsPopoverRef.current && !toolsPopoverRef.current.contains(e.target as Node)) {
        setToolsPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [toolsPopoverOpen]);

  // Cleanup active streams, speech synthesis, or dictation on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      try {
        dictationRef.current?.stop();
      } catch {
        // ignore
      }
      if (isSpeechSynthesisSupported()) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const stopDictation = useCallback(() => {
    if (dictationRef.current) {
      try {
        dictationRef.current.stop();
      } catch {
        // ignore
      }
      dictationRef.current = null;
    }
    setDictating(false);
  }, []);

  const toggleDictation = () => {
    if (dictating) {
      stopDictation();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Voice dictation is not supported in this browser. Try Chrome, Edge, or Safari.');
      return;
    }

    setError(null);
    dictationBasePromptRef.current = prompt.trim();
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    dictationRef.current = rec;

    let finalBuffer = '';

    rec.onstart = () => {
      setDictating(true);
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res[0]?.transcript || '';
        if (res.isFinal) {
          finalBuffer += `${transcript} `;
        } else {
          interim += transcript;
        }
      }
      const base = dictationBasePromptRef.current;
      const spoken = `${finalBuffer}${interim}`.trim();
      setPrompt(base ? `${base} ${spoken}` : spoken);
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone permission was denied. Enable mic access in your browser to dictate.');
      }
      setDictating(false);
      dictationRef.current = null;
    };

    rec.onend = () => {
      setDictating(false);
      dictationRef.current = null;
    };

    try {
      rec.start();
    } catch {
      setDictating(false);
    }
  };

  const handleStopGeneration = () => {
    abortControllerRef.current?.abort();
  };

  const executeSend = useCallback(
    async (
      rawPrompt: string,
      chosenMode: AiWorkspaceMode,
      chosenSpeed: AiSpeedMode,
      chosenAttachments: AiAttachment[],
      convId: string | null,
    ) => {
      const trimmed = rawPrompt.trim();
      if (!trimmed || abortControllerRef.current) return;

      stopDictation();
      setError(null);
      setPrompt('');
      setAttachments([]);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const startedAt = Date.now();
      setStreaming({
        userPrompt: trimmed,
        attachmentNames: chosenAttachments.map((a) => a.name),
        text: '',
        thoughts: '',
        steps: [
          {
            id: 'connect',
            label: chosenSpeed === 'deep' ? 'Connecting to PRISM Deep' : 'Connecting to PRISM Fast',
            status: 'running',
          },
        ],
        startedAt,
      });

      try {
        const result = await streamAiChatMessage(
          {
            prompt: trimmed,
            mode: chosenMode,
            speed: chosenSpeed,
            conversationId: convId,
            projectId: selectedProjectId,
            attachments: chosenAttachments,
            ...(activeImport
              ? { importId: activeImport.id, selectedPaths: selectedImportPaths }
              : {}),
          },
          {
            signal: controller.signal,
            onStep: (step) => {
              setStreaming((prev) => {
                if (!prev) return prev;
                const filtered = prev.steps.filter((s) => s.id !== 'connect');
                const idx = filtered.findIndex((s) => s.id === step.id);
                const nextSteps =
                  idx >= 0
                    ? filtered.map((s, i) => (i === idx ? step : s))
                    : [...filtered, step];
                return { ...prev, steps: nextSteps };
              });
            },
            onThought: (thoughtDelta) => {
              setStreaming((prev) =>
                prev ? { ...prev, thoughts: prev.thoughts + thoughtDelta } : prev,
              );
            },
            onDelta: (textDelta) => {
              setStreaming((prev) =>
                prev ? { ...prev, text: prev.text + textDelta } : prev,
              );
            },
          },
        );

        if (result.conversation) {
          onConversationUpdated(result.conversation);
          onSelectConversation(result.conversation.id);
          onWorkspaceMutated();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to get a response right now.');
        setPrompt(trimmed);
      } finally {
        abortControllerRef.current = null;
        setStreaming(null);
        textareaRef.current?.focus();
      }
    },
    [
      activeImport,
      onConversationUpdated,
      onSelectConversation,
      onWorkspaceMutated,
      selectedImportPaths,
      selectedProjectId,
      stopDictation,
    ],
  );

  // Auto-run quick prompt dispatched from Overview
  useEffect(() => {
    if (!pendingQuickPrompt || isGenerating) return;
    const { prompt: qPrompt, mode: qMode } = pendingQuickPrompt;
    onClearPendingQuickPrompt();
    onModeChange(qMode);
    void executeSend(qPrompt, qMode, speed, [], null);
  }, [pendingQuickPrompt, isGenerating, onClearPendingQuickPrompt, onModeChange, executeSend, speed]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isGenerating) {
      handleStopGeneration();
      return;
    }
    void executeSend(prompt, mode, speed, attachments, activeConversation?.id ?? null);
  };

  const handleRegenerate = (assistantIndex: number) => {
    if (!activeConversation || isGenerating) return;
    // Find the preceding user message
    for (let i = assistantIndex - 1; i >= 0; i -= 1) {
      const m = activeConversation.messages[i];
      if (m.role === 'user') {
        void executeSend(m.content, mode, speed, [], activeConversation.id);
        return;
      }
    }
  };

  const handleReadAloud = (msgId: string, content: string) => {
    if (!isSpeechSynthesisSupported()) {
      setError('Speech playback is not supported in this browser.');
      return;
    }
    if (speakingMsgId === msgId) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const clean = markdownToSpeechText(content);
    if (!clean) return;
    const utterance = new SpeechSynthesisUtterance(clean);
    const voice = pickPreferredVoice();
    if (voice) utterance.voice = voice;
    utterance.rate = 1.03;
    utterance.onend = () => setSpeakingMsgId((prev) => (prev === msgId ? null : prev));
    utterance.onerror = () => setSpeakingMsgId((prev) => (prev === msgId ? null : prev));
    setSpeakingMsgId(msgId);
    window.speechSynthesis.speak(utterance);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;

    setError(null);
    const next: AiAttachment[] = [...attachments];

    for (const file of files) {
      if (next.length >= 4) {
        setError('You can attach up to 4 text or code files per message.');
        break;
      }
      if (file.size > 100_000) {
        setError(`"${file.name}" exceeds the 100KB file limit.`);
        continue;
      }
      const isTextMime =
        file.type.startsWith('text/') ||
        file.type === 'application/json' ||
        file.type === 'application/javascript';
      if (!isTextMime && !ALLOWED_TEXT_EXTENSIONS.test(file.name)) {
        setError(`"${file.name}" is not a supported text or code file.`);
        continue;
      }
      try {
        const text = await file.text();
        next.push({
          name: file.name,
          mimeType: file.type || 'text/plain',
          size: text.length,
          content: text,
        });
      } catch {
        setError(`Could not read "${file.name}".`);
      }
    }

    setAttachments(next);
  };

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSaveMessage = async (msgId: string, content: string) => {
    if (savingId) return;
    setSavingId(msgId);
    setError(null);
    try {
      const titleBase = activeConversation?.title || content.split('\n')[0] || 'Saved response';
      await saveItem({
        title: titleBase.slice(0, 100),
        content,
        conversationId: activeConversation?.id ?? null,
        projectId: selectedProjectId,
      });
      setSavedIds((prev) => ({ ...prev, [msgId]: true }));
      onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save response.');
    } finally {
      setSavingId(null);
    }
  };

  const firstName = user.name.trim().split(/\s+/)[0] || '';
  const greetingText =
    user.isGuest || !firstName
      ? 'What can I help with?'
      : `What can I help with, ${firstName}?`;

  // Reusable ChatGPT-style rounded pill-card composer (used centered on empty state & pinned at bottom on active chat)
  const composerCard = (
    <div className="w-full max-w-[768px] mx-auto">
      {error && (
        <div
          role="alert"
          className="mb-2.5 flex items-start justify-between gap-2.5 px-3.5 py-2.5 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500 dark:text-rose-300" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="text-rose-500 hover:text-rose-700 dark:text-rose-300 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="rounded-[28px] border border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-[#2f2f2f] shadow-[0_2px_16px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_24px_rgba(0,0,0,0.35)] px-3.5 pt-3 pb-2.5 transition-colors focus-within:border-zinc-300 dark:focus-within:border-white/[0.2]"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.css,.html,.csv,.sql,.yaml,.yml"
          onChange={handleFileChange}
          className="hidden"
        />

        {/* Attached files + Imported Codebase context preview row */}
        {(attachments.length > 0 || activeImport) && (
          <div className="flex flex-wrap gap-1.5 px-1.5 pb-2.5">
            {activeImport && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-sky-500/35 bg-sky-500/10 text-xs text-sky-700 dark:text-sky-200">
                <FolderGit2 className="w-3.5 h-3.5 shrink-0" />
                <span className="max-w-[200px] truncate font-medium">
                  {activeImport.label} ({selectedImportPaths.length || activeImport.includedFiles} files)
                </span>
                {onRunCodeReviewForImport && (
                  <button
                    type="button"
                    onClick={() => onRunCodeReviewForImport(activeImport, selectedImportPaths)}
                    className="ml-1 px-2 py-0.5 rounded-md bg-sky-600 text-white text-[10px] font-semibold hover:bg-sky-500 cursor-pointer"
                  >
                    Run Review
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSetImportContext?.(null, [])}
                  aria-label="Detach imported codebase"
                  className="text-sky-600/80 hover:text-sky-900 dark:text-sky-300 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
            {attachments.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.06] text-xs text-zinc-700 dark:text-zinc-200"
              >
                <Paperclip className="w-3 h-3 text-zinc-400" />
                <span className="max-w-[160px] truncate">{file.name}</span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label={`Remove ${file.name}`}
                  className="text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={1}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit(e);
            }
          }}
          disabled={isGenerating}
          placeholder={dictating ? 'Listening... speak clearly' : 'Ask anything'}
          className="w-full max-h-[180px] min-h-[28px] px-2 py-1 resize-none bg-transparent text-[15px] leading-relaxed text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-400 focus:outline-none"
        />

        {/* Bottom Action Row (ChatGPT ergonomics) */}
        <div className="mt-2 flex items-center justify-between gap-2">
          {/* Left Controls: + Menu, Speed Toggle, Active Mode/Project Indicators */}
          <div className="flex items-center gap-1 flex-wrap" ref={toolsPopoverRef}>
            <div className="relative">
              <button
                type="button"
                onClick={() => setToolsPopoverOpen((prev) => !prev)}
                disabled={isGenerating}
                title="Attach files, switch mode, or link a project"
                aria-label="Open composer tools"
                aria-expanded={toolsPopoverOpen}
                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.1] transition-colors cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-[18px] h-[18px]" />
              </button>

              {toolsPopoverOpen && (
                <div className="absolute left-0 bottom-11 z-40 w-72 rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#2a2a2e] shadow-xl p-2 space-y-1">
                  <p className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Import & Attach Code Context
                  </p>

                  {(
                    [
                      { tab: 'github', label: 'Import from GitHub', Icon: FolderGit2 },
                      { tab: 'zip', label: 'Upload project ZIP', Icon: FileArchive },
                      { tab: 'files', label: 'Upload source files', Icon: Upload },
                      { tab: 'diff', label: 'Attach code diff', Icon: FileDiff },
                      { tab: 'paste', label: 'Paste code snippet', Icon: Code2 },
                      { tab: 'existing', label: 'Select from imported files', Icon: FileCode2 },
                    ] as Array<{ tab: PlusImportTab; label: string; Icon: React.FC<{ className?: string }> }>
                  ).map(({ tab, label, Icon }) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => {
                        setToolsPopoverOpen(false);
                        setImportModalState({ open: true, tab });
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer"
                    >
                      <Icon className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}

                  {activeImport && onRunCodeReviewForImport && (
                    <button
                      type="button"
                      onClick={() => {
                        setToolsPopoverOpen(false);
                        onRunCodeReviewForImport(activeImport, selectedImportPaths);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-sky-500/12 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>Run Multi-Agent Code Review</span>
                    </button>
                  )}

                  <div className="border-t border-zinc-100 dark:border-white/[0.08] pt-1.5 mt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setToolsPopoverOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-xs text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Quick inline text file</span>
                    </button>
                  </div>

                  <div className="border-t border-zinc-100 dark:border-white/[0.08] pt-2 px-1">
                    <p className="px-2 pb-1.5 text-[11px] font-medium text-zinc-400">Mode</p>
                    <div className="grid grid-cols-2 gap-1">
                      {(['general', 'code', 'writing', 'analyze'] as AiWorkspaceMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            onModeChange(m);
                            setToolsPopoverOpen(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium text-left transition-colors cursor-pointer ${
                            mode === m
                              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                              : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
                          }`}
                        >
                          {MODE_LABELS[m]}
                        </button>
                      ))}
                    </div>
                  </div>

                  {projects.length > 0 && (
                    <div className="border-t border-zinc-100 dark:border-white/[0.08] pt-2 px-2 pb-1">
                      <label
                        htmlFor="composer-project-select"
                        className="block pb-1 text-[11px] font-medium text-zinc-400"
                      >
                        Project context
                      </label>
                      <select
                        id="composer-project-select"
                        value={selectedProjectId || ''}
                        onChange={(e) => {
                          onSelectProject(e.target.value || null);
                          setToolsPopoverOpen(false);
                        }}
                        className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#1f1f23] px-2.5 py-1.5 text-xs text-zinc-800 dark:text-zinc-100 focus:outline-none cursor-pointer"
                      >
                        <option value="">None</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Fast / Deep speed toggle */}
            <button
              type="button"
              onClick={() => onSpeedChange(speed === 'fast' ? 'deep' : 'fast')}
              disabled={isGenerating}
              title={
                speed === 'fast'
                  ? 'Fast mode (lowest latency). Click to switch to Deep reasoning.'
                  : 'Deep mode (shows reasoning notes). Click to switch to Fast.'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                speed === 'deep'
                  ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25'
                  : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
              }`}
            >
              {speed === 'fast' ? (
                <>
                  <Zap className="w-3.5 h-3.5 text-amber-500" />
                  <span>Fast</span>
                </>
              ) : (
                <>
                  <Brain className="w-3.5 h-3.5" />
                  <span>Deep think</span>
                </>
              )}
            </button>

            {mode !== 'general' && (
              <button
                type="button"
                onClick={() => onModeChange('general')}
                title="Clear mode"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-zinc-100 dark:bg-white/[0.08] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.14] transition-colors cursor-pointer"
              >
                <span>{MODE_LABELS[mode]}</span>
                <X className="w-3 h-3 opacity-70" />
              </button>
            )}

            {activeProject && (
              <button
                type="button"
                onClick={() => onSelectProject(null)}
                title="Remove project context"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-zinc-100 dark:bg-white/[0.08] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.14] transition-colors cursor-pointer max-w-[150px]"
              >
                <FolderKanban className="w-3 h-3 shrink-0" />
                <span className="truncate">{activeProject.name}</span>
                <X className="w-3 h-3 shrink-0 opacity-70" />
              </button>
            )}
          </div>

          {/* Right Controls: Mic Dictation + Voice Mode / Send / Stop Circle */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleDictation}
              disabled={isGenerating}
              title={dictating ? 'Stop voice dictation' : 'Dictate with microphone'}
              aria-label={dictating ? 'Stop voice dictation' : 'Dictate with microphone'}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                dictating
                  ? 'bg-rose-500 text-white hover:bg-rose-600'
                  : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.1]'
              }`}
            >
              {dictating ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>

            {isGenerating ? (
              <button
                type="submit"
                title="Stop generating"
                aria-label="Stop generating"
                className="w-9 h-9 rounded-full bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 flex items-center justify-center transition-colors cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : prompt.trim().length > 0 ? (
              <button
                type="submit"
                title="Send message"
                aria-label="Send message"
                className="w-9 h-9 rounded-full bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 flex items-center justify-center transition-colors cursor-pointer"
              >
                <ArrowUp className="w-4 h-4 stroke-[2.4]" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onVoiceModalChange(true)}
                title="Start Voice Conversation"
                aria-label="Start Voice Conversation"
                className="w-9 h-9 rounded-full bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 flex items-center justify-center transition-colors cursor-pointer"
              >
                <AudioLines className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );

  return (
    <div className="h-[calc(100dvh-3.5rem)] flex flex-col bg-white dark:bg-[#212121]">
      {!hasMessages ? (
        /* Centered ChatGPT Welcome & Composer View */
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 flex flex-col items-center justify-center">
          <div className="w-full max-w-[768px] flex flex-col items-center -mt-10">
            <div className="mb-4 flex items-center justify-center">
              <PrismLogoMark className="w-9 h-9" />
            </div>
            <h1 className="font-display text-2xl sm:text-[1.95rem] font-semibold tracking-tight text-zinc-950 dark:text-white text-center mb-7">
              {greetingText}
            </h1>

            {composerCard}

            {/* Clean ChatGPT-style quick starter row */}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 max-w-2xl">
              {QUICK_STARTERS.map(({ label, prompt: starterPrompt, mode: starterMode, Icon, accentClass }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => {
                    onModeChange(starterMode);
                    void executeSend(starterPrompt, starterMode, speed, [], null);
                  }}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full border border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-white/[0.03] hover:bg-zinc-50 dark:hover:bg-white/[0.08] text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
                >
                  <Icon className={`w-3.5 h-3.5 ${accentClass}`} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Active ChatGPT Conversation Thread + Sticky Bottom Composer */
        <>
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 pt-6 pb-8">
            <div className="max-w-[768px] mx-auto space-y-7">
              {(activeConversation?.messages || []).map((msg, idx) => (
                <div
                  key={msg.id}
                  className={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[78%] rounded-3xl bg-[#f4f4f4] dark:bg-[#2f2f2f] text-zinc-900 dark:text-zinc-100 px-5 py-3 text-[15px] leading-relaxed whitespace-pre-wrap">
                      {msg.content}
                      {msg.attachmentNames && msg.attachmentNames.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-zinc-200/80 dark:border-white/[0.1] flex flex-wrap gap-2">
                          {msg.attachmentNames.map((fileName) => (
                            <span
                              key={fileName}
                              className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-300"
                            >
                              <Paperclip className="w-3 h-3" />
                              {fileName}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="w-full group">
                      <div className="flex items-start gap-3.5">
                        <div className="w-7 h-7 rounded-full border border-zinc-200/90 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] flex items-center justify-center shrink-0 mt-0.5">
                          <PrismLogoMark className="w-4 h-4" />
                        </div>

                        <div className="flex-1 min-w-0">
                          {/* Claude-like Collapsible Process & Reasoning Drawer */}
                          {(msg.processSteps?.length || msg.thoughts) && (
                            <ProcessStepsPanel
                              steps={msg.processSteps || []}
                              thoughts={msg.thoughts}
                              isStreaming={false}
                              durationMs={msg.durationMs}
                            />
                          )}

                          <MarkdownMessage content={msg.content} />

                          {/* Clean ChatGPT Action Row */}
                          <div className="mt-2.5 flex flex-wrap items-center gap-1 text-zinc-500 dark:text-zinc-400">
                            <button
                              type="button"
                              onClick={() => handleCopyMessage(msg.id, msg.content)}
                              title="Copy"
                              aria-label="Copy response"
                              className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-white/[0.08] hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                            >
                              {copiedId === msg.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleReadAloud(msg.id, msg.content)}
                              title={speakingMsgId === msg.id ? 'Stop reading' : 'Read aloud'}
                              aria-label={speakingMsgId === msg.id ? 'Stop reading' : 'Read aloud'}
                              className={`p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-white/[0.08] transition-colors cursor-pointer ${
                                speakingMsgId === msg.id
                                  ? 'text-sky-600 dark:text-sky-400'
                                  : 'hover:text-zinc-900 dark:hover:text-zinc-100'
                              }`}
                            >
                              {speakingMsgId === msg.id ? (
                                <VolumeX className="w-3.5 h-3.5" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleSaveMessage(msg.id, msg.content)}
                              disabled={savingId === msg.id || savedIds[msg.id]}
                              title={savedIds[msg.id] ? 'Saved' : 'Save response'}
                              aria-label={savedIds[msg.id] ? 'Saved' : 'Save response'}
                              className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-white/[0.08] hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer disabled:opacity-65"
                            >
                              {savedIds[msg.id] ? (
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Bookmark className="w-3.5 h-3.5" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleRegenerate(idx)}
                              disabled={isGenerating}
                              title="Regenerate response"
                              aria-label="Regenerate response"
                              className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-white/[0.08] hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>

                            {typeof msg.durationMs === 'number' && msg.durationMs > 0 && (
                              <span className="ml-1 text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                                {(msg.durationMs / 1000).toFixed(1)}s
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {/* Active Streaming Exchange */}
              {streaming && (
                <>
                  <div className="flex justify-end">
                    <div className="max-w-[78%] rounded-3xl bg-[#f4f4f4] dark:bg-[#2f2f2f] text-zinc-900 dark:text-zinc-100 px-5 py-3 text-[15px] leading-relaxed whitespace-pre-wrap">
                      {streaming.userPrompt}
                      {streaming.attachmentNames.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-zinc-200/80 dark:border-white/[0.1] flex flex-wrap gap-2">
                          {streaming.attachmentNames.map((fileName) => (
                            <span
                              key={fileName}
                              className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-300"
                            >
                              <Paperclip className="w-3 h-3" />
                              {fileName}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-start gap-3.5">
                    <div className="w-7 h-7 rounded-full border border-zinc-200/90 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] flex items-center justify-center shrink-0 mt-0.5">
                      <PrismLogoMark className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <ProcessStepsPanel
                        steps={streaming.steps}
                        thoughts={streaming.thoughts}
                        isStreaming={true}
                        startedAt={streaming.startedAt}
                      />
                      {streaming.text && (
                        <MarkdownMessage content={streaming.text} isStreaming={true} />
                      )}
                    </div>
                  </div>
                </>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Bottom Floating Composer */}
          <div className="shrink-0 px-4 sm:px-6 pb-3 pt-2 bg-gradient-to-t from-white via-white/95 to-transparent dark:from-[#212121] dark:via-[#212121]/95 dark:to-transparent">
            {composerCard}
            <p className="mt-2 text-center text-[11px] text-zinc-400 dark:text-zinc-500">
              PRISM AI can make mistakes. Check important information.
            </p>
          </div>
        </>
      )}

      {/* Full-Focus Hands-Free Voice Conversation Modal */}
      <VoiceModeModal
        open={voiceModalOpen}
        conversationId={activeConversation?.id ?? null}
        projectId={selectedProjectId}
        mode={mode}
        onClose={() => onVoiceModalChange(false)}
        onConversationUpdated={onConversationUpdated}
        onSelectConversation={(id) => onSelectConversation(id)}
        onWorkspaceMutated={onWorkspaceMutated}
      />

      {/* Lazy-Loaded Plus (+) Importer Modal */}
      {importModalState.open && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
              <Loader2 className="w-6 h-6 animate-spin text-white" />
            </div>
          }
        >
          <PlusImportModal
            open={importModalState.open}
            initialTab={importModalState.tab}
            onClose={() => setImportModalState((s) => ({ ...s, open: false }))}
            onAttachToChat={(detail, paths) => {
              onSetImportContext?.(detail, paths);
            }}
            onRunCodeReview={(detail, paths) => {
              onSetImportContext?.(detail, paths);
              onRunCodeReviewForImport?.(detail, paths);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
