import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  Check,
  Copy,
  History,
  Search,
  Trash2,
} from 'lucide-react';
import type { AiConversation, SavedItem } from '../../types/contracts';
import {
  deleteConversation,
  deleteSavedItem,
  formatRelativeDate,
} from '../../services/workspaceService';
import { MarkdownMessage } from '../workspace/MarkdownMessage';

interface HistoryViewProps {
  mode: 'history' | 'saved';
  conversations: AiConversation[];
  savedItems: SavedItem[];
  onOpenConversation: (conversationId: string) => void;
  onConversationDeleted: (conversationId: string) => void;
  onSavedDeleted: (itemId: string) => void;
  onWorkspaceMutated: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  mode,
  conversations,
  savedItems,
  onOpenConversation,
  onConversationDeleted,
  onSavedDeleted,
  onWorkspaceMutated,
}) => {
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedSavedId, setExpandedSavedId] = useState<string | null>(null);

  const filteredConversations = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.messages.some((m) => m.content.toLowerCase().includes(q)),
    );
  }, [conversations, query]);

  const filteredSaved = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return savedItems;
    return savedItems.filter(
      (s) => s.title.toLowerCase().includes(q) || s.content.toLowerCase().includes(q),
    );
  }, [savedItems, query]);

  const handleDeleteConversation = async (id: string) => {
    setError(null);
    try {
      await deleteConversation(id);
      onConversationDeleted(id);
      onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete conversation.');
    }
  };

  const handleDeleteSaved = async (id: string) => {
    setError(null);
    try {
      await deleteSavedItem(id);
      onSavedDeleted(id);
      onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove saved item.');
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            {mode === 'history' ? 'Conversation History' : 'Saved Items'}
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            {mode === 'history'
              ? 'Search past threads and reopen them in the AI Workspace.'
              : 'Your bookmarked PRISM AI responses, ready to copy or revisit.'}
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === 'history' ? 'Search conversations...' : 'Search saved items...'}
            className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#111216] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25"
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {mode === 'history' ? (
        filteredConversations.length === 0 ? (
          <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] px-6 py-12 text-center">
            <History className="w-7 h-7 text-zinc-400 mx-auto mb-3" aria-hidden="true" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {query.trim() ? 'No matching conversations' : 'No history yet'}
            </h2>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              {query.trim()
                ? 'Try a different keyword.'
                : 'Completed chats in the AI Workspace appear here automatically.'}
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] divide-y divide-zinc-100 dark:divide-white/[0.06] overflow-hidden">
            {filteredConversations.map((conv) => {
              const lastMsg = conv.messages[conv.messages.length - 1];
              return (
                <div
                  key={conv.id}
                  className="px-5 py-4 flex items-start justify-between gap-4 hover:bg-zinc-50/80 dark:hover:bg-white/[0.02] transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onOpenConversation(conv.id)}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {conv.title}
                      </p>
                    </div>
                    {lastMsg && (
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2">
                        {lastMsg.content}
                      </p>
                    )}
                    <p className="mt-1.5 text-[11px] text-zinc-400 tabular-nums">
                      {conv.messages.length} {conv.messages.length === 1 ? 'message' : 'messages'} ·{' '}
                      Updated {formatRelativeDate(conv.updatedAt)}
                    </p>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenConversation(conv.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-200 cursor-pointer"
                    >
                      <span>Open</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteConversation(conv.id)}
                      aria-label={`Delete ${conv.title}`}
                      className="p-2 rounded-lg text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : filteredSaved.length === 0 ? (
        <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] px-6 py-12 text-center">
          <Bookmark className="w-7 h-7 text-zinc-400 mx-auto mb-3" aria-hidden="true" />
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {query.trim() ? 'No matching saved items' : 'Nothing saved yet'}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {query.trim()
              ? 'Try another search term.'
              : 'Click Save beneath any PRISM AI reply to keep it in your library.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredSaved.map((item) => {
            const expanded = expandedSavedId === item.id;
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-5"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {item.title}
                    </h2>
                    <p className="mt-0.5 text-[11px] text-zinc-400 tabular-nums">
                      Saved {formatRelativeDate(item.createdAt)}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopy(item.id, item.content)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer"
                    >
                      {copiedId === item.id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedId === item.id ? 'Copied' : 'Copy'}</span>
                    </button>

                    {item.conversationId && (
                      <button
                        type="button"
                        onClick={() => onOpenConversation(item.conversationId!)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer"
                      >
                        <span>Thread</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleDeleteSaved(item.id)}
                      aria-label={`Remove ${item.title}`}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-3 pt-3 border-t border-zinc-100 dark:border-white/[0.06]">
                  {expanded || item.content.length <= 360 ? (
                    <MarkdownMessage content={item.content} />
                  ) : (
                    <p className="text-sm text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                      {item.content.slice(0, 360)}...
                    </p>
                  )}

                  {item.content.length > 360 && (
                    <button
                      type="button"
                      onClick={() => setExpandedSavedId(expanded ? null : item.id)}
                      className="mt-2 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white underline underline-offset-4 cursor-pointer"
                    >
                      {expanded ? 'Show less' : 'Read full response'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
