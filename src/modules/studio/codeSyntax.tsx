import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  GitCompare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  Eye,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  ThumbsDown,
  X,
} from 'lucide-react';
import type {
  CodeFinding,
  CodeFindingSeverity,
  CodeFixSuggestion,
  CodeProjectFile,
} from '../../types/contracts';
import {
  buildSplitDiffRows,
  computeLineDiff,
} from './findingExplanations';
import { validatePatchBeforeApply } from './repairUtils';
import {
  collectDroppedFilesFromDataTransfer,
  type UploadedFileEntry,
} from './ImportModals';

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
  isDirty?: boolean;
  verifiedFixedIds?: Set<string>;
  canPreview?: boolean;
  previewOpen?: boolean;
  onTogglePreview?: () => void;
  onSaveFile?: () => void;
  onToggleEditMode: () => void;
  onChangeContent: (nextContent: string) => void;
  onSelectFinding: (finding: CodeFinding) => void;
  onDropFiles?: (files: FileList | File[] | UploadedFileEntry[]) => void;
}

export const CodeEditorCanvas: React.FC<CodeEditorCanvasProps> = ({
  file,
  findings,
  selectedFindingId,
  highlightLine,
  editMode,
  isDirty = false,
  verifiedFixedIds,
  canPreview = false,
  previewOpen = false,
  onTogglePreview,
  onSaveFile,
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
  const [dropRipple, setDropRipple] = useState<{ id: number; x: number; y: number } | null>(null);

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

  // Ctrl+F / Cmd+F and Ctrl+S / Cmd+S inside editor container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
        window.setTimeout(() => findInputRef.current?.focus(), 20);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (onSaveFile) {
          e.preventDefault();
          onSaveFile();
        }
      } else if (e.key === 'Escape' && findOpen) {
        setFindOpen(false);
      }
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [findOpen, onSaveFile]);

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
        const box = containerRef.current?.getBoundingClientRect();
        if (box) {
          setDropRipple({
            id: Date.now(),
            x: Math.max(24, Math.min(box.width - 24, e.clientX - box.left)),
            y: Math.max(24, Math.min(box.height - 24, e.clientY - box.top)),
          });
          window.setTimeout(() => setDropRipple(null), 740);
        }
        void collectDroppedFilesFromDataTransfer(e.dataTransfer).then((entries) => {
          if (entries.length > 0) {
            onDropFiles(entries);
          }
        });
      }}
      className={`relative flex flex-col h-full min-h-0 outline-none ${
        dragOver ? 'bg-sky-500/[0.03]' : ''
      }`}
    >
      {dropRipple && (
        <span
          key={dropRipple.id}
          aria-hidden="true"
          className="prism-drop-ripple z-30"
          style={{ left: `${dropRipple.x}px`, top: `${dropRipple.y}px` }}
        />
      )}

      {dragOver && (
        <div className="pointer-events-none absolute inset-1.5 z-30 rounded-2xl p-[1.5px] prism-dropzone-rainbow-border shadow-[0_0_28px_-6px_rgba(99,102,241,0.45)]">
          <div className="w-full h-full rounded-[14.5px] flex items-center justify-center bg-sky-50/85 dark:bg-[#0f1422]/86 backdrop-blur-[2px]">
            <div className="rounded-xl border border-indigo-400/40 bg-white/95 dark:bg-[#171B22]/95 px-4 py-2.5 text-xs font-medium text-indigo-700 dark:text-sky-200 shadow-lg">
              Drop source files, folders, or .zip archives to add to Code Workspace
            </div>
          </div>
        </div>
      )}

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

          {canPreview && onTogglePreview && (
            <button
              type="button"
              onClick={onTogglePreview}
              title="Toggle sandboxed live preview"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                previewOpen
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-600 dark:text-sky-300'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8]'
              }`}
            >
              <Eye className="w-3 h-3" />
              <span className="hidden sm:inline">{previewOpen ? 'Hide Preview' : 'Preview'}</span>
            </button>
          )}

          {onSaveFile && (isDirty || file.changed || editMode) && (
            <button
              type="button"
              onClick={onSaveFile}
              title="Save changes in Studio (Ctrl+S)"
              aria-label="Save file"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                isDirty || file.changed
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-500 dark:text-[#9BA4B0]'
              }`}
            >
              <Save className="w-3 h-3" />
              <span>Save</span>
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
            const topResolved = Boolean(topFinding && verifiedFixedIds?.has(topFinding.id));
            const isSearchHit = activeSearchLine === lineNum;
            const isSelected = Boolean(
              isSearchHit ||
                (highlightLine && highlightLine === lineNum) ||
                lineFindings.some((f) => f.id === selectedFindingId),
            );
            const bgClass = isSelected
              ? 'bg-amber-500/16 ring-1 ring-inset ring-amber-500/35'
              : topFinding
                ? topResolved
                  ? 'bg-emerald-500/[0.06] hover:bg-emerald-500/[0.1]'
                  : LINE_BG_BY_SEVERITY[topFinding.severity]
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
                    <span
                      title={
                        topResolved
                          ? `VERIFIED FIXED: ${topFinding.title}`
                          : `${topFinding.severity.toUpperCase()}: ${topFinding.title}`
                      }
                    >
                      {topResolved ? (
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <ShieldAlert
                          className={`w-3.5 h-3.5 ${BADGE_COLOR_BY_SEVERITY[topFinding.severity]}`}
                        />
                      )}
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
  finding?: CodeFinding | null;
  currentFiles?: CodeProjectFile[];
  baseContentSha?: string | null;
  regenerating?: boolean;
  onConfirmApply: (fix: CodeFixSuggestion) => void;
  onRegenerate?: (fix: CodeFixSuggestion) => void;
  onReject?: (fix: CodeFixSuggestion) => void;
  onDiscard: () => void;
}

