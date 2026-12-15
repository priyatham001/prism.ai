import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Loader2, Sparkles } from 'lucide-react';
import type { AiProcessStep } from '../../types/contracts';

interface ProcessStepsPanelProps {
  steps: AiProcessStep[];
  thoughts?: string;
  isStreaming: boolean;
  durationMs?: number;
  startedAt?: number;
}

function formatSeconds(ms: number): string {
  if (ms < 1000) return `${Math.max(100, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export const ProcessStepsPanel: React.FC<ProcessStepsPanelProps> = ({
  steps,
  thoughts,
  isStreaming,
  durationMs,
  startedAt,
}) => {
  const [expanded, setExpanded] = useState(isStreaming);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);

  // Auto-open while actively thinking/streaming, collapse smoothly once done
  useEffect(() => {
    if (isStreaming) {
      setExpanded(true);
    } else {
      const timer = window.setTimeout(() => setExpanded(false), 380);
      return () => window.clearTimeout(timer);
    }
  }, [isStreaming]);

  useEffect(() => {
    if (!isStreaming || !startedAt) return;
    const tick = () => setLiveElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const interval = window.setInterval(tick, 100);
    return () => window.clearInterval(interval);
  }, [isStreaming, startedAt]);

  if (!isStreaming && steps.length === 0 && !thoughts) {
    return null;
  }

  const activeStep = steps.find((s) => s.status === 'running') || steps[steps.length - 1];
  const displayMs = isStreaming ? liveElapsedMs : durationMs ?? 0;

  const headerLabel = isStreaming
    ? activeStep?.label || 'Thinking...'
    : thoughts
      ? `Thought & processed in ${formatSeconds(displayMs)}`
      : `Processed in ${formatSeconds(displayMs)}`;

  const stepSummary =
    !isStreaming && steps.length > 0
      ? `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`
      : isStreaming && displayMs > 0
        ? formatSeconds(displayMs)
        : '';

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className={`group inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs transition-colors cursor-pointer ${
          isStreaming
            ? 'border-zinc-300/90 dark:border-white/[0.14] bg-zinc-100/80 dark:bg-white/[0.04] text-zinc-900 dark:text-zinc-100'
            : 'border-zinc-200/80 dark:border-white/[0.08] bg-zinc-100/50 dark:bg-white/[0.02] hover:bg-zinc-100 dark:hover:bg-white/[0.05] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
        }`}
      >
        {isStreaming ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600 dark:text-sky-400 shrink-0" />
        ) : (
          <Sparkles className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
        )}

        <span className={isStreaming ? 'font-medium prism-process-shimmer' : 'font-medium'}>
          {headerLabel}
        </span>

        {stepSummary && (
          <span className="text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
            · {stepSummary}
          </span>
        )}

        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 transition-transform duration-200 ${
            expanded ? 'rotate-180' : ''
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="mt-2 ml-1.5 pl-3.5 border-l border-zinc-200 dark:border-white/[0.1] space-y-2 py-1">
              {steps.map((step) => {
                const running = step.status === 'running' && isStreaming;
                return (
                  <div key={step.id} className="flex items-start justify-between gap-3 text-xs">
                    <div className="flex items-start gap-2 min-w-0">
                      <span className="mt-0.5 shrink-0">
                        {running ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600 dark:text-sky-400" />
                        ) : (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p
                          className={`leading-snug ${
                            running
                              ? 'text-zinc-900 dark:text-zinc-100 font-medium'
                              : 'text-zinc-700 dark:text-zinc-300'
                          }`}
                        >
                          {step.label}
                        </p>
                        {step.detail && (
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-500 mt-0.5 truncate">
                            {step.detail}
                          </p>
                        )}
                      </div>
                    </div>

                    {typeof step.durationMs === 'number' && !running && (
                      <span className="text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                        {formatSeconds(step.durationMs)}
                      </span>
                    )}
                  </div>
                );
              })}

              {thoughts && thoughts.trim().length > 0 && (
                <div className="mt-2 pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500 mb-1">
                    Reasoning Notes
                  </p>
                  <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap max-h-44 overflow-y-auto pr-1">
                    {thoughts}
                  </p>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
