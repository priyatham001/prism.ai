import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FileText,
  Folder,
  FolderOpen,
  History,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  PrismProject,
  TeamAdminOverview,
  TeamApprovalStatus,
  TeamDocOrigin,
  TeamDocumentRecord,
  TeamDocumentVersionRecord,
  TeamFolderTreeSummary,
  TeamMemberIdentity,
  TeamMemberKey,
  TeamSubfolder,
  TeamTaskPriority,
  TeamTaskRecord,
  TeamTaskStatus,
} from '../../types/contracts';
import {
  createTeamDoc,
  createTeamTask,
  deleteTeamDoc,
  deleteTeamTask,
  downloadTeamDocument,
  fetchTeamDocVersions,
  fetchTeamDocs,
  fetchTeamFolders,
  fetchTeamOverview,
  fetchTeamTasks,
  formatRelativeDate,
  revertTeamDocVersion,
  reviewTeamDoc,
  submitTeamDocForReview,
  updateTeamDoc,
  updateTeamMemberBinding,
  updateTeamTask,
  uploadTeamDoc,
} from '../../services/workspaceService';
import { MarkdownMessage } from '../workspace/MarkdownMessage';

export type TeamDocsViewMode = 'my_docs' | 'my_tasks' | 'my_reports' | 'admin_team_docs';

interface TeamDocsViewProps {
  mode: TeamDocsViewMode;
  identity: TeamMemberIdentity;
  projects: PrismProject[];
  onTasksChanged?: () => void;
}

const SUBFOLDER_LABELS: Record<TeamSubfolder, string> = {
  Documentation: 'Documentation',
  Prompts: 'Prompts',
  Tasks: 'Tasks',
  Progress_Reports: 'Progress Reports',
  Implementation_Reports: 'Implementation Reports',
  Submissions: 'Submissions',
  Meeting_Notes: 'Meeting Notes',
};

const ALL_SUBFOLDERS: TeamSubfolder[] = [
  'Documentation',
  'Prompts',
  'Tasks',
  'Progress_Reports',
  'Implementation_Reports',
  'Submissions',
  'Meeting_Notes',
];

const STATUS_BADGE: Record<TeamApprovalStatus, { label: string; cls: string }> = {
  draft: {
    label: 'Draft',
    cls: 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300',
  },
  pending_review: {
    label: 'Pending Review',
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  approved: {
    label: 'Approved',
    cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  changes_requested: {
    label: 'Changes Requested',
    cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  },
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read uploaded file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read uploaded file.'));
    reader.readAsDataURL(file);
  });
}

