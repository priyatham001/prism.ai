import React from 'react';
import { SlidersHorizontal, Square, X } from 'lucide-react';
import { useRealAudioLevels, type VoiceSettings } from './voiceSettings';

interface VoiceRecordingBarProps {
  active: boolean;
  transcript: string;
  langLabel?: string;
  settings?: VoiceSettings;
  onStop: () => void;
  onCancel: () => void;
  onOpenSettings?: () => void;
}

export const VoiceRecordingBar: React.FC<VoiceRecordingBarProps> = ({
  active,
  transcript,
  langLabel,
  onStop,
  onCancel,
  onOpenSettings,
}) => {
  const levels = useRealAudioLevels(active, 12);

  if (!active) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-2 rounded-xl border border-rose-500/35 bg-rose-500/[0.07] dark:bg-[#171B22] px-3 py-2 flex flex-wrap items-center justify-between gap-2.5"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <span className="inline-flex items-center gap-1.5 shrink-0">
          <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
          <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
            Listening
          </span>
          {langLabel && (
            <span className="text-[10px] text-zinc-500 dark:text-[#9BA4B0]">
              ({langLabel})
            </span>
          )}
        </span>

        {/* Real Web Audio API Microphone Level Bars */}
        <div className="flex items-end gap-[2px] h-4 shrink-0" aria-hidden="true">
          {levels.map((lvl, idx) => (
            <span
              key={idx}
              style={{ height: `${Math.max(3, Math.round(lvl * 16))}px` }}
              className="w-[2.5px] rounded-full bg-rose-500 dark:bg-sky-400 transition-[height] duration-75"
            />
          ))}
        </div>

        <p className="text-xs text-zinc-700 dark:text-[#F4F6F8] truncate">
          {transcript ? transcript : 'Speak your question or code command...'}
        </p>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            title="Voice Settings"
            aria-label="Voice Settings"
            className="p-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          title="Cancel dictation and discard transcript"
          aria-label="Cancel dictation"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] font-medium text-zinc-600 dark:text-[#9BA4B0] hover:bg-zinc-200/50 dark:hover:bg-[#111419] cursor-pointer"
        >
          <X className="w-3 h-3" />
          <span>Cancel</span>
        </button>
        <button
          type="button"
          onClick={onStop}
          title="Stop dictation"
          aria-label="Stop dictation"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium cursor-pointer"
        >
          <Square className="w-3 h-3 fill-current" />
          <span>Stop</span>
        </button>
      </div>
    </div>
  );
};
