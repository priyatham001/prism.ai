import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Pencil,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  CodeFinding,
  CodeFindingSeverity,
  CodeFixSuggestion,
  CodeProjectFile,
} from '../../types/contracts';

interface SyntaxToken {
  text: string;
  className: string;
}

const KEYWORD_SET = new Set([
  // JS / TS
  'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'async', 'await',
  'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'try',
  'catch', 'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface', 'type',
  'enum', 'public', 'private', 'protected', 'readonly', 'typeof', 'instanceof', 'in', 'of', 'as',
  'true', 'false', 'null', 'undefined', 'void', 'this', 'super', 'static', 'abstract',
  // Python
  'def', 'elif', 'except', 'raise', 'with', 'pass', 'lambda', 'yield', 'None', 'True', 'False',
  'and', 'or', 'not', 'is', 'global', 'nonlocal', 'assert',
  // C / C++ / Java / Rust / Go
  'int', 'char', 'float', 'double', 'long', 'short', 'unsigned', 'signed', 'bool', 'boolean',
  'struct', 'union', 'typedef', 'sizeof', 'namespace', 'using', 'template', 'typename',
  'virtual', 'override', 'nullptr', 'auto', 'inline', 'extern', 'volatile', 'package',
  'final', 'synchronized', 'throws', 'fn', 'mut', 'pub', 'impl', 'trait', 'match', 'loop',
  'crate', 'mod', 'use', 'where', 'func', 'chan', 'defer', 'go', 'select', 'range', 'map',
  // SQL
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'SET', 'DELETE', 'JOIN', 'LEFT',
  'RIGHT', 'INNER', 'ON', 'LIMIT', 'ORDER', 'BY', 'GROUP', 'HAVING', 'CREATE', 'TABLE',
  'ALTER', 'DROP', 'VALUES', 'AS', 'DISTINCT', 'AND', 'OR', 'NOT', 'NULL',
]);

const TOKEN_REGEX =
  /(\/\/.*$|#include\b.*$|#define\b.*$|#.*$|`(?:\\.|[^`])*`|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|<\/?[A-Za-z][A-Za-z0-9:-]*|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/;

export function tokenizeCodeLine(line: string, language: string): SyntaxToken[] {
  if (!line) return [{ text: ' ', className: '' }];
  const tokens: SyntaxToken[] = [];
  let rest = line;
  const isPythonOrShell =
    language === 'python' ||
    language === 'bash' ||
    language === 'yaml' ||
    language === 'dockerfile';
  const isCFamily = language === 'c' || language === 'cpp';

  while (rest.length > 0) {
    const match = rest.match(TOKEN_REGEX);
    if (!match || match.index === undefined) {
      tokens.push({ text: rest, className: 'text-zinc-800 dark:text-[#F4F6F8]' });
      break;
    }

    if (match.index > 0) {
      tokens.push({
        text: rest.slice(0, match.index),
        className: 'text-zinc-600 dark:text-[#9BA4B0]',
      });
    }

    const tok = match[0];
    if (isCFamily && (tok.startsWith('#include') || tok.startsWith('#define'))) {
      tokens.push({
        text: rest.slice(match.index),
        className: 'text-violet-600 dark:text-violet-400',
      });
      break;
    }
    if (tok.startsWith('//') || (isPythonOrShell && tok.startsWith('#'))) {
      tokens.push({
        text: rest.slice(match.index),
        className: 'text-zinc-400 dark:text-zinc-500 italic',
      });
      break;
    }
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      tokens.push({ text: tok, className: 'text-emerald-700 dark:text-emerald-300' });
    } else if (tok.startsWith('<')) {
      tokens.push({ text: tok, className: 'text-rose-600 dark:text-rose-400' });
    } else if (/^(?:0x|\d)/.test(tok)) {
      tokens.push({ text: tok, className: 'text-amber-700 dark:text-amber-300' });
    } else if (KEYWORD_SET.has(tok)) {
      tokens.push({ text: tok, className: 'text-sky-700 dark:text-sky-300 font-medium' });
    } else if (/^[A-Z]/.test(tok)) {
      tokens.push({ text: tok, className: 'text-teal-700 dark:text-teal-300' });
    } else {
      tokens.push({ text: tok, className: 'text-zinc-900 dark:text-[#F4F6F8]' });
    }

    rest = rest.slice(match.index + tok.length);
  }

  return tokens;
}

