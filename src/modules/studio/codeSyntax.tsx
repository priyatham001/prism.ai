import React, { useEffect, useRef } from 'react';
import { Check, Pencil, ShieldAlert, X } from 'lucide-react';
import type { CodeFinding, CodeFindingSeverity, CodeFixSuggestion, CodeProjectFile } from '../../types/contracts';

interface SyntaxToken {
  text: string;
  className: string;
}

const KEYWORD_SET = new Set([
  'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'async', 'await',
  'return', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface', 'type', 'enum',
  'public', 'private', 'protected', 'readonly', 'typeof', 'instanceof', 'in', 'of', 'as',
  'true', 'false', 'null', 'undefined', 'def', 'elif', 'except', 'raise', 'with', 'pass',
  'lambda', 'yield', 'None', 'True', 'False', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO',
  'UPDATE', 'SET', 'DELETE', 'JOIN', 'ON', 'LIMIT', 'ORDER', 'BY',
]);

const TOKEN_REGEX =
  /(\/\/.*$|#.*$|`(?:\\.|[^`])*`|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/;

export function tokenizeCodeLine(line: string, language: string): SyntaxToken[] {
  if (!line) return [{ text: ' ', className: '' }];
  const tokens: SyntaxToken[] = [];
  let rest = line;
  const isPythonOrShell = language === 'python' || language === 'bash' || language === 'yaml';

  while (rest.length > 0) {
    const match = rest.match(TOKEN_REGEX);
    if (!match || match.index === undefined) {
      tokens.push({ text: rest, className: 'text-zinc-800 dark:text-zinc-200' });
      break;
    }

    if (match.index > 0) {
      tokens.push({
        text: rest.slice(0, match.index),
        className: 'text-zinc-600 dark:text-zinc-400',
      });
    }

    const tok = match[0];
    if (tok.startsWith('//') || (isPythonOrShell && tok.startsWith('#'))) {
      tokens.push({ text: rest.slice(match.index), className: 'text-zinc-400 dark:text-zinc-500 italic' });
      break;
    }
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      tokens.push({ text: tok, className: 'text-emerald-700 dark:text-emerald-300' });
    } else if (/^\d/.test(tok)) {
      tokens.push({ text: tok, className: 'text-amber-700 dark:text-amber-300' });
    } else if (KEYWORD_SET.has(tok)) {
      tokens.push({ text: tok, className: 'text-sky-700 dark:text-sky-300 font-medium' });
    } else if (/^[A-Z]/.test(tok)) {
      tokens.push({ text: tok, className: 'text-teal-700 dark:text-teal-300' });
    } else {
      tokens.push({ text: tok, className: 'text-zinc-900 dark:text-zinc-100' });
    }

    rest = rest.slice(match.index + tok.length);
  }

  return tokens;
}

const LINE_BG_BY_SEVERITY: Record<CodeFindingSeverity, string> = {
  critical: 'bg-rose-500/14',
  high: 'bg-orange-500/12',
  medium: 'bg-amber-500/10',
  low: 'bg-sky-500/8',
};

const BADGE_COLOR_BY_SEVERITY: Record<CodeFindingSeverity, string> = {
  critical: 'text-rose-600 dark:text-rose-400',
  high: 'text-orange-600 dark:text-orange-400',
  medium: 'text-amber-600 dark:text-amber-400',
  low: 'text-sky-600 dark:text-sky-400',
};

interface CodeEditorCanvasProps {
  file: CodeProjectFile;
  findings: CodeFinding[];
  selectedFindingId: string | null;
  highlightLine: number | null;
  editMode: boolean;
  isUnsaved?: boolean;
  onToggleEditMode: () => void;
  onChangeContent: (nextContent: string) => void;
  onSaveFile?: () => void;
  onSelectFinding: (finding: CodeFinding) => void;
}

