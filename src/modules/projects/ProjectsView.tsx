import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  FolderKanban,
  Loader2,
  MessageSquare,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import type { PrismProject } from '../../types/contracts';
import {
  createProject,
  deleteProject,
  formatRelativeDate,
  updateProject,
} from '../../services/workspaceService';

interface ProjectsViewProps {
  projects: PrismProject[];
  initialProjectId?: string | null;
  onProjectsChange: (projects: PrismProject[]) => void;
  onOpenInWorkspace: (projectId: string) => void;
  onWorkspaceMutated: () => void;
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  initialProjectId,
  onProjectsChange,
  onOpenInWorkspace,
  onWorkspaceMutated,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(
    initialProjectId || projects[0]?.id || null,
  );
  const [showCreate, setShowCreate] = useState(false);

  // Create form
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit form
  const selected = projects.find((p) => p.id === selectedId) || null;
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialProjectId && projects.some((p) => p.id === initialProjectId)) {
      setSelectedId(initialProjectId);
    }
  }, [initialProjectId, projects]);

  useEffect(() => {
    if (!selected && projects.length > 0) {
      setSelectedId(projects[0].id);
    }
  }, [projects, selected]);

  useEffect(() => {
    if (selected) {
      setEditName(selected.name);
      setEditDescription(selected.description);
      setEditNotes(selected.notes);
      setSavedNotice(false);
      setConfirmDeleteId(null);
    }
  }, [selected?.id]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    setError(null);
    setCreating(true);
    try {
      const created = await createProject({
        name: newName.trim(),
        description: newDescription.trim(),
        notes: newNotes.trim(),
      });
      onProjectsChange([created, ...projects]);
      setSelectedId(created.id);
      setNewName('');
      setNewDescription('');
      setNewNotes('');
      setShowCreate(false);
      onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setCreating(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !editName.trim() || saving) return;
    setError(null);
    setSaving(true);
    setSavedNotice(false);
    try {
      const updated = await updateProject(selected.id, {
        name: editName.trim(),
        description: editDescription.trim(),
        notes: editNotes,
      });
      onProjectsChange(projects.map((p) => (p.id === updated.id ? updated : p)));
      setSavedNotice(true);
      onWorkspaceMutated();
      window.setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save project changes.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (projectId: string) => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteProject(projectId);
      const remaining = projects.filter((p) => p.id !== projectId);
      onProjectsChange(remaining);
      setSelectedId(remaining[0]?.id ?? null);
      setConfirmDeleteId(null);
      onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete project.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            Projects
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Store reusable notes and context to attach to your AI conversations.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowCreate((prev) => !prev);
            setError(null);
          }}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{showCreate ? 'Close Form' : 'New Project'}</span>
        </button>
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

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#111216] p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Create a new project
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="new-project-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                Project name
              </label>
              <input
                id="new-project-name"
                type="text"
                required
                maxLength={80}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Q3 Product Launch"
                className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
              />
            </div>
            <div>
              <label
                htmlFor="new-project-desc"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                Short description
              </label>
              <input
                id="new-project-desc"
                type="text"
                maxLength={400}
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Goals, audience, or tech stack"
                className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="new-project-notes"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
            >
              Context notes (optional — automatically shared when chatting in this project)
            </label>
            <textarea
              id="new-project-notes"
              rows={4}
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Paste architecture decisions, brand guidelines, or key constraints..."
              className="w-full px-3 py-2.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Create Project</span>
            </button>
          </div>
        </form>
      )}

      {projects.length === 0 ? (
        <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] px-6 py-12 text-center">
          <FolderKanban className="w-7 h-7 text-zinc-400 mx-auto mb-3" aria-hidden="true" />
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No projects yet
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">
            Create your first project to organize instructions, notes, and specs for PRISM AI.
          </p>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Project</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Project List */}
          <div className="lg:col-span-4 rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] overflow-hidden self-start">
            <div className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
              {projects.map((p) => {
                const isSelected = p.id === selected?.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedId(p.id)}
                    className={`w-full px-4 py-3.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-zinc-100 dark:bg-white/[0.07]'
                        : 'hover:bg-zinc-50 dark:hover:bg-white/[0.03]'
                    }`}
                  >
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {p.name}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      {p.description || 'No description'}
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-400 tabular-nums">
                      Updated {formatRelativeDate(p.updatedAt)}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Project Editor */}
          {selected && (
            <form
              onSubmit={handleSave}
              className="lg:col-span-8 rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-5 sm:p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-100 dark:border-white/[0.06]">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Project Details &amp; AI Context
                </h2>
                <button
                  type="button"
                  onClick={() => onOpenInWorkspace(selected.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Open in AI Workspace</span>
                </button>
              </div>

              <div>
                <label
                  htmlFor="edit-project-name"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  Name
                </label>
                <input
                  id="edit-project-name"
                  type="text"
                  required
                  maxLength={80}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-project-desc"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  Description
                </label>
                <input
                  id="edit-project-desc"
                  type="text"
                  maxLength={400}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  placeholder="Summary of this project"
                  className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
                />
              </div>

              <div>
                <label
                  htmlFor="edit-project-notes"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  Context Notes
                </label>
                <textarea
                  id="edit-project-notes"
                  rows={8}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Add reference notes, requirements, or tone guidelines..."
                  className="w-full px-3 py-2.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
                />
              </div>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                {confirmDeleteId === selected.id ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-rose-600 dark:text-rose-300">
                      Delete this project?
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDelete(selected.id)}
                      disabled={deleting}
                      className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      {deleting ? 'Deleting...' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2.5 py-1 rounded-lg text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(selected.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete project</span>
                  </button>
                )}

                <button
                  type="submit"
                  disabled={saving || !editName.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[38px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : savedNotice ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{savedNotice ? 'Saved' : saving ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