function computeFoldRanges(lines: string[], language: string): Map<number, number> {
  const ranges = new Map<number, number>();
  if (language === 'python') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:async\s+def|def|class)\s+\w+.*:\s*(?:#.*)?$/.test(line)) {
        const baseIndent = line.search(/\S/);
        let end = i + 1;
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j];
          if (!next.trim()) continue;
          const indent = next.search(/\S/);
          if (indent <= baseIndent) break;
          end = j + 1;
        }
        if (end - (i + 1) >= 2) {
          ranges.set(i + 1, end);
        }
      }
    }
    return ranges;
  }

  const stack: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const stripped = lines[i].replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '');
    for (let c = 0; c < stripped.length; c += 1) {
      if (stripped[c] === '{') {
        stack.push(i + 1);
      } else if (stripped[c] === '}' && stack.length > 0) {
        const startLine = stack.pop()!;
        const endLine = i + 1;
        if (endLine - startLine >= 2 && !ranges.has(startLine)) {
          ranges.set(startLine, endLine);
        }
      }
    }
  }
  return ranges;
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
  onToggleEditMode: () => void;
  onChangeContent: (nextContent: string) => void;
  onSelectFinding: (finding: CodeFinding) => void;
  onDropFiles?: (files: FileList | File[]) => void;
}