export const FixDiffPreviewCard: React.FC<FixDiffPreviewCardProps> = ({
  fix,
  finding = null,
  currentFiles,
  baseContentSha = null,
  regenerating = false,
  onConfirmApply,
  onRegenerate,
  onReject,
  onDiscard,
}) => {
  const validation = fix.validation;
  const preCheck = useMemo(() => {
    if (currentFiles && currentFiles.length > 0) {
      return validatePatchBeforeApply({ fix, finding, currentFiles, baseContentSha });
    }
    return {
      valid: validation ? validation.valid : true,
      errors: validation ? validation.errors : [],
      stale: false,
    };
  }, [baseContentSha, currentFiles, finding, fix, validation]);
  const syntaxInvalid = !preCheck.valid;
  const combinedErrors = preCheck.errors;

  return (
    <div
      data-testid="fix-diff-preview-card"
      className="border-t border-zinc-200/85 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3.5 space-y-2.5 shrink-0 max-h-[320px] overflow-y-auto"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
            <span>AI Repair Diff Preview</span>
            <span className="font-mono-dev text-[11px] font-normal text-zinc-500 dark:text-[#9BA4B0]">
              {fix.filePath}:{fix.startLine}–{fix.endLine}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-zinc-200/75 dark:bg-[#0B0D10] border border-zinc-300/60 dark:border-[#272D36] text-[10px] font-medium text-zinc-700 dark:text-[#9BA4B0]">
              {fix.model} · {(fix.durationMs / 1000).toFixed(2)}s
            </span>
            {typeof fix.attempt === 'number' && fix.attempt > 1 && (
              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 text-[10px] font-medium">
                Attempt #{fix.attempt}
              </span>
            )}
            {validation && (
              <span
                title={validation.checks.join(' · ')}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                  validation.valid
                    ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300'
                }`}
              >
                {validation.valid ? (
                  <ShieldCheck className="w-3 h-3" />
                ) : (
                  <AlertTriangle className="w-3 h-3" />
                )}
                <span>{validation.valid ? 'Syntax Validated' : 'Syntax Error'}</span>
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-600 dark:text-[#9BA4B0] mt-1 leading-relaxed">
            {fix.explanation}
          </p>
          {fix.whyFixWorks && (
            <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-0.5 leading-relaxed">
              Why this fix works: {fix.whyFixWorks}
            </p>
          )}
          {validation && validation.errors.length > 0 && (
            <div className="mt-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
              {validation.errors.join(' · ')} Please regenerate the fix before applying.
            </div>
          )}
          {validation && validation.warnings.length > 0 && validation.valid && (
            <div className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-200">
              {validation.warnings.join(' · ')}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onReject && (
            <button
              type="button"
              disabled={regenerating}
              onClick={() => onReject(fix)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 cursor-pointer disabled:opacity-45"
            >
              <ThumbsDown className="w-3.5 h-3.5" />
              <span>Reject Fix</span>
            </button>
          )}
          {onRegenerate && (
            <button
              type="button"
              disabled={regenerating}
              onClick={() => onRegenerate(fix)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer disabled:opacity-45"
            >
              {regenerating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>{regenerating ? 'Regenerating...' : 'Regenerate Fix'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onDiscard}
            aria-label="Close diff preview"
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-[#F4F6F8] hover:bg-zinc-200/60 dark:hover:bg-[#111419] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close</span>
          </button>
          <button
            type="button"
            data-testid="apply-fix-preview-button"
            disabled={regenerating || syntaxInvalid}
            onClick={() => onConfirmApply(fix)}
            title={
              syntaxInvalid
                ? 'Apply blocked: patch failed mandatory syntax or workspace validation. Regenerate first.'
                : 'Apply patch to Repaired Workspace (original file stays preserved)'
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Apply Fix</span>
          </button>
        </div>
      </div>

      <LineDiffViewer
        originalSnippet={fix.originalSnippet}
        fixedSnippet={fix.fixedSnippet}
        startLine={fix.startLine}
        endLine={fix.endLine}
        language={fix.validation?.language || 'typescript'}
        mode="split"
      />
    </div>
  );
};

interface FileComparisonModalProps {
  open: boolean;
  filePath: string;
  originalContent: string;
  repairedContent: string;
  onClose: () => void;
  onRevertFile?: () => void;
  onDownloadRepaired?: () => void;
}

export const FileComparisonModal: React.FC<FileComparisonModalProps> = ({
  open,
  filePath,
  originalContent,
  repairedContent,
  onClose,
  onRevertFile,
  onDownloadRepaired,
}) => {
  if (!open) return null;

  const origLines = originalContent.replace(/\r\n/g, '\n').split('\n');
  const repLines = repairedContent.replace(/\r\n/g, '\n').split('\n');
  const maxRows = Math.max(origLines.length, repLines.length);

  return (
    <div
      data-testid="file-comparison-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-5xl max-h-[86vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#272D36] flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
              Original vs Repaired Workspace — {filePath}
            </h3>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0]">
              Original imported files remain untouched in the snapshot. Only Repaired Workspace files reflect approved patches.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRevertFile && (
              <button
                type="button"
                onClick={onRevertFile}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-xs font-medium hover:bg-amber-500/20 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Revert File to Original</span>
              </button>
            )}
            {onDownloadRepaired && (
              <button
                type="button"
                onClick={onDownloadRepaired}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Corrected File</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close file comparison"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-3 grid grid-cols-1 lg:grid-cols-2 gap-3 font-mono-dev text-[11.5px] leading-5 bg-zinc-50 dark:bg-[#0B0D10]">
          <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-2.5 overflow-x-auto">
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#9BA4B0] mb-1.5">
              Original Snapshot ({origLines.length} lines)
            </p>
            {origLines.map((ln, idx) => {
              const changed = repLines[idx] !== ln;
              return (
                <div
                  key={idx}
                  className={`flex items-start whitespace-pre px-1 rounded ${
                    changed ? 'bg-rose-500/10 text-rose-800 dark:text-rose-200' : 'text-zinc-700 dark:text-[#F4F6F8]/85'
                  }`}
                >
                  <span className="select-none opacity-45 w-8 shrink-0 text-right pr-2 tabular-nums">
                    {idx + 1}
                  </span>
                  <span>{ln}</span>
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-2.5 overflow-x-auto">
            <p className="text-[10px] font-sans font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1.5">
              Repaired Workspace ({repLines.length} lines · {maxRows} max)
            </p>
            {repLines.map((ln, idx) => {
              const changed = origLines[idx] !== ln;
              return (
                <div
                  key={idx}
                  className={`flex items-start whitespace-pre px-1 rounded ${
                    changed ? 'bg-emerald-500/12 text-emerald-900 dark:text-emerald-200' : 'text-zinc-700 dark:text-[#F4F6F8]/85'
                  }`}
                >
                  <span className="select-none opacity-45 w-8 shrink-0 text-right pr-2 tabular-nums">
                    {idx + 1}
                  </span>
                  <span>{ln}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

interface LineDiffViewerProps {
  originalSnippet: string;
  fixedSnippet: string;
  startLine: number;
  endLine: number;
  language?: string;
  mode?: 'split' | 'unified';
  contextBefore?: Array<{ lineNumber: number; text: string }>;
  contextAfter?: Array<{ lineNumber: number; text: string }>;
  onViewFullDiff?: () => void;
}

function renderHighlightedCode(text: string, language: string) {
  const tokens = tokenizeCodeLine(text, language);
  return tokens.map((tok, idx) => (
    <span key={idx} className={tok.className}>
      {tok.text}
    </span>
  ));
}

export const LineDiffViewer: React.FC<LineDiffViewerProps> = ({
  originalSnippet,
  fixedSnippet,
  startLine,
  endLine,
  language = 'typescript',
  mode = 'unified',
  contextBefore = [],
  contextAfter = [],
  onViewFullDiff,
}) => {
  const [copiedFixed, setCopiedFixed] = useState(false);
  const unifiedRows = useMemo(
    () => computeLineDiff(originalSnippet, fixedSnippet, startLine),
    [originalSnippet, fixedSnippet, startLine],
  );
  const splitRows = useMemo(() => buildSplitDiffRows(unifiedRows), [unifiedRows]);
  const removedCount = unifiedRows.filter((r) => r.kind === 'removed').length;
  const addedCount = unifiedRows.filter((r) => r.kind === 'added').length;

  const handleCopyFixed = async () => {
    try {
      await navigator.clipboard.writeText(fixedSnippet);
      setCopiedFixed(true);
      window.setTimeout(() => setCopiedFixed(false), 1800);
    } catch {
      // Ignore clipboard denial in restricted environments
    }
  };

  const toolbar = (
    <div className="px-2.5 py-1.5 border-b border-zinc-200/80 dark:border-[#272D36] text-[10.5px] font-sans text-zinc-500 dark:text-[#9BA4B0] flex flex-wrap items-center justify-between gap-2 bg-zinc-100/70 dark:bg-[#0F131A]">
      <div className="flex items-center gap-2">
        <span className="font-medium text-zinc-700 dark:text-[#D5DCE6]">
          {mode === 'split' ? 'Side-by-Side Diff' : 'Unified Diff'} ? Lines {startLine}–{endLine}
        </span>
        <span className="tabular-nums font-mono-dev">
          <span className="text-rose-600 dark:text-rose-400">-{removedCount}</span>{' '}
          <span className="text-emerald-600 dark:text-emerald-400">+{addedCount}</span>
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handleCopyFixed()}
          aria-label="Copy fixed code"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 dark:border-[#2A313D] bg-white dark:bg-[#141923] text-zinc-700 dark:text-[#E6EBF2] hover:bg-zinc-100 dark:hover:bg-[#1C222D] text-[10px] font-medium cursor-pointer"
        >
          {copiedFixed ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          <span>{copiedFixed ? 'Copied' : 'Copy Fixed Code'}</span>
        </button>
        {onViewFullDiff && (
          <button
            type="button"
            onClick={onViewFullDiff}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 dark:border-[#2A313D] bg-white dark:bg-[#141923] text-zinc-700 dark:text-[#E6EBF2] hover:bg-zinc-100 dark:hover:bg-[#1C222D] text-[10px] font-medium cursor-pointer"
          >
            <GitCompare className="w-3 h-3" />
            <span>View Full Diff</span>
          </button>
        )}
      </div>
    </div>
  );

  if (mode === 'split') {
    return (
      <div
        data-testid="code-diff-viewer"
        className="rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#0B0D10] overflow-hidden"
      >
        {toolbar}
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80 dark:divide-[#272D36] font-mono-dev text-[11px] leading-5">
          <div className="overflow-x-auto bg-zinc-50/40 dark:bg-[#0B0D10]">
            <p className="px-2.5 py-1 border-b border-zinc-200/60 dark:border-[#1E242E] text-[9.5px] font-sans font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400 bg-rose-500/[0.04]">
              BEFORE FIX (Original)
            </p>
            <div className="py-1">
              {contextBefore.map((ctx) => (
                <div key={`ctxb-l-${ctx.lineNumber}`} className="flex items-start whitespace-pre px-2 text-zinc-500 dark:text-[#8E98A8]">
                  <span className="select-none opacity-60 w-7 shrink-0 text-right pr-2 tabular-nums">{ctx.lineNumber}</span>
                  <span className="select-none opacity-40 mr-1.5"> </span>
                  <span>{renderHighlightedCode(ctx.text, language)}</span>
                </div>
              ))}
              {splitRows.map((row, idx) => {
                const isRemoved = row.left.kind === 'removed';
                const isEmpty = row.left.kind === 'empty';
                return (
                  <div
                    key={`l-${idx}`}
                    className={`flex items-start whitespace-pre px-2 ${
                      isRemoved
                        ? 'bg-rose-500/12 text-rose-900 dark:text-rose-200'
                        : isEmpty
                          ? 'bg-zinc-100/50 dark:bg-[#0E1117]/60 text-transparent'
                          : 'text-zinc-700 dark:text-[#C8D0DC]'
                    }`}
                  >
                    <span className="select-none opacity-55 w-7 shrink-0 text-right pr-2 tabular-nums">
                      {row.left.line ?? ''}
                    </span>
                    <span className="select-none opacity-75 mr-1.5 text-rose-600 dark:text-rose-400">
                      {isRemoved ? '-' : ' '}
                    </span>
                    <span>{isEmpty ? ' ' : renderHighlightedCode(row.left.text, language)}</span>
                  </div>
                );
              })}
              {contextAfter.map((ctx) => (
                <div key={`ctxa-l-${ctx.lineNumber}`} className="flex items-start whitespace-pre px-2 text-zinc-500 dark:text-[#8E98A8]">
                  <span className="select-none opacity-60 w-7 shrink-0 text-right pr-2 tabular-nums">{ctx.lineNumber}</span>
                  <span className="select-none opacity-40 mr-1.5"> </span>
                  <span>{renderHighlightedCode(ctx.text, language)}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto bg-zinc-50/40 dark:bg-[#0B0D10]">
            <p className="px-2.5 py-1 border-b border-zinc-200/60 dark:border-[#1E242E] text-[9.5px] font-sans font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 bg-emerald-500/[0.04]">
              AFTER FIX (Proposed Corrected Code)
            </p>
            <div className="py-1">
              {contextBefore.map((ctx) => (
                <div key={`ctxb-r-${ctx.lineNumber}`} className="flex items-start whitespace-pre px-2 text-zinc-500 dark:text-[#8E98A8]">
                  <span className="select-none opacity-60 w-7 shrink-0 text-right pr-2 tabular-nums">{ctx.lineNumber}</span>
                  <span className="select-none opacity-40 mr-1.5"> </span>
                  <span>{renderHighlightedCode(ctx.text, language)}</span>
                </div>
              ))}
              {splitRows.map((row, idx) => {
                const isAdded = row.right.kind === 'added';
                const isEmpty = row.right.kind === 'empty';
                return (
                  <div
                    key={`r-${idx}`}
                    className={`flex items-start whitespace-pre px-2 ${
                      isAdded
                        ? 'bg-emerald-500/12 text-emerald-900 dark:text-emerald-200'
                        : isEmpty
                          ? 'bg-zinc-100/50 dark:bg-[#0E1117]/60 text-transparent'
                          : 'text-zinc-700 dark:text-[#C8D0DC]'
                    }`}
                  >
                    <span className="select-none opacity-55 w-7 shrink-0 text-right pr-2 tabular-nums">
                      {row.right.line ?? ''}
                    </span>
                    <span className="select-none opacity-75 mr-1.5 text-emerald-600 dark:text-emerald-400">
                      {isAdded ? '+' : ' '}
                    </span>
                    <span>{isEmpty ? ' ' : renderHighlightedCode(row.right.text, language)}</span>
                  </div>
                );
              })}
              {contextAfter.map((ctx) => (
                <div key={`ctxa-r-${ctx.lineNumber}`} className="flex items-start whitespace-pre px-2 text-zinc-500 dark:text-[#8E98A8]">
                  <span className="select-none opacity-60 w-7 shrink-0 text-right pr-2 tabular-nums">{ctx.lineNumber}</span>
                  <span className="select-none opacity-40 mr-1.5"> </span>
                  <span>{renderHighlightedCode(ctx.text, language)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="code-diff-viewer"
      className="rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] overflow-hidden font-mono-dev text-[11px] leading-5"
    >
      {toolbar}
      <div className="py-1 overflow-x-auto">
        {contextBefore.map((ctx) => (
          <div key={`ucb-${ctx.lineNumber}`} className="flex items-start whitespace-pre px-2.5 text-zinc-500 dark:text-[#8E98A8]">
            <span className="select-none opacity-50 w-7 shrink-0 text-right pr-1 tabular-nums">{ctx.lineNumber}</span>
            <span className="select-none opacity-50 w-7 shrink-0 text-right pr-2 tabular-nums">{ctx.lineNumber}</span>
            <span className="select-none opacity-40 mr-1.5"> </span>
            <span>{renderHighlightedCode(ctx.text, language)}</span>
          </div>
        ))}
        {unifiedRows.map((row, idx) => {
          const rowClass =
            row.kind === 'removed'
              ? 'bg-rose-500/12 text-rose-900 dark:text-rose-200'
              : row.kind === 'added'
                ? 'bg-emerald-500/12 text-emerald-900 dark:text-emerald-200'
                : 'text-zinc-700 dark:text-[#C8D0DC]';
          const marker = row.kind === 'removed' ? '-' : row.kind === 'added' ? '+' : ' ';
          const markerClass =
            row.kind === 'removed'
              ? 'text-rose-600 dark:text-rose-400'
              : row.kind === 'added'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'opacity-40';
          return (
            <div key={`u-${idx}`} className={`flex items-start whitespace-pre px-2.5 ${rowClass}`}>
              <span className="select-none opacity-50 w-7 shrink-0 text-right pr-1 tabular-nums">
                {row.oldLine ?? ''}
              </span>
              <span className="select-none opacity-50 w-7 shrink-0 text-right pr-2 tabular-nums">
                {row.newLine ?? ''}
              </span>
              <span className={`select-none opacity-85 mr-1.5 ${markerClass}`}>{marker}</span>
              <span>{renderHighlightedCode(row.text, language)}</span>
            </div>
          );
        })}
        {contextAfter.map((ctx) => (
          <div key={`uca-${ctx.lineNumber}`} className="flex items-start whitespace-pre px-2.5 text-zinc-500 dark:text-[#8E98A8]">
            <span className="select-none opacity-50 w-7 shrink-0 text-right pr-1 tabular-nums">{ctx.lineNumber}</span>
            <span className="select-none opacity-50 w-7 shrink-0 text-right pr-2 tabular-nums">{ctx.lineNumber}</span>
            <span className="select-none opacity-40 mr-1.5"> </span>
            <span>{renderHighlightedCode(ctx.text, language)}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
