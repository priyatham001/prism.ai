import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
} from 'lucide-react';
import type { CodeProjectFile } from '../../types/contracts';
import {
  buildSandboxedPreviewDocument,
  inspectPreviewCompatibility,
} from './previewEngine';

interface LivePreviewPaneProps {
  files: CodeProjectFile[];
  sourceLabel: string;
}

interface SandboxLogEntry {
  id: number;
  type: 'log' | 'warn' | 'error' | 'ready';
  message: string;
}

export const LivePreviewPane: React.FC<LivePreviewPaneProps> = ({ files, sourceLabel }) => {
  const analysis = useMemo(() => inspectPreviewCompatibility(files), [files]);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [logs, setLogs] = useState<SandboxLogEntry[]>([]);
  const [previewState, setPreviewState] = useState<'loading' | 'ready' | 'timed_out'>('loading');
  const logSeqRef = useRef(1);
  const channelToken = useMemo(
    () => `prev_${Math.random().toString(36).slice(2)}_${reloadNonce}`,
    [reloadNonce],
  );

  const srcDoc = useMemo(() => {
    if (!analysis.previewSupported || !analysis.entryHtmlPath) return '';
    return buildSandboxedPreviewDocument(files, analysis.entryHtmlPath, channelToken);
  }, [analysis.entryHtmlPath, analysis.previewSupported, channelToken, files]);

  useEffect(() => {
    if (!analysis.previewSupported) return;
    setLogs([]);
    setPreviewState('loading');

    const timeout = window.setTimeout(() => {
      setPreviewState((cur) => (cur === 'loading' ? 'timed_out' : cur));
    }, 5000);

    const onMessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      if (
        !data ||
        data['source'] !== 'prism-sandbox-preview' ||
        data['token'] !== channelToken
      ) {
        return;
      }
      const msgType = data['type'];
      const message = typeof data['message'] === 'string' ? data['message'] : '';
      if (msgType === 'ready') {
        setPreviewState('ready');
      }
      if (msgType === 'log' || msgType === 'warn' || msgType === 'error' || msgType === 'ready') {
        setLogs((prev) => [
          ...prev.slice(-40),
          { id: logSeqRef.current++, type: msgType, message },
        ]);
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
    };
  }, [analysis.previewSupported, channelToken, srcDoc]);

  return (
    <div className="flex flex-col h-full min-h-0 bg-zinc-50 dark:bg-[#121215]">
      {/* Preview Toolbar */}
      <div className="px-3.5 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#18181b] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Eye className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          <span className="font-semibold text-zinc-900 dark:text-white truncate">
            Isolated Preview
          </span>
          <span className="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-white/[0.1] text-[10.5px] text-zinc-600 dark:text-zinc-300 truncate">
            {analysis.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-[10.5px] text-emerald-700 dark:text-emerald-300"
            title="sandbox='allow-scripts' only — null origin, CSP connect-src 'none', no parent tokens"
          >
            <ShieldCheck className="w-3 h-3" />
            <span>Sandboxed</span>
          </span>

          <button
            type="button"
            onClick={() => setViewport('desktop')}
            aria-label="Desktop preview width"
            className={`p-1.5 rounded-lg cursor-pointer ${
              viewport === 'desktop'
                ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                : 'text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08]'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            aria-label="Mobile preview width"
            className={`p-1.5 rounded-lg cursor-pointer ${
              viewport === 'mobile'
                ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                : 'text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08]'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            disabled={!analysis.previewSupported}
            aria-label="Reload isolated preview"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Reload</span>
          </button>
        </div>
      </div>

      {/* Preview Body */}
      {!analysis.previewSupported ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#19191d] p-5 space-y-3 text-center">
            <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-zinc-950 dark:text-white">
                {analysis.label} — Sandbox Preview Unavailable
              </h3>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {analysis.previewReason}
              </p>
            </div>
            <div className="rounded-xl bg-zinc-100 dark:bg-white/[0.04] px-3 py-2 text-[11px] text-zinc-500 dark:text-zinc-400 text-left space-y-1">
              <p>Workspace: {sourceLabel}</p>
              <p>Files loaded: {files.length}</p>
              {analysis.entryHtmlPath && <p>Entry HTML: {analysis.entryHtmlPath}</p>}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          {analysis.externalScriptWarnings.length > 0 && (
            <div className="px-3.5 py-1.5 border-b border-amber-500/25 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200">
              {analysis.externalScriptWarnings[0]}
            </div>
          )}

          {previewState === 'timed_out' && (
            <div className="px-3.5 py-1.5 border-b border-rose-500/25 bg-rose-500/10 text-[11px] text-rose-700 dark:text-rose-200">
              Sandbox preview exceeded 5s load timeout without ready signal (possible script hang).
            </div>
          )}

          <div className="flex-1 min-h-0 p-3 flex justify-center overflow-auto bg-zinc-200/50 dark:bg-[#0d0e11]">
            <iframe
              key={channelToken}
              title={`Isolated preview of ${sourceLabel}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={srcDoc}
              className={`h-full bg-white rounded-xl border border-zinc-300 dark:border-white/[0.12] shadow-lg transition-all ${
                viewport === 'mobile' ? 'w-[390px] max-w-full' : 'w-full'
              }`}
            />
          </div>

          {/* Sandbox Console Output */}
          <div className="border-t border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#17171a] px-3 py-2 max-h-28 overflow-y-auto shrink-0">
            <div className="flex items-center justify-between text-[10.5px] text-zinc-500 dark:text-zinc-400 mb-1">
              <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wider">
                <Terminal className="w-3 h-3" />
                <span>Sandbox Console</span>
              </span>
              <span>{previewState === 'ready' ? 'Ready' : previewState}</span>
            </div>
            {logs.length === 0 ? (
              <p className="text-[11px] text-zinc-400 font-mono-dev">No console output yet.</p>
            ) : (
              <div className="space-y-0.5 font-mono-dev text-[11px]">
                {logs.map((entry) => (
                  <p
                    key={entry.id}
                    className={
                      entry.type === 'error'
                        ? 'text-rose-600 dark:text-rose-400'
                        : entry.type === 'warn'
                          ? 'text-amber-600 dark:text-amber-400'
                          : entry.type === 'ready'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-zinc-700 dark:text-zinc-300'
                    }
                  >
                    [{entry.type}] {entry.message}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