export const CodeEditorCanvas: React.FC<CodeEditorCanvasProps> = ({
  file,
  findings,
  selectedFindingId,
  highlightLine,
  editMode,
  onToggleEditMode,
  onChangeContent,
  onSelectFinding,
  onDropFiles,
}) => {
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [foldedStarts, setFoldedStarts] = useState<Record<number, boolean>>({});
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  const lines = useMemo(() => file.content.split(/\r?\n/), [file.content]);
  const foldRanges = useMemo(
    () => computeFoldRanges(lines, file.language),
    [lines, file.language],
  );

  // Reset folds on file switch
  useEffect(() => {
    setFoldedStarts({});
  }, [file.path]);

  // Compute matching line numbers for in-file search
  const matchingLines = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [];
    const hits: number[] = [];
    lines.forEach((ln, idx) => {
      if (ln.toLowerCase().includes(q)) {
        hits.push(idx + 1);
      }
    });
    return hits;
  }, [lines, findQuery]);

  const activeSearchLine =
    matchingLines.length > 0
      ? matchingLines[activeMatchIdx % matchingLines.length]
      : null;

  useEffect(() => {
    setActiveMatchIdx(0);
  }, [findQuery, file.path]);

  // Unfold parent regions if target highlightLine or activeSearchLine falls inside a fold
  useEffect(() => {
    const targetLine = activeSearchLine || highlightLine;
    if (!targetLine || editMode) return;
    setFoldedStarts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [start, end] of foldRanges.entries()) {
        if (prev[start] && targetLine > start && targetLine <= end) {
          delete next[start];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    const el = lineRefs.current[targetLine];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightLine, activeSearchLine, file.path, editMode, foldRanges]);

  // Ctrl+F / Cmd+F inside editor container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
        window.setTimeout(() => findInputRef.current?.focus(), 20);
      } else if (e.key === 'Escape' && findOpen) {
        setFindOpen(false);
      }
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [findOpen]);

  const findingsByLine = useMemo(() => {
    const map = new Map<number, CodeFinding[]>();
    for (const f of findings) {
      if (f.filePath !== file.path) continue;
      for (let ln = f.startLine; ln <= f.endLine; ln += 1) {
        const arr = map.get(ln) || [];
        arr.push(f);
        map.set(ln, arr);
      }
    }
    return map;
  }, [findings, file.path]);

  // Calculate hidden lines caused by folded blocks
  const hiddenLines = useMemo(() => {
    const hidden = new Set<number>();
    for (const [startStr, isFolded] of Object.entries(foldedStarts)) {
      if (!isFolded) continue;
      const start = Number(startStr);
      const end = foldRanges.get(start);
      if (!end) continue;
      for (let ln = start + 1; ln <= end; ln += 1) {
        hidden.add(ln);
      }
    }
    return hidden;
  }, [foldedStarts, foldRanges]);

  const toggleFold = (startLine: number) => {
    setFoldedStarts((prev) => ({
      ...prev,
      [startLine]: !prev[startLine],
    }));
  };

  const renderLineTokensWithHighlight = (rawLine: string, language: string) => {
    const tokens = tokenizeCodeLine(rawLine, language);
    const q = findOpen ? findQuery.trim().toLowerCase() : '';
    if (!q) {
      return tokens.map((tok, tIdx) => (
        <span key={tIdx} className={tok.className}>
          {tok.text}
        </span>
      ));
    }

    return tokens.map((tok, tIdx) => {
      const lowerText = tok.text.toLowerCase();
      if (!lowerText.includes(q)) {
        return (
          <span key={tIdx} className={tok.className}>
            {tok.text}
          </span>
        );
      }
      const parts: React.ReactNode[] = [];
      let cursor = 0;
      let matchPos = lowerText.indexOf(q, cursor);
      let partKey = 0;
      while (matchPos !== -1) {
        if (matchPos > cursor) {
          parts.push(
            <span key={partKey++} className={tok.className}>
              {tok.text.slice(cursor, matchPos)}
            </span>,
          );
        }
        parts.push(
          <mark
            key={partKey++}
            className="bg-amber-400/35 text-amber-950 dark:text-amber-100 rounded-xs px-0.5"
          >
            {tok.text.slice(matchPos, matchPos + q.length)}
          </mark>,
        );
        cursor = matchPos + q.length;
        matchPos = lowerText.indexOf(q, cursor);
      }
      if (cursor < tok.text.length) {
        parts.push(
          <span key={partKey++} className={tok.className}>
            {tok.text.slice(cursor)}
          </span>,
        );
      }
      return <React.Fragment key={tIdx}>{parts}</React.Fragment>;
    });
  };

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      onDragOver={(e) => {
        if (!onDropFiles) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!onDropFiles) return;
        e.preventDefault();
        setDragOver(false);
      }}
      onDrop={(e) => {
        if (!onDropFiles) return;
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          onDropFiles(e.dataTransfer.files);
        }
      }}
      className={`flex flex-col h-full min-h-0 outline-none ${
        dragOver ? 'ring-2 ring-inset ring-sky-500/50' : ''
      }`}
    >
      {/* Subbar: File Metadata + Search + Read/Edit Toggle */}
      <div className="px-3.5 py-2 border-b border-zinc-200/75 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#111419] flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono-dev text-zinc-800 dark:text-[#F4F6F8] truncate">
            {file.path}
          </span>
          <span className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] shrink-0 tabular-nums uppercase">
            {lines.length} lines · {file.language}
          </span>
          {file.changed && (
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
              Modified
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!editMode && (
            <button
              type="button"
              onClick={() => {
                const next = !findOpen;
                setFindOpen(next);
                if (next) window.setTimeout(() => findInputRef.current?.focus(), 20);
              }}
              title="Find in file (Ctrl+F)"
              aria-label="Find in file"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                findOpen
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-600 dark:text-sky-300'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
              }`}
            >
              <Search className="w-3 h-3" />
              <span className="hidden sm:inline">Find</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleEditMode}
            title={editMode ? 'Switch to highlighted code view' : 'Edit file in workspace'}
            aria-label={editMode ? 'View highlighted code' : 'Edit code'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
              editMode
                ? 'bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10]'
                : 'border border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#171B22]'
            }`}
          >
            <Pencil className="w-3 h-3" />
            <span>{editMode ? 'View Highlighted' : 'Edit Code'}</span>
          </button>
        </div>
      </div>

      {/* In-File Find Bar */}
      {findOpen && !editMode && (
        <div className="px-3.5 py-1.5 border-b border-zinc-200/75 dark:border-[#272D36] bg-white dark:bg-[#171B22] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-zinc-400 dark:text-[#9BA4B0] shrink-0" />
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matchingLines.length > 0) {
                  e.preventDefault();
                  setActiveMatchIdx((idx) =>
                    e.shiftKey
                      ? (idx - 1 + matchingLines.length) % matchingLines.length
                      : (idx + 1) % matchingLines.length,
                  );
                }
              }}
              placeholder="Find text, variable, or function in current file..."
              aria-label="Find in current file"
              className="w-full bg-transparent text-xs text-zinc-900 dark:text-[#F4F6F8] placeholder:text-zinc-400 dark:placeholder:text-[#9BA4B0]/70 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] tabular-nums text-zinc-500 dark:text-[#9BA4B0]">
              {matchingLines.length > 0
                ? `${(activeMatchIdx % matchingLines.length) + 1} / ${matchingLines.length}`
                : findQuery.trim()
                  ? '0 matches'
                  : 'Type to search'}
            </span>
            <button
              type="button"
              disabled={matchingLines.length === 0}
              onClick={() =>
                setActiveMatchIdx(
                  (idx) => (idx - 1 + matchingLines.length) % matchingLines.length,
                )
              }
              title="Previous match"
              aria-label="Previous match"
              className="p-1 rounded hover:bg-zinc-200/70 dark:hover:bg-[#111419] disabled:opacity-40 cursor-pointer"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={matchingLines.length === 0}
              onClick={() => setActiveMatchIdx((idx) => (idx + 1) % matchingLines.length)}
              title="Next match"
              aria-label="Next match"
              className="p-1 rounded hover:bg-zinc-200/70 dark:hover:bg-[#111419] disabled:opacity-40 cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setFindOpen(false);
                setFindQuery('');
              }}
              title="Close find bar"
              aria-label="Close find bar"
              className="p-1 rounded hover:bg-zinc-200/70 dark:hover:bg-[#111419] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {editMode ? (
        <div className="flex-1 min-h-0 flex bg-white dark:bg-[#0B0D10] overflow-hidden">
          {/* Line numbers gutter during editing */}
          <div
            aria-hidden="true"
            className="w-12 py-4 pr-2.5 text-right select-none font-mono-dev text-[11px] leading-6 text-zinc-400 dark:text-zinc-600 bg-zinc-50/70 dark:bg-[#111419] border-r border-zinc-200/70 dark:border-[#272D36] overflow-hidden shrink-0"
          >
            {lines.map((_, i) => (
              <div key={i + 1}>{i + 1}</div>
            ))}
          </div>
          <textarea
            value={file.content}
            onChange={(e) => onChangeContent(e.target.value)}
            spellCheck={false}
            aria-label={`Edit ${file.path}`}
            className="flex-1 w-full h-full p-4 bg-transparent font-mono-dev text-[12.5px] leading-6 text-zinc-900 dark:text-[#F4F6F8] resize-none focus:outline-none overflow-auto"
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto bg-white dark:bg-[#0B0D10] font-mono-dev text-[12.5px] leading-6 py-2">
          {lines.map((rawLine, idx) => {
            const lineNum = idx + 1;
            if (hiddenLines.has(lineNum)) return null;

            const foldEnd = foldRanges.get(lineNum);
            const isFolded = Boolean(foldedStarts[lineNum]);

            const lineFindings = findingsByLine.get(lineNum) || [];
            const topFinding = lineFindings[0];
            const isSearchHit = activeSearchLine === lineNum;
            const isSelected = Boolean(
              isSearchHit ||
                (highlightLine && highlightLine === lineNum) ||
                lineFindings.some((f) => f.id === selectedFindingId),
            );
            const bgClass = isSelected
              ? 'bg-amber-500/18 ring-1 ring-inset ring-amber-500/35'
              : topFinding
                ? LINE_BG_BY_SEVERITY[topFinding.severity]
                : 'hover:bg-zinc-100/70 dark:hover:bg-[#171B22]/60';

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
                <span className="w-9 sm:w-11 pr-2 text-right select-none text-[11px] text-zinc-400 dark:text-zinc-600 tabular-nums shrink-0">
                  {lineNum}
                </span>

                {/* Code Folding Toggle */}
                <span className="w-5 shrink-0 flex items-center justify-center pt-1">
                  {foldEnd ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFold(lineNum);
                      }}
                      title={
                        isFolded
                          ? `Expand lines ${lineNum + 1}-${foldEnd}`
                          : `Collapse lines ${lineNum + 1}-${foldEnd}`
                      }
                      aria-label={isFolded ? 'Expand code block' : 'Collapse code block'}
                      className="text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
                    >
                      {isFolded ? (
                        <ChevronRight className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  ) : null}
                </span>

                {/* Finding Indicator */}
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
                  {renderLineTokensWithHighlight(rawLine, file.language)}
                  {isFolded && foldEnd && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFold(lineNum);
                      }}
                      className="ml-2 px-1.5 py-0.2 rounded border border-zinc-300 dark:border-[#272D36] bg-zinc-100 dark:bg-[#171B22] text-[10.5px] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
                    >
                      ... {foldEnd - lineNum} folded lines
                    </button>
                  )}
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
    <div className="border-t border-zinc-200/85 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3.5 space-y-3 shrink-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
            <span>Suggested Fix Preview</span>
            <span className="font-mono-dev text-[11px] font-normal text-zinc-500 dark:text-[#9BA4B0]">
              {fix.filePath}:{fix.startLine}–{fix.endLine}
            </span>
          </div>
          <p className="text-xs text-zinc-600 dark:text-[#9BA4B0] mt-1 leading-relaxed">
            {fix.explanation}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onDiscard}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#111419] cursor-pointer"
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
