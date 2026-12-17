import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Paperclip,
  Presentation,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { AiAttachment, DocumentAnalysisResult } from '../../types/contracts';
import { analyzeDocumentFile } from '../../services/reviewService';
import { MarkdownMessage } from './MarkdownMessage';

interface DocumentAnalyzerModalProps {
  open: boolean;
  onClose: () => void;
  onAttachToChat: (attachment: AiAttachment, suggestedPrompt?: string) => void;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected document.'));
    reader.readAsDataURL(file);
  });
}

export const DocumentAnalyzerModal: React.FC<DocumentAnalyzerModalProps> = ({
  open,
  onClose,
  onAttachToChat,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [customPrompt, setCustomPrompt] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DocumentAnalysisResult | null>(null);
  const [viewMode, setViewMode] = useState<'summary' | 'sections'>('summary');
  const inputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const handleAnalyze = async (fileToProcess?: File) => {
    const targetFile = fileToProcess || selectedFile;
    if (!targetFile || analyzing) return;
    setAnalyzing(true);
    setError(null);
    try {
      const base64Data = await fileToBase64(targetFile);
      const res = await analyzeDocumentFile({
        fileName: targetFile.name,
        base64Data,
        prompt: customPrompt.trim() || undefined,
      });
      setResult(res);
      setViewMode(res.aiSummary ? 'summary' : 'sections');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to analyze uploaded document.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAttachContext = () => {
    if (!result) return;
    const textPayload = [
      `Document: ${result.fileName} (${result.docKind.toUpperCase()})`,
      result.aiSummary ? `### Gemini Summary\n${result.aiSummary}` : '',
      result.extractedText ? `### Extracted Content\n${result.extractedText.slice(0, 75_000)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    onAttachToChat(
      {
        name: result.fileName,
        mimeType: 'text/plain',
        size: textPayload.length,
        content: textPayload.slice(0, 95_000),
      },
      customPrompt.trim() || undefined,
    );
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Analyze PDFs, Word, Excel, and Slides"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-6"
    >
      <div className="w-full max-w-3xl max-h-[88dvh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#17181c] text-zinc-900 dark:text-zinc-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sparkles className="w-5 h-5 text-sky-500 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                Analyze Docs &amp; Files (PDF, Word, Excel, Slides)
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                Extract structured content and summarize with Gemini multimodal &amp; OpenXML analysis.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close document analyzer"
            className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Format Badges & File Upload */}
          <div className="rounded-xl border border-dashed border-zinc-300 dark:border-white/[0.18] bg-zinc-50/70 dark:bg-white/[0.03] p-5 text-center space-y-3">
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt,.md"
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                e.target.value = '';
                if (!f) return;
                setSelectedFile(f);
                setResult(null);
                setError(null);
              }}
              className="hidden"
            />
            <div className="flex items-center justify-center gap-3 text-zinc-500">
              <FileText className="w-5 h-5 text-rose-500" />
              <FileSpreadsheet className="w-5 h-5 text-emerald-500" />
              <Presentation className="w-5 h-5 text-amber-500" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-zinc-900 dark:text-white">
                {selectedFile ? selectedFile.name : 'Choose a PDF, Word, Excel, or PowerPoint file'}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Supported: <code>.pdf</code>, <code>.docx</code>, <code>.xlsx</code>,{' '}
                <code>.pptx</code>, <code>.csv</code>, <code>.md</code>, <code>.txt</code> (up to 10 MB)
              </p>
            </div>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-950 font-medium hover:opacity-90 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{selectedFile ? 'Change File' : 'Select Document'}</span>
            </button>
          </div>

          {/* Optional Analysis Prompt */}
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="Optional goal (e.g., Extract action items, key numbers, and risks)..."
              className="flex-1 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#222328] px-3.5 py-2 text-zinc-900 dark:text-white focus:outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={() => void handleAnalyze()}
              disabled={!selectedFile || analyzing}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold disabled:opacity-45 cursor-pointer shrink-0"
            >
              {analyzing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{analyzing ? 'Analyzing...' : 'Read & Summarize'}</span>
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 flex items-start gap-2 text-rose-700 dark:text-rose-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="rounded-xl border border-zinc-200 dark:border-white/[0.1] overflow-hidden space-y-0">
              <div className="px-3.5 py-2 bg-zinc-50 dark:bg-white/[0.04] border-b border-zinc-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  <span className="font-semibold text-zinc-900 dark:text-white">
                    {result.fileName}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] uppercase text-[10px]">
                    {result.docKind}
                  </span>
                  <span className="text-zinc-500">{result.sections.length} section(s)</span>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setViewMode('summary')}
                    className={`px-2.5 py-1 rounded-lg font-medium cursor-pointer ${
                      viewMode === 'summary'
                        ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                        : 'text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    AI Summary
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('sections')}
                    className={`px-2.5 py-1 rounded-lg font-medium cursor-pointer ${
                      viewMode === 'sections'
                        ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                        : 'text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    Extracted Content
                  </button>
                </div>
              </div>

              <div className="p-4 max-h-[300px] overflow-y-auto bg-white dark:bg-[#121317] space-y-3">
                {viewMode === 'summary' ? (
                  result.aiSummary ? (
                    <MarkdownMessage content={result.aiSummary} />
                  ) : (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-amber-800 dark:text-amber-200">
                      {result.aiNotice ||
                        'Gemini summary is unavailable without GEMINI_API_KEY. Switch to Extracted Content to view parsed document text.'}
                    </div>
                  )
                ) : (
                  <div className="space-y-3">
                    {result.sections.map((sec, idx) => (
                      <div key={idx} className="space-y-1">
                        <p className="font-semibold text-sky-600 dark:text-sky-400">{sec.title}</p>
                        <pre className="p-3 rounded-lg bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/70 dark:border-white/[0.06] whitespace-pre-wrap font-mono-dev text-[11px] leading-5">
                          {sec.content}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-200 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-black/20 flex items-center justify-between gap-2 shrink-0 text-xs">
          <span className="text-zinc-500 dark:text-zinc-400">
            Processed in-memory securely without persisting sensitive documents publicly.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] font-medium cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleAttachContext}
              disabled={!result}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-950 font-semibold disabled:opacity-45 cursor-pointer"
            >
              <Paperclip className="w-3.5 h-3.5" />
              <span>Attach Document to Gemini Chat</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