export const TeamDocsView: React.FC<TeamDocsViewProps> = ({
  mode,
  identity,
  projects,
  onTasksChanged,
}) => {
  const [tree, setTree] = useState<TeamFolderTreeSummary | null>(null);
  const [docs, setDocs] = useState<TeamDocumentRecord[]>([]);
  const [tasks, setTasks] = useState<TeamTaskRecord[]>([]);
  const [overview, setOverview] = useState<TeamAdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [selectedMember, setSelectedMember] = useState<TeamMemberKey | 'all'>(
    mode === 'admin_team_docs' ? 'all' : identity.memberKey || 'priyatham',
  );
  const [selectedSubfolder, setSelectedSubfolder] = useState<TeamSubfolder | 'all'>(
    mode === 'my_reports' ? 'Progress_Reports' : 'all',
  );
  const [originFilter, setOriginFilter] = useState<TeamDocOrigin | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Selected Document Inspector & Inline Editing
  const [activeDoc, setActiveDoc] = useState<TeamDocumentRecord | null>(null);
  const [editingDoc, setEditingDoc] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editShared, setEditShared] = useState(false);
  const [editPrUrl, setEditPrUrl] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<TeamDocumentVersionRecord[]>([]);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);

  // Create Document Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createSubfolder, setCreateSubfolder] = useState<TeamSubfolder>(
    mode === 'my_reports' ? 'Progress_Reports' : 'Documentation',
  );
  const [createTitle, setCreateTitle] = useState('');
  const [createContent, setCreateContent] = useState('');
  const [createDocType, setCreateDocType] = useState<'markdown' | 'txt'>('markdown');
  const [createShared, setCreateShared] = useState(false);
  const [createProjectId, setCreateProjectId] = useState('');
  const [createPrUrl, setCreatePrUrl] = useState('');
  const [creatingDoc, setCreatingDoc] = useState(false);

  // Upload Document Modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadSubfolder, setUploadSubfolder] = useState<TeamSubfolder>('Documentation');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadShared, setUploadShared] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Task State
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskPriority, setTaskPriority] = useState<TeamTaskPriority>('medium');
  const [taskProjectId, setTaskProjectId] = useState('');
  const [taskPrUrl, setTaskPrUrl] = useState('');
  const [taskTargetMember, setTaskTargetMember] = useState<TeamMemberKey>(
    identity.memberKey || 'priyatham',
  );
  const [creatingTask, setCreatingTask] = useState(false);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);

  // Admin Member Binding State
  const [adminSubTab, setAdminSubTab] = useState<'folders' | 'approvals' | 'members' | 'audit'>(
    'folders',
  );
  const [bindingInputs, setBindingInputs] = useState<
    Record<TeamMemberKey, { emails: string; userIds: string }>
  >({
    priyatham: { emails: '', userIds: '' },
    sujith: { emails: '', userIds: '' },
    avinash: { emails: '', userIds: '' },
    vikas: { emails: '', userIds: '' },
  });
  const [savingMemberKey, setSavingMemberKey] = useState<TeamMemberKey | null>(null);

  useEffect(() => {
    setSelectedMember(
      mode === 'admin_team_docs' ? 'all' : identity.memberKey || 'priyatham',
    );
    if (mode === 'my_reports') {
      setSelectedSubfolder('all');
      setCreateSubfolder('Progress_Reports');
    } else {
      setSelectedSubfolder('all');
      setCreateSubfolder('Documentation');
    }
    setActiveDoc(null);
    setEditingDoc(false);
  }, [mode, identity.memberKey]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [treeRes, docsRes, tasksRes, overviewRes] = await Promise.all([
        fetchTeamFolders(),
        fetchTeamDocs({
          memberKey:
            mode === 'admin_team_docs'
              ? selectedMember === 'all'
                ? undefined
                : selectedMember
              : identity.memberKey || undefined,
          subfolder:
            selectedSubfolder !== 'all' && mode !== 'my_reports' ? selectedSubfolder : undefined,
          origin: originFilter !== 'all' ? originFilter : undefined,
          q: searchQuery.trim() || undefined,
        }),
        fetchTeamTasks(
          mode === 'admin_team_docs'
            ? selectedMember === 'all'
              ? undefined
              : selectedMember
            : identity.memberKey || undefined,
        ),
        mode === 'admin_team_docs' && identity.isSuperAdmin
          ? fetchTeamOverview()
          : Promise.resolve(null),
      ]);

      setTree(treeRes);
      setDocs(docsRes);
      setTasks(tasksRes);
      if (overviewRes) {
        setOverview(overviewRes);
        const nextBindings: Record<TeamMemberKey, { emails: string; userIds: string }> = {
          priyatham: { emails: '', userIds: '' },
          sujith: { emails: '', userIds: '' },
          avinash: { emails: '', userIds: '' },
          vikas: { emails: '', userIds: '' },
        };
        for (const b of overviewRes.bindings) {
          nextBindings[b.memberKey] = {
            emails: b.emails.join(', '),
            userIds: b.userIds.join(', '),
          };
        }
        setBindingInputs(nextBindings);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Team Documentation.');
    } finally {
      setLoading(false);
    }
  }, [
    identity.isSuperAdmin,
    identity.memberKey,
    mode,
    originFilter,
    searchQuery,
    selectedMember,
    selectedSubfolder,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const visibleDocs = useMemo(() => {
    if (mode === 'my_reports') {
      return docs.filter(
        (d) =>
          (d.subfolder === 'Progress_Reports' || d.subfolder === 'Implementation_Reports') &&
          (selectedSubfolder === 'all' || d.subfolder === selectedSubfolder),
      );
    }
    return docs;
  }, [docs, mode, selectedSubfolder]);

  const openDocument = async (doc: TeamDocumentRecord) => {
    setActiveDoc(doc);
    setEditingDoc(false);
    setVersionsOpen(false);
    setEditTitle(doc.title);
    setEditContent(doc.content);
    setEditShared(doc.sharedWithTeam);
    setEditPrUrl(doc.linkedPrUrl || '');
    setReviewComment(doc.reviewComment || '');
    try {
      const vers = await fetchTeamDocVersions(doc.id);
      setVersions(vers);
    } catch {
      setVersions([]);
    }
  };

  const canModifyActive = Boolean(
    activeDoc && (identity.isSuperAdmin || activeDoc.memberKey === identity.memberKey),
  );

  const handleSaveDocEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDoc || savingDoc) return;
    setSavingDoc(true);
    setError(null);
    try {
      const updated = await updateTeamDoc(activeDoc.id, {
        title: editTitle.trim(),
        content: editContent,
        sharedWithTeam: editShared,
        linkedPrUrl: editPrUrl.trim() || null,
        changeSummary: 'Edited in PRISM Team Docs Studio',
      });
      setActiveDoc(updated);
      setEditingDoc(false);
      setNotice(`Saved "${updated.title}" (v${updated.versionCount}).`);
      await loadData();
      const vers = await fetchTeamDocVersions(updated.id).catch(() => []);
      setVersions(vers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save document.');
    } finally {
      setSavingDoc(false);
    }
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createTitle.trim() || creatingDoc) return;
    setCreatingDoc(true);
    setError(null);
    try {
      const created = await createTeamDoc({
        memberKey:
          identity.isSuperAdmin && selectedMember !== 'all'
            ? selectedMember
            : identity.memberKey || undefined,
        subfolder: createSubfolder,
        title: createTitle.trim(),
        content: createContent,
        docType: createDocType,
        sharedWithTeam: createShared,
        linkedProjectId: createProjectId || null,
        linkedPrUrl: createPrUrl.trim() || null,
      });
      setCreateOpen(false);
      setCreateTitle('');
      setCreateContent('');
      setCreatePrUrl('');
      setNotice(`Created "${created.title}" inside ${created.folderPath}.`);
      await loadData();
      await openDocument(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create document.');
    } finally {
      setCreatingDoc(false);
    }
  };

  const handleUploadDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || uploading) return;
    if (uploadFile.size > 4 * 1024 * 1024) {
      setError('Uploaded file exceeds the 4 MB limit.');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const contentBase64 = await readFileAsBase64(uploadFile);
      const created = await uploadTeamDoc({
        memberKey:
          identity.isSuperAdmin && selectedMember !== 'all'
            ? selectedMember
            : identity.memberKey || undefined,
        subfolder: uploadSubfolder,
        fileName: uploadFile.name,
        contentBase64,
        title: uploadTitle.trim() || undefined,
        sharedWithTeam: uploadShared,
      });
      setUploadOpen(false);
      setUploadFile(null);
      setUploadTitle('');
      setNotice(`Uploaded "${created.fileName}" into ${created.folderPath}.`);
      await loadData();
      await openDocument(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload file.');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDoc = async (doc: TeamDocumentRecord) => {
    setError(null);
    try {
      await deleteTeamDoc(doc.id);
      if (activeDoc?.id === doc.id) setActiveDoc(null);
      setNotice(`Deleted "${doc.title}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete document.');
    }
  };

  const handleRevertVersion = async (versionId: string) => {
    if (!activeDoc) return;
    setError(null);
    try {
      const updated = await revertTeamDocVersion(activeDoc.id, versionId);
      setActiveDoc(updated);
      setEditTitle(updated.title);
      setEditContent(updated.content);
      setNotice(`Reverted "${updated.title}" to version history snapshot.`);
      await loadData();
      setVersions(await fetchTeamDocVersions(updated.id).catch(() => []));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revert document version.');
    }
  };

  const handleSubmitForReview = async (docId: string) => {
    setReviewSubmitting(true);
    setError(null);
    try {
      const updated = await submitTeamDocForReview(docId);
      if (activeDoc?.id === updated.id) setActiveDoc(updated);
      setNotice(`Submitted "${updated.title}" for Priyatham's review.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit for review.');
    } finally {
      setReviewSubmitting(false);
    }
  };

  const handleReviewDoc = async (
    docId: string,
    decision: 'approved' | 'changes_requested',
  ) => {
    setReviewSubmitting(true);
    setError(null);
    try {
      const updated = await reviewTeamDoc(docId, decision, reviewComment.trim() || undefined);
      if (activeDoc?.id === updated.id) setActiveDoc(updated);
      setNotice(
        decision === 'approved'
          ? `Approved "${updated.title}".`
          : `Requested changes on "${updated.title}".`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit review decision.');
    } finally {
      setReviewSubmitting(false);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim() || creatingTask) return;
    setCreatingTask(true);
    setError(null);
    try {
      const created = await createTeamTask({
        memberKey: identity.isSuperAdmin ? taskTargetMember : identity.memberKey || undefined,
        title: taskTitle.trim(),
        description: taskDesc.trim(),
        priority: taskPriority,
        projectId: taskProjectId || null,
        linkedPrUrl: taskPrUrl.trim() || null,
      });
      setTaskModalOpen(false);
      setTaskTitle('');
      setTaskDesc('');
      setTaskPrUrl('');
      setNotice(`Created task "${created.title}".`);
      await loadData();
      onTasksChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create task.');
    } finally {
      setCreatingTask(false);
    }
  };

  const handleUpdateTaskStatus = async (task: TeamTaskRecord, nextStatus: TeamTaskStatus) => {
    setUpdatingTaskId(task.id);
    setError(null);
    try {
      const res = await updateTeamTask(task.id, { status: nextStatus });
      if (res.implementationReport) {
        setNotice(
          `Task completed! Auto-generated "${res.implementationReport.aiGeneratedLabel || 'AI-Generated - Awaiting Verification'}" report in ${res.implementationReport.folderPath}.`,
        );
      } else {
        setNotice(`Task "${res.task.title}" moved to ${nextStatus.replace('_', ' ')}.`);
      }
      await loadData();
      onTasksChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task status.');
    } finally {
      setUpdatingTaskId(null);
    }
  };

  const handleDeleteTask = async (task: TeamTaskRecord) => {
    setError(null);
    try {
      await deleteTeamTask(task.id);
      setNotice(`Deleted task "${task.title}".`);
      await loadData();
      onTasksChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete task.');
    }
  };

  const handleSaveBinding = async (memberKey: TeamMemberKey) => {
    const raw = bindingInputs[memberKey];
    if (!raw || savingMemberKey) return;
    setSavingMemberKey(memberKey);
    setError(null);
    try {
      await updateTeamMemberBinding(memberKey, {
        emails: raw.emails
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        userIds: raw.userIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setNotice(`Updated account bindings for ${memberKey}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update member binding.');
    } finally {
      setSavingMemberKey(null);
    }
  };

  const heading =
    mode === 'admin_team_docs'
      ? 'Team Documentation & Super Admin Governance'
      : mode === 'my_tasks'
        ? `${identity.displayName || 'My'} Tasks`
        : mode === 'my_reports'
          ? `${identity.displayName || 'My'} Progress & Implementation Reports`
          : `${identity.displayName || 'My'} Documentation`;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              {heading}
            </h1>
            {identity.code && (
              <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-white/[0.08] text-[11px] font-mono-dev text-zinc-700 dark:text-zinc-300">
                {identity.code} · {identity.isSuperAdmin ? 'Super Admin' : 'Member'}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Root folder: <span className="font-mono-dev">PRISM_AI_TEAM_DOCUMENTATION/</span>
            {identity.folderName && mode !== 'admin_team_docs'
              ? ` · Active workspace: ${identity.folderName}/`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'my_tasks' ? (
            <button
              type="button"
              onClick={() => setTaskModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Task</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{mode === 'my_reports' ? 'New Progress Report' : 'New Document'}</span>
              </button>
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-100 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload File</span>
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Admin Governance Tabs */}
      {mode === 'admin_team_docs' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4">
              <p className="text-[11px] text-zinc-500">Total Documents</p>
              <p className="mt-1 text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                {overview.totals.documents}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4">
              <p className="text-[11px] text-zinc-500">Archived Prompts</p>
              <p className="mt-1 text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                {overview.totals.prompts}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4">
              <p className="text-[11px] text-zinc-500">Team Tasks</p>
              <p className="mt-1 text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                {overview.totals.tasks}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4">
              <p className="text-[11px] text-zinc-500">Pending Approvals</p>
              <p className="mt-1 text-xl font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                {overview.totals.pendingApprovals}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200 dark:border-white/[0.08] pb-2">
            {(
              [
                { id: 'folders', label: 'All Member Folders' },
                {
                  id: 'approvals',
                  label: `Approval Queue (${overview.pendingReviewDocs.length})`,
                },
                { id: 'members', label: 'Member Account Bindings' },
                { id: 'audit', label: `Audit Logs (${overview.auditLogs.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setAdminSubTab(t.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-colors ${
                  adminSubTab === t.id
                    ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Admin Subviews: Approvals / Member Bindings / Audit Logs */}
      {mode === 'admin_team_docs' && overview && adminSubTab === 'approvals' && (
        <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Documents Awaiting Priyatham Approval
          </h2>
          {overview.pendingReviewDocs.length === 0 ? (
            <p className="text-xs text-zinc-500">No documents currently pending review.</p>
          ) : (
            <div className="space-y-2.5">
              {overview.pendingReviewDocs.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] p-3.5"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {d.title}
                    </p>
                    <p className="text-[11px] text-zinc-500 font-mono-dev">
                      {d.folderPath}/{d.fileName} · Updated by {d.updatedByName}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAdminSubTab('folders');
                        void openDocument(d);
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer"
                    >
                      Inspect
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewDoc(d.id, 'approved')}
                      disabled={reviewSubmitting}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewDoc(d.id, 'changes_requested')}
                      disabled={reviewSubmitting}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer"
                    >
                      Request Changes
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {mode === 'admin_team_docs' && overview && adminSubTab === 'members' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {overview.members.map((m) => {
            const val = bindingInputs[m.memberKey] || { emails: '', userIds: '' };
            return (
              <div
                key={m.memberKey}
                className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-semibold text-zinc-900 dark:text-white">
                      {m.displayName} ({m.code})
                    </p>
                    <p className="text-[11px] text-zinc-500">{m.scopeSummary}</p>
                  </div>
                  <span className="px-2 py-0.5 rounded text-[10.5px] font-medium bg-zinc-100 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300">
                    {m.role === 'super_admin' ? 'Super Admin' : 'Member'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center text-[11px] bg-zinc-50 dark:bg-white/[0.03] rounded-xl p-2">
                  <div>
                    <p className="font-semibold text-zinc-900 dark:text-white">{m.docsCount}</p>
                    <p className="text-zinc-500">Docs</p>
                  </div>
                  <div>
                    <p className="font-semibold text-zinc-900 dark:text-white">{m.promptsCount}</p>
                    <p className="text-zinc-500">Prompts</p>
                  </div>
                  <div>
                    <p className="font-semibold text-zinc-900 dark:text-white">
                      {m.tasksOpenCount}/{m.tasksCompletedCount}
                    </p>
                    <p className="text-zinc-500">Open/Done</p>
                  </div>
                </div>
                <div className="space-y-2 text-xs">
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">
                      Verified Emails (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={val.emails}
                      onChange={(e) =>
                        setBindingInputs((prev) => ({
                          ...prev,
                          [m.memberKey]: { ...val, emails: e.target.value },
                        }))
                      }
                      placeholder="member@gmail.com"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 mb-1">
                      Bound User IDs (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={val.userIds}
                      onChange={(e) =>
                        setBindingInputs((prev) => ({
                          ...prev,
                          [m.memberKey]: { ...val, userIds: e.target.value },
                        }))
                      }
                      placeholder="uid_..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-xs font-mono-dev"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveBinding(m.memberKey)}
                    disabled={savingMemberKey === m.memberKey}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    {savingMemberKey === m.memberKey && (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    )}
                    <span>Save Binding</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {mode === 'admin_team_docs' && overview && adminSubTab === 'audit' && (
        <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-5 space-y-2.5">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Team Audit Trail
          </h2>
          {overview.auditLogs.length === 0 ? (
            <p className="text-xs text-zinc-500">No audit events recorded yet.</p>
          ) : (
            <div className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
              {overview.auditLogs.map((log) => (
                <div key={log.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div>
                    <p className="text-zinc-900 dark:text-zinc-100 font-medium">{log.summary}</p>
                    <p className="text-[11px] text-zinc-500">
                      {log.actorName} · {log.action} · {log.targetType}
                    </p>
                  </div>
                  <span className="text-[11px] text-zinc-400 shrink-0">
                    {formatRelativeDate(log.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tasks Mode */}
      {mode === 'my_tasks' && (
        <div className="space-y-3">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-zinc-500 py-8">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading tasks...</span>
            </div>
          ) : tasks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-200 dark:border-white/[0.12] p-8 text-center space-y-2">
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                No tasks recorded yet
              </p>
              <p className="text-xs text-zinc-500">
                Create a task to track work and automatically generate an Implementation Report upon completion.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {tasks.map((t) => (
                <div
                  key={t.id}
                  className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {t.title}
                      </h3>
                      <p className="text-[11px] font-mono-dev text-zinc-400">{t.folderPath}</p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10.5px] font-medium shrink-0 ${
                        t.status === 'completed'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : t.status === 'in_progress'
                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300'
                      }`}
                    >
                      {t.status.replace('_', ' ')}
                    </span>
                  </div>

                  {t.description && (
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap">
                      {t.description}
                    </p>
                  )}

                  {t.linkedPrUrl && (
                    <p className="text-[11px] text-sky-600 dark:text-sky-400 truncate">
                      PR: {t.linkedPrUrl}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-white/[0.06]">
                    <div className="flex items-center gap-1.5">
                      {(['todo', 'in_progress', 'completed'] as TeamTaskStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          disabled={updatingTaskId === t.id || t.status === st}
                          onClick={() => void handleUpdateTaskStatus(t, st)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
                            t.status === st
                              ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                              : 'border border-zinc-200 dark:border-white/[0.1] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          {st === 'todo'
                            ? 'To Do'
                            : st === 'in_progress'
                              ? 'In Progress'
                              : 'Mark Completed'}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDeleteTask(t)}
                      aria-label={`Delete ${t.title}`}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {t.implementationReportDocId && (
                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/20 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
                      <span>Implementation Report generated (Awaiting Verification)</span>
                      <span className="font-mono-dev">{t.implementationReportDocId}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Documents & Folder Explorer (My Docs, My Reports, Admin Folders) */}
      {mode !== 'my_tasks' && (mode !== 'admin_team_docs' || adminSubTab === 'folders') && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Folder Tree */}
          <aside className="lg:col-span-4 rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4 text-amber-500" />
                <span>Folder Hierarchy</span>
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedSubfolder('all');
                  if (mode === 'admin_team_docs') setSelectedMember('all');
                }}
                className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                Show All
              </button>
            </div>

            {tree?.members.map((m) => (
              <div key={m.memberKey} className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMember(m.memberKey);
                    setSelectedSubfolder('all');
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                    selectedMember === m.memberKey && selectedSubfolder === 'all'
                      ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                      : 'text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 opacity-75" />
                    <span>{m.folderName}/</span>
                  </span>
                  <span className="text-[10.5px] opacity-75">{m.code}</span>
                </button>

                <div className="pl-3 space-y-0.5">
                  {m.subfolders
                    .filter((sf) =>
                      mode === 'my_reports'
                        ? sf.name === 'Progress_Reports' || sf.name === 'Implementation_Reports'
                        : true,
                    )
                    .map((sf) => {
                      const active =
                        selectedSubfolder === sf.name &&
                        (selectedMember === m.memberKey || selectedMember === 'all');
                      return (
                        <button
                          key={sf.path}
                          type="button"
                          onClick={() => {
                            setSelectedMember(m.memberKey);
                            setSelectedSubfolder(sf.name);
                          }}
                          className={`w-full flex items-center justify-between px-2.5 py-1 rounded-lg text-[11.5px] cursor-pointer ${
                            active
                              ? 'bg-zinc-200/80 dark:bg-white/[0.1] text-zinc-950 dark:text-white font-medium'
                              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-white/[0.04]'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <Folder className="w-3 h-3 shrink-0 opacity-70" />
                            <span className="truncate">{sf.name}/</span>
                          </span>
                          <span className="text-[10.5px] tabular-nums opacity-75">
                            {sf.itemCount}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}
          </aside>

          {/* Right: Filter Bar + Documents + Inspector */}
          <div className="lg:col-span-8 space-y-4">
            {/* Search & Origin Filters */}
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-3">
              <div className="flex-1 min-w-[180px] flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-50 dark:bg-[#09090b] border border-zinc-200 dark:border-white/[0.08]">
                <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search title, filename, or content..."
                  className="w-full bg-transparent text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none"
                />
              </div>

              <select
                value={originFilter}
                onChange={(e) => setOriginFilter(e.target.value as TeamDocOrigin | 'all')}
                className="px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#09090b] text-xs cursor-pointer"
              >
                <option value="all">All origins</option>
                <option value="new">New only</option>
                <option value="imported">Imported only</option>
              </select>
            </div>

            {/* Active Document Detail / Editor */}
            {activeDoc && (
              <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-medium ${
                          activeDoc.origin === 'imported'
                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                        }`}
                      >
                        {activeDoc.origin === 'imported' ? 'Imported' : 'New'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-medium ${
                          STATUS_BADGE[activeDoc.approvalStatus].cls
                        }`}
                      >
                        {STATUS_BADGE[activeDoc.approvalStatus].label}
                      </span>
                      {activeDoc.aiGeneratedLabel && (
                        <span className="px-2 py-0.5 rounded text-[10.5px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          {activeDoc.aiGeneratedLabel}
                        </span>
                      )}
                      {activeDoc.sharedWithTeam && (
                        <span className="px-2 py-0.5 rounded text-[10.5px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                          Shared with Team
                        </span>
                      )}
                    </div>
                    <h2 className="text-base font-semibold text-zinc-950 dark:text-white">
                      {activeDoc.title}
                    </h2>
                    <p className="text-[11px] font-mono-dev text-zinc-500">
                      {activeDoc.folderPath}/{activeDoc.fileName} · v{activeDoc.versionCount} · Updated{' '}
                      {formatRelativeDate(activeDoc.updatedAt)} by {activeDoc.updatedByName}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void downloadTeamDocument(activeDoc.id, activeDoc.fileName)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setVersionsOpen((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>Versions ({versions.length || activeDoc.versionCount})</span>
                    </button>

                    {canModifyActive &&
                      (activeDoc.docType === 'markdown' || activeDoc.docType === 'txt') && (
                        <button
                          type="button"
                          onClick={() => setEditingDoc((v) => !v)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>{editingDoc ? 'Cancel Edit' : 'Edit'}</span>
                        </button>
                      )}

                    <button
                      type="button"
                      onClick={() => setActiveDoc(null)}
                      aria-label="Close document preview"
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {versionsOpen && (
                  <div className="rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.02] p-3 space-y-2">
                    <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                      Version History
                    </p>
                    {versions.length === 0 ? (
                      <p className="text-[11px] text-zinc-500">No version snapshots yet.</p>
                    ) : (
                      <div className="space-y-1.5 max-h-48 overflow-y-auto">
                        {versions.map((ver) => (
                          <div
                            key={ver.id}
                            className="flex items-center justify-between gap-2 text-[11.5px] bg-white dark:bg-[#111216] px-3 py-2 rounded-lg border border-zinc-200/70 dark:border-white/[0.06]"
                          >
                            <div>
                              <span className="font-semibold">v{ver.versionNumber}</span> ·{' '}
                              {ver.changeSummary} ·{' '}
                              <span className="text-zinc-500">
                                {ver.editedByName} ({formatRelativeDate(ver.createdAt)})
                              </span>
                            </div>
                            {canModifyActive && (
                              <button
                                type="button"
                                onClick={() => void handleRevertVersion(ver.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-white/[0.12] text-[11px] hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Revert</span>
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {editingDoc ? (
                  <form onSubmit={handleSaveDocEdit} className="space-y-3">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm"
                    />
                    <textarea
                      rows={12}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-xs font-mono-dev"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editShared}
                          onChange={(e) => setEditShared(e.target.checked)}
                        />
                        <span>Share read-only with team</span>
                      </label>
                      <input
                        type="url"
                        value={editPrUrl}
                        onChange={(e) => setEditPrUrl(e.target.value)}
                        placeholder="Optional GitHub PR URL"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-xs min-w-[220px]"
                      />
                      <button
                        type="submit"
                        disabled={savingDoc}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        {savingDoc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Save Changes</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="rounded-xl border border-zinc-100 dark:border-white/[0.06] bg-zinc-50/60 dark:bg-[#0c0d10] p-4 max-h-[420px] overflow-y-auto">
                    {activeDoc.docType === 'markdown' ? (
                      <MarkdownMessage content={activeDoc.content || '_Empty document_'} />
                    ) : (
                      <pre className="text-xs whitespace-pre-wrap font-mono-dev text-zinc-800 dark:text-zinc-200">
                        {activeDoc.content || '(Binary upload — click Download to inspect file)'}
                      </pre>
                    )}
                  </div>
                )}

                {/* Workflow Actions: Submit for Review / Super Admin Approve */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-100 dark:border-white/[0.06]">
                  <div className="flex flex-wrap items-center gap-2">
                    {canModifyActive &&
                      (activeDoc.approvalStatus === 'draft' ||
                        activeDoc.approvalStatus === 'changes_requested') && (
                        <button
                          type="button"
                          onClick={() => void handleSubmitForReview(activeDoc.id)}
                          disabled={reviewSubmitting}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Submit for Review</span>
                        </button>
                      )}

                    {canModifyActive && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteDoc(activeDoc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs cursor-pointer hover:bg-rose-500/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>

                  {identity.isSuperAdmin && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={reviewComment}
                        onChange={(e) => setReviewComment(e.target.value)}
                        placeholder="Optional review comment..."
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => void handleReviewDoc(activeDoc.id, 'approved')}
                        disabled={reviewSubmitting}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewDoc(activeDoc.id, 'changes_requested')}
                        disabled={reviewSubmitting}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer"
                      >
                        Request Changes
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Document List */}
            {loading ? (
              <div className="flex items-center gap-2 text-xs text-zinc-500 py-8">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading documents...</span>
              </div>
            ) : visibleDocs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-200 dark:border-white/[0.12] p-8 text-center space-y-2">
                <FileText className="w-6 h-6 mx-auto text-zinc-400" />
                <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  No documents in this folder yet
                </p>
                <p className="text-xs text-zinc-500">
                  Create a Markdown/TXT document or upload a PDF/DOCX file to store it here.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {visibleDocs.map((doc) => (
                  <div
                    key={doc.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void openDocument(doc)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void openDocument(doc);
                      }
                    }}
                    className={`rounded-2xl border p-4 transition-colors cursor-pointer ${
                      activeDoc?.id === doc.id
                        ? 'border-zinc-900 dark:border-white/40 bg-zinc-50 dark:bg-white/[0.05]'
                        : 'border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] hover:bg-zinc-50/80 dark:hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                              doc.origin === 'imported'
                                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                            }`}
                          >
                            {doc.origin === 'imported' ? 'Imported' : 'New'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                              STATUS_BADGE[doc.approvalStatus].cls
                            }`}
                          >
                            {STATUS_BADGE[doc.approvalStatus].label}
                          </span>
                          {doc.aiGeneratedLabel && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
                              {doc.aiGeneratedLabel}
                            </span>
                          )}
                          <span className="text-[10.5px] font-mono-dev text-zinc-400">
                            {doc.docType.toUpperCase()}
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {doc.title}
                        </p>
                        <p className="text-[11px] font-mono-dev text-zinc-500 truncate">
                          {doc.folderPath}/{doc.fileName}
                        </p>
                      </div>

                      <div className="text-right shrink-0 text-[11px] text-zinc-500 space-y-0.5">
                        <p className="flex items-center justify-end gap-1">
                          <Clock className="w-3 h-3" />
                          <span>{formatRelativeDate(doc.updatedAt)}</span>
                        </p>
                        <p>v{doc.versionCount}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create Document Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateDoc}
            className="w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#17171a] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                Create Document in {identity.folderName || 'Member'} Folder
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-zinc-500 mb-1">Subfolder</label>
                <select
                  value={createSubfolder}
                  onChange={(e) => setCreateSubfolder(e.target.value as TeamSubfolder)}
                  className="w-full px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
                >
                  {ALL_SUBFOLDERS.map((sf) => (
                    <option key={sf} value={sf}>
                      {SUBFOLDER_LABELS[sf]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-zinc-500 mb-1">Format</label>
                <select
                  value={createDocType}
                  onChange={(e) => setCreateDocType(e.target.value as 'markdown' | 'txt')}
                  className="w-full px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
                >
                  <option value="markdown">Markdown (.md)</option>
                  <option value="txt">Plain Text (.txt)</option>
                </select>
              </div>
            </div>

            <input
              type="text"
              required
              value={createTitle}
              onChange={(e) => setCreateTitle(e.target.value)}
              placeholder="Document title"
              className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm"
            />

            <textarea
              rows={8}
              value={createContent}
              onChange={(e) => setCreateContent(e.target.value)}
              placeholder="Write markdown documentation, meeting notes, or progress report..."
              className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-xs font-mono-dev"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <select
                value={createProjectId}
                onChange={(e) => setCreateProjectId(e.target.value)}
                className="px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
              >
                <option value="">Optional project link</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                type="url"
                value={createPrUrl}
                onChange={(e) => setCreatePrUrl(e.target.value)}
                placeholder="Optional GitHub PR URL"
                className="px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={createShared}
                onChange={(e) => setCreateShared(e.target.checked)}
              />
              <span>Allow other team members read-only access</span>
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingDoc}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {creatingDoc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Document</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Upload File Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleUploadDoc}
            className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#17171a] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                Upload File (PDF, DOCX, MD, TXT)
              </h2>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-zinc-500 mb-1">Target Subfolder</label>
                <select
                  value={uploadSubfolder}
                  onChange={(e) => setUploadSubfolder(e.target.value as TeamSubfolder)}
                  className="w-full px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
                >
                  {ALL_SUBFOLDERS.map((sf) => (
                    <option key={sf} value={sf}>
                      {SUBFOLDER_LABELS[sf]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-zinc-500 mb-1">File (max 4 MB)</label>
                <input
                  type="file"
                  required
                  accept=".pdf,.docx,.md,.markdown,.txt"
                  onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  className="w-full text-xs"
                />
              </div>

              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Optional display title"
                className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
              />

              <label className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={uploadShared}
                  onChange={(e) => setUploadShared(e.target.checked)}
                />
                <span>Allow other team members read-only access</span>
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploading || !uploadFile}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {uploading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Upload</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Task Modal */}
      {taskModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateTask}
            className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#17171a] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                Create Team Task
              </h2>
              <button
                type="button"
                onClick={() => setTaskModalOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <input
                type="text"
                required
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="Task title"
                className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b] text-sm"
              />
              <textarea
                rows={4}
                value={taskDesc}
                onChange={(e) => setTaskDesc(e.target.value)}
                placeholder="Task description & acceptance criteria..."
                className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
              />
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as TeamTaskPriority)}
                  className="px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
                >
                  <option value="low">Low priority</option>
                  <option value="medium">Medium priority</option>
                  <option value="high">High priority</option>
                </select>
                {identity.isSuperAdmin && (
                  <select
                    value={taskTargetMember}
                    onChange={(e) => setTaskTargetMember(e.target.value as TeamMemberKey)}
                    className="px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
                  >
                    <option value="priyatham">Priyatham (P4)</option>
                    <option value="sujith">Sujith (P1)</option>
                    <option value="avinash">Avinash (P2)</option>
                    <option value="vikas">Vikas (P3)</option>
                  </select>
                )}
              </div>
              <select
                value={taskProjectId}
                onChange={(e) => setTaskProjectId(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
              >
                <option value="">Optional project link</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                type="url"
                value={taskPrUrl}
                onChange={(e) => setTaskPrUrl(e.target.value)}
                placeholder="Optional GitHub PR URL"
                className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#09090b]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTaskModalOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingTask}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {creatingTask && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Create Task</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