export const CodeEditorCanvas: React.FC<CodeEditorCanvasProps> = ({
  file,
  findings,
  selectedFindingId,
  highlightLine,
  editMode,
  isUnsaved = false,
  onToggleEditMode,
  onChangeContent,
  onSaveFile,
  onSelectFinding,
}) => {
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!highlightLine || editMode) return;
    const el = lineRefs.current[highlightLine];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightLine, file.path, editMode]);

  const lines = file.content.split(/\r?\n/);

  const findingsByLine = new Map<number, CodeFinding[]>();
  for (const f of findings) {
    if (f.filePath !== file.path) continue;
    for (let ln = f.startLine; ln <= f.endLine; ln += 1) {
      const arr = findingsByLine.get(ln) || [];
      arr.push(f);
      findingsByLine.set(ln, arr);
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Subbar: File Metadata + Read/Edit Toggle */}
      <div className="px-3.5 py-2 border-b border-zinc-200/75 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#19191c] flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono-dev text-zinc-700 dark:text-zinc-200 truncate">
            {file.path}
          </span>
          <span className="text-[11px] text-zinc-400 shrink-0 tabular-nums">
            {lines.length} lines · {file.language}
          </span>
          {file.changed && (
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
              Modified
            </span>
          )}
          {isUnsaved && (
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 shrink-0">
              Unsaved
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleEditMode}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
            editMode
              ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
              : 'border border-zinc-200 dark:border-white/[0.1] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08]'
          }`}
        >
          <Pencil className="w-3 h-3" />
          <span>{editMode ? 'View Highlighted' : 'Edit Code'}</span>
        </button>
      </div>

      {editMode ? (
        <div className="flex-1 min-h-0 flex bg-white dark:bg-[#141416]">
          <textarea
            value={file.content}
            onChange={(e) => onChangeContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                onSaveFile?.();
                return;
              }
              if (e.key === 'Tab') {
                e.preventDefault();
                const target = e.currentTarget;
                const start = target.selectionStart;
                const end = target.selectionEnd;
                const next =
                  file.content.slice(0, start) + '  ' + file.content.slice(end);
                onChangeContent(next);
                requestAnimationFrame(() => {
                  target.selectionStart = target.selectionEnd = start + 2;
                });
                return;
              }
              if (e.key === 'Enter') {
                const target = e.currentTarget;
                const start = target.selectionStart;
                const lineStart = file.content.lastIndexOf('\n', start - 1) + 1;
                const currentLine = file.content.slice(lineStart, start);
                const indentMatch = currentLine.match(/^([ \t]+)/);
                if (indentMatch) {
                  e.preventDefault();
                  const indent = indentMatch[1];
                  const next =
                    file.content.slice(0, start) +
                    '\n' +
                    indent +
                    file.content.slice(target.selectionEnd);
                  onChangeContent(next);
                  requestAnimationFrame(() => {
                    const cursor = start + 1 + indent.length;
                    target.selectionStart = target.selectionEnd = cursor;
                  });
                }
              }
            }}
            spellCheck={false}
            aria-label={`Edit ${file.path}`}
            className="flex-1 w-full h-full p-4 bg-transparent font-mono-dev text-[12.5px] leading-6 text-zinc-900 dark:text-zinc-100 resize-none focus:outline-none"
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto bg-white dark:bg-[#141416] font-mono-dev text-[12.5px] leading-6 py-2">
          {lines.map((rawLine, idx) => {
            const lineNum = idx + 1;
            const lineFindings = findingsByLine.get(lineNum) || [];
            const topFinding = lineFindings[0];
            const isSelected = Boolean(
              (highlightLine && highlightLine === lineNum) ||
                lineFindings.some((f) => f.id === selectedFindingId),
            );
            const bgClass = isSelected
              ? 'bg-amber-500/18 ring-1 ring-inset ring-amber-500/35'
              : topFinding
                ? LINE_BG_BY_SEVERITY[topFinding.severity]
                : 'hover:bg-zinc-100/70 dark:hover:bg-white/[0.03]';

            const tokens = tokenizeCodeLine(rawLine, file.language);

            return (
              <div
                key={lineNum}
                ref={(el) => {
                  lineRefs.current[lineNum] = el;
                }}
                onClick={() => {
                  if (topFinding) onSelectFinding(topFinding);
                }}
                className={`flex items-start px-2 sm:px-3 min-h-[24px] ${bgClass} ${
                  topFinding ? 'cursor-pointer' : ''
                }`}
              >
                <span className="w-10 sm:w-12 pr-3 text-right select-none text-[11px] text-zinc-400 dark:text-zinc-600 tabular-nums shrink-0">
                  {lineNum}
                </span>
                <span className="w-5 shrink-0 flex items-center justify-center pt-1">
                  {topFinding && (
                    <span title={`${topFinding.severity.toUpperCase()}: ${topFinding.title}`}>
                      <ShieldAlert
                        className={`w-3.5 h-3.5 ${BADGE_COLOR_BY_SEVERITY[topFinding.severity]}`}
                      />
                    </span>
                  )}
                </span>
                <code className="flex-1 whitespace-pre overflow-x-visible">
                  {tokens.map((tok, tIdx) => (
                    <span key={tIdx} className={tok.className}>
                      {tok.text}
                    </span>
                  ))}
                </code>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface FixDiffPreviewCardProps {
  fix: CodeFixSuggestion;
  onConfirmApply: (fix: CodeFixSuggestion) => void;
  onDiscard: () => void;
}

export const FixDiffPreviewCard: React.FC<FixDiffPreviewCardProps> = ({
  fix,
  onConfirmApply,
  onDiscard,
}) => {
  const beforeLines = fix.originalSnippet.split(/\r?\n/);
  const afterLines = fix.fixedSnippet.split(/\r?\n/);

  return (
    <div className="border-t border-zinc-200/85 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#1a1a1f] p-3.5 space-y-3 shrink-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-white">
            <span>Suggested Fix Preview</span>
            <span className="font-mono-dev text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
              {fix.filePath}:{fix.startLine}–{fix.endLine}
            </span>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-1 leading-relaxed">
            {fix.explanation}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onDiscard}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Discard</span>
          </button>
          <button
            type="button"
            onClick={() => onConfirmApply(fix)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Confirm & Apply Fix</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 font-mono-dev text-[11.5px] leading-5">
        <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] overflow-x-auto p-2.5">
          <p className="text-[10px] font-sans font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400 mb-1">
            Before (Lines {fix.startLine}–{fix.endLine})
          </p>
          {beforeLines.map((ln, idx) => (
            <div key={idx} className="whitespace-pre text-rose-800 dark:text-rose-200">
              <span className="select-none opacity-60 mr-2">-</span>
              {ln}
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] overflow-x-auto p-2.5">
          <p className="text-[10px] font-sans font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">
            After (Proposed Change)
          </p>
          {afterLines.map((ln, idx) => (
            <div key={idx} className="whitespace-pre text-emerald-900 dark:text-emerald-200">
              <span className="select-none opacity-60 mr-2">+</span>
              {ln}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
