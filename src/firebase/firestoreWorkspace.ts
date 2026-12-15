import type { User } from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from './firebase';
import type {
  ActivityEntry,
  AiConversation,
  AiEngineStatus,
  AiMessage,
  AiProcessStep,
  AiWorkspaceMode,
  DashboardSummary,
  PrismProject,
  SavedItem,
  ThemeMode,
  UserPreferences,
} from '../types/contracts';

const QUERY_LIMIT = 50;

function requireVerifiedUid(): string {
  const user = auth.currentUser;
  if (!user || !user.uid) {
    throw new Error('Firebase authentication required.');
  }
  return user.uid;
}

function makeCleanId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  return new Date().toISOString();
}

function clampString(val: string, maxLen: number): string {
  return val.slice(0, maxLen);
}

function sanitizeOptionalId(val?: string | null): string {
  if (!val) return '';
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return '';
  }
  return trimmed;
}

function deriveTitle(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New conversation';
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
}

export async function ensureFirestoreUserProfile(firebaseUser?: User | null): Promise<void> {
  const user = firebaseUser ?? auth.currentUser;
  if (!user || !user.uid || !user.email || !user.emailVerified) return;

  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const displayName =
        (user.displayName || user.email.split('@')[0] || 'Prism User').trim().slice(0, 80) ||
        'Prism User';
      await setDoc(ref, {
        uid: user.uid,
        name: displayName,
        email: user.email,
        theme: 'dark',
        defaultProjectId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export async function fsFetchProjects(): Promise<PrismProject[]> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/projects`;
  try {
    const q = query(collection(db, 'users', uid, 'projects'), where('userId', '==', uid), limit(QUERY_LIMIT));
    const snap = await getDocs(q);
    const items: PrismProject[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        userId: String(data['userId'] ?? uid),
        name: String(data['name'] ?? ''),
        description: String(data['description'] ?? ''),
        notes: String(data['notes'] ?? ''),
        createdAt: timestampToIso(data['createdAt']),
        updatedAt: timestampToIso(data['updatedAt']),
      };
    });
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fsGetProjectById(projectId: string): Promise<PrismProject | null> {
  const uid = requireVerifiedUid();
  const cleanId = sanitizeOptionalId(projectId);
  if (!cleanId) return null;
  const path = `users/${uid}/projects/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'projects', cleanId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      id: snap.id,
      userId: String(data['userId'] ?? uid),
      name: String(data['name'] ?? ''),
      description: String(data['description'] ?? ''),
      notes: String(data['notes'] ?? ''),
      createdAt: timestampToIso(data['createdAt']),
      updatedAt: timestampToIso(data['updatedAt']),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fsCreateProject(input: {
  name: string;
  description?: string;
  notes?: string;
}): Promise<PrismProject> {
  const uid = requireVerifiedUid();
  await ensureFirestoreUserProfile();
  const id = makeCleanId('prj');
  const path = `users/${uid}/projects/${id}`;
  const name = clampString(input.name.trim(), 80);
  const description = clampString((input.description || '').trim(), 400);
  const notes = clampString((input.notes || '').trim(), 8000);
  const nowIso = new Date().toISOString();

  try {
    await setDoc(doc(db, 'users', uid, 'projects', id), {
      userId: uid,
      name,
      description,
      notes,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id,
      userId: uid,
      name,
      description,
      notes,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fsUpdateProject(
  projectId: string,
  patch: { name?: string; description?: string; notes?: string },
): Promise<PrismProject> {
  const uid = requireVerifiedUid();
  const cleanId = sanitizeOptionalId(projectId);
  const path = `users/${uid}/projects/${cleanId}`;
  const ref = doc(db, 'users', uid, 'projects', cleanId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      throw new Error('Project not found.');
    }
    const existing = snap.data();
    const nextName =
      patch.name !== undefined
        ? clampString(patch.name.trim(), 80)
        : String(existing['name'] ?? 'Untitled');
    const nextDescription =
      patch.description !== undefined
        ? clampString(patch.description.trim(), 400)
        : String(existing['description'] ?? '');
    const nextNotes =
      patch.notes !== undefined
        ? clampString(patch.notes.trim(), 8000)
        : String(existing['notes'] ?? '');

    await updateDoc(ref, {
      name: nextName,
      description: nextDescription,
      notes: nextNotes,
      updatedAt: serverTimestamp(),
    });

    return {
      id: cleanId,
      userId: uid,
      name: nextName,
      description: nextDescription,
      notes: nextNotes,
      createdAt: timestampToIso(existing['createdAt']),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fsDeleteProject(projectId: string): Promise<void> {
  const uid = requireVerifiedUid();
  const cleanId = sanitizeOptionalId(projectId);
  const path = `users/${uid}/projects/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'projects', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Conversations & Messages
// ---------------------------------------------------------------------------

async function fetchConversationMessages(uid: string, conversationId: string): Promise<AiMessage[]> {
  const path = `users/${uid}/conversations/${conversationId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'conversations', conversationId, 'messages'),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    const msgs: AiMessage[] = snap.docs.map((d) => {
      const data = d.data();
      const role = data['role'] === 'assistant' ? 'assistant' : 'user';
      return {
        id: d.id,
        role,
        content: String(data['content'] ?? ''),
        createdAt: timestampToIso(data['createdAt']),
        ...(typeof data['model'] === 'string' && data['model'] ? { model: data['model'] } : {}),
        ...(typeof data['durationMs'] === 'number' ? { durationMs: data['durationMs'] } : {}),
        ...(typeof data['thoughts'] === 'string' && data['thoughts']
          ? { thoughts: data['thoughts'] }
          : {}),
        ...(Array.isArray(data['attachmentNames']) && data['attachmentNames'].length
          ? { attachmentNames: data['attachmentNames'].map((n) => String(n)) }
          : {}),
      };
    });
    // Sort chronologically (tie-break by id prefix so user message precedes assistant message)
    return msgs.sort((a, b) => {
      const cmp = a.createdAt.localeCompare(b.createdAt);
      if (cmp !== 0) return cmp;
      return a.id.localeCompare(b.id);
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fsFetchConversations(searchQuery?: string): Promise<AiConversation[]> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/conversations`;
  try {
    const q = query(
      collection(db, 'users', uid, 'conversations'),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    let list: AiConversation[] = snap.docs.map((d) => {
      const data = d.data();
      const proj = String(data['projectId'] ?? '');
      const modeVal = data['mode'];
      const mode: AiWorkspaceMode =
        modeVal === 'code' || modeVal === 'writing' || modeVal === 'analyze' ? modeVal : 'general';
      return {
        id: d.id,
        userId: String(data['userId'] ?? uid),
        title: String(data['title'] ?? 'New conversation'),
        projectId: proj || null,
        mode,
        messages: [],
        createdAt: timestampToIso(data['createdAt']),
        updatedAt: timestampToIso(data['updatedAt']),
      };
    });
    list = list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const needle = (searchQuery || '').trim().toLowerCase();
    if (needle) {
      list = list.filter((c) => c.title.toLowerCase().includes(needle));
    }
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fsFetchConversation(conversationId: string): Promise<AiConversation> {
  const uid = requireVerifiedUid();
  const cleanId = sanitizeOptionalId(conversationId);
  const path = `users/${uid}/conversations/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'conversations', cleanId));
    if (!snap.exists()) {
      throw new Error('Conversation not found.');
    }
    const data = snap.data();
    const messages = await fetchConversationMessages(uid, cleanId);
    const proj = String(data['projectId'] ?? '');
    const modeVal = data['mode'];
    const mode: AiWorkspaceMode =
      modeVal === 'code' || modeVal === 'writing' || modeVal === 'analyze' ? modeVal : 'general';
    return {
      id: snap.id,
      userId: String(data['userId'] ?? uid),
      title: String(data['title'] ?? 'New conversation'),
      projectId: proj || null,
      mode,
      messages,
      createdAt: timestampToIso(data['createdAt']),
      updatedAt: timestampToIso(data['updatedAt']),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fsSaveConversationExchange(input: {
  conversationId?: string | null;
  projectId?: string | null;
  mode: AiWorkspaceMode;
  userPrompt: string;
  attachmentNames?: string[];
  assistantReply: string;
  model?: string;
  processSteps?: AiProcessStep[];
  thoughts?: string;
  durationMs?: number;
}): Promise<{
  conversation: AiConversation;
  userMessage: AiMessage;
  assistantMessage: AiMessage;
}> {
  const uid = requireVerifiedUid();
  await ensureFirestoreUserProfile();

  const existingId = sanitizeOptionalId(input.conversationId);
  const convId = existingId || makeCleanId('cnv');
  const convPath = `users/${uid}/conversations/${convId}`;
  const convRef = doc(db, 'users', uid, 'conversations', convId);

  const safeProjectId = sanitizeOptionalId(input.projectId);
  const safeMode: AiWorkspaceMode =
    input.mode === 'code' || input.mode === 'writing' || input.mode === 'analyze'
      ? input.mode
      : 'general';
  const safePrompt = clampString(input.userPrompt.trim() || 'Message', 32000);
  const safeReply = clampString(input.assistantReply.trim() || 'Done.', 32000);
  const safeAttachments = (input.attachmentNames || [])
    .map((n) => n.trim().slice(0, 120))
    .filter((n) => n.length > 0)
    .slice(0, 4);
  const safeModel = input.model ? clampString(input.model.trim(), 80) : undefined;
  const safeThoughts = input.thoughts ? clampString(input.thoughts.trim(), 8000) : undefined;
  const safeDuration =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? Math.max(0, Math.min(600000, Math.round(input.durationMs)))
      : undefined;

  const tsPrefix = Date.now().toString(36);
  const userMsgId = `msg_${tsPrefix}_1_${makeCleanId('u').slice(2, 10)}`;
  const assistantMsgId = `msg_${tsPrefix}_2_${makeCleanId('a').slice(2, 10)}`;
  const nowIso = new Date().toISOString();
  const assistantIso = new Date(Date.now() + 1).toISOString();

  try {
    let existingData: Record<string, unknown> | null = null;
    if (existingId) {
      const existingSnap = await getDoc(convRef);
      if (existingSnap.exists()) {
        existingData = existingSnap.data();
      }
    }

    const batch = writeBatch(db);
    let title: string;
    let createdAtIso = nowIso;

    if (existingData) {
      title = String(existingData['title'] ?? deriveTitle(safePrompt));
      createdAtIso = timestampToIso(existingData['createdAt']);
      const prevCount =
        typeof existingData['messageCount'] === 'number' ? existingData['messageCount'] : 0;
      const nextCount = Math.min(500, Math.max(0, Math.round(prevCount) + 2));
      batch.update(convRef, {
        title: clampString(title, 120),
        projectId: safeProjectId,
        mode: safeMode,
        messageCount: nextCount,
        updatedAt: serverTimestamp(),
      });
    } else {
      title = clampString(deriveTitle(safePrompt), 120);
      batch.set(convRef, {
        userId: uid,
        title,
        projectId: safeProjectId,
        mode: safeMode,
        messageCount: 2,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const userMsgRef = doc(db, 'users', uid, 'conversations', convId, 'messages', userMsgId);
    const userPayload: Record<string, unknown> = {
      userId: uid,
      conversationId: convId,
      role: 'user',
      content: safePrompt,
      createdAt: serverTimestamp(),
    };
    if (safeAttachments.length > 0) {
      userPayload['attachmentNames'] = safeAttachments;
    }
    batch.set(userMsgRef, userPayload);

    const assistantMsgRef = doc(
      db,
      'users',
      uid,
      'conversations',
      convId,
      'messages',
      assistantMsgId,
    );
    const assistantPayload: Record<string, unknown> = {
      userId: uid,
      conversationId: convId,
      role: 'assistant',
      content: safeReply,
      createdAt: serverTimestamp(),
    };
    if (safeModel) assistantPayload['model'] = safeModel;
    if (safeDuration !== undefined) assistantPayload['durationMs'] = safeDuration;
    if (safeThoughts) assistantPayload['thoughts'] = safeThoughts;
    batch.set(assistantMsgRef, assistantPayload);

    await batch.commit();

    const userMessage: AiMessage = {
      id: userMsgId,
      role: 'user',
      content: safePrompt,
      createdAt: nowIso,
      ...(safeAttachments.length > 0 ? { attachmentNames: safeAttachments } : {}),
    };
    const assistantMessage: AiMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: safeReply,
      createdAt: assistantIso,
      ...(safeModel ? { model: safeModel } : {}),
      ...(safeDuration !== undefined ? { durationMs: safeDuration } : {}),
      ...(safeThoughts ? { thoughts: safeThoughts } : {}),
      ...(input.processSteps ? { processSteps: input.processSteps } : {}),
    };

    const existingMessages = existingData ? await fetchConversationMessages(uid, convId) : [userMessage, assistantMessage];
    const hasUser = existingMessages.some((m) => m.id === userMsgId);
    const hasAssistant = existingMessages.some((m) => m.id === assistantMsgId);
    const mergedMessages = existingMessages.map((m) =>
      m.id === assistantMsgId && input.processSteps ? { ...m, processSteps: input.processSteps } : m,
    );
    if (!hasUser) mergedMessages.push(userMessage);
    if (!hasAssistant) mergedMessages.push(assistantMessage);

    return {
      conversation: {
        id: convId,
        userId: uid,
        title,
        projectId: safeProjectId || null,
        mode: safeMode,
        messages: mergedMessages,
        createdAt: createdAtIso,
        updatedAt: assistantIso,
      },
      userMessage,
      assistantMessage,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, convPath);
  }
}

export async function fsDeleteConversation(conversationId: string): Promise<void> {
  const uid = requireVerifiedUid();
  const cleanId = sanitizeOptionalId(conversationId);
  const convPath = `users/${uid}/conversations/${cleanId}`;
  try {
    const msgsQuery = query(
      collection(db, 'users', uid, 'conversations', cleanId, 'messages'),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const msgsSnap = await getDocs(msgsQuery);
    if (!msgsSnap.empty) {
      const batch = writeBatch(db);
      msgsSnap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await deleteDoc(doc(db, 'users', uid, 'conversations', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, convPath);
  }
}

export async function fsClearAllConversations(): Promise<number> {
  const uid = requireVerifiedUid();
  const conversations = await fsFetchConversations();
  for (const conv of conversations) {
    await fsDeleteConversation(conv.id);
  }
  return conversations.length;
}

// ---------------------------------------------------------------------------
// Saved Items
// ---------------------------------------------------------------------------

export async function fsFetchSavedItems(): Promise<SavedItem[]> {
  const uid = requireVerifiedUid();
  const path = `users/${uid}/savedItems`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedItems'),
      where('userId', '==', uid),
      limit(QUERY_LIMIT),
    );
    const snap = await getDocs(q);
    const items: SavedItem[] = snap.docs.map((d) => {
      const data = d.data();
      const convId = String(data['conversationId'] ?? '');
      const projId = String(data['projectId'] ?? '');
      return {
        id: d.id,
        userId: String(data['userId'] ?? uid),
        title: String(data['title'] ?? 'Saved response'),
        content: String(data['content'] ?? ''),
        conversationId: convId || null,
        projectId: projId || null,
        createdAt: timestampToIso(data['createdAt']),
      };
    });
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fsCreateSavedItem(input: {
  title: string;
  content: string;
  conversationId?: string | null;
  projectId?: string | null;
}): Promise<SavedItem> {
  const uid = requireVerifiedUid();
  await ensureFirestoreUserProfile();
  const id = makeCleanId('sav');
  const path = `users/${uid}/savedItems/${id}`;
  const title = clampString((input.title || input.content.slice(0, 60)).trim() || 'Saved item', 120);
  const content = clampString(input.content.trim() || 'Saved item', 32000);
  const conversationId = sanitizeOptionalId(input.conversationId);
  const projectId = sanitizeOptionalId(input.projectId);
  const nowIso = new Date().toISOString();

  try {
    await setDoc(doc(db, 'users', uid, 'savedItems', id), {
      userId: uid,
      title,
      content,
      conversationId,
      projectId,
      createdAt: serverTimestamp(),
    });
    return {
      id,
      userId: uid,
      title,
      content,
      conversationId: conversationId || null,
      projectId: projectId || null,
      createdAt: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fsDeleteSavedItem(itemId: string): Promise<void> {
  const uid = requireVerifiedUid();
  const cleanId = sanitizeOptionalId(itemId);
  const path = `users/${uid}/savedItems/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedItems', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Settings & Preferences
// ---------------------------------------------------------------------------

export async function fsFetchSettings(): Promise<UserPreferences> {
  const uid = requireVerifiedUid();
  await ensureFirestoreUserProfile();
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) {
      return { theme: 'dark', defaultProjectId: null };
    }
    const data = snap.data();
    const theme: ThemeMode = data['theme'] === 'light' ? 'light' : 'dark';
    const defaultProjectId = String(data['defaultProjectId'] ?? '') || null;
    return { theme, defaultProjectId };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fsUpdateSettings(patch: {
  theme?: ThemeMode;
  defaultProjectId?: string | null;
  name?: string;
}): Promise<UserPreferences> {
  const uid = requireVerifiedUid();
  await ensureFirestoreUserProfile();
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  try {
    const snap = await getDoc(ref);
    const existing = snap.exists() ? snap.data() : {};
    const nextTheme: ThemeMode =
      patch.theme === 'light' || patch.theme === 'dark'
        ? patch.theme
        : existing['theme'] === 'light'
          ? 'light'
          : 'dark';
    const nextDefaultProjectId =
      patch.defaultProjectId !== undefined
        ? sanitizeOptionalId(patch.defaultProjectId)
        : sanitizeOptionalId(String(existing['defaultProjectId'] ?? ''));

    const updatePayload: Record<string, unknown> = {
      theme: nextTheme,
      defaultProjectId: nextDefaultProjectId,
      updatedAt: serverTimestamp(),
    };
    if (typeof patch.name === 'string' && patch.name.trim().length >= 1) {
      updatePayload['name'] = clampString(patch.name.trim(), 80);
    }

    await updateDoc(ref, updatePayload);
    return {
      theme: nextTheme,
      defaultProjectId: nextDefaultProjectId || null,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Dashboard Summary
// ---------------------------------------------------------------------------

export async function fsFetchDashboardSummary(aiStatus: AiEngineStatus): Promise<DashboardSummary> {
  const uid = requireVerifiedUid();
  await ensureFirestoreUserProfile();

  const [projects, conversations, savedItems] = await Promise.all([
    fsFetchProjects(),
    fsFetchConversations(),
    fsFetchSavedItems(),
  ]);

  // Estimate message count cleanly from conversation docs without reading every subcollection
  const convPath = `users/${uid}/conversations`;
  let totalMessages = 0;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'conversations'), where('userId', '==', uid), limit(QUERY_LIMIT)),
    );
    snap.docs.forEach((d) => {
      const count = d.data()['messageCount'];
      if (typeof count === 'number' && Number.isFinite(count)) {
        totalMessages += Math.max(0, Math.round(count));
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, convPath);
  }

  const recentActivity: ActivityEntry[] = [
    ...conversations.slice(0, 6).map((c) => ({
      id: `act_conv_${c.id}`,
      type: 'prompt' as const,
      label: c.title,
      targetId: c.id,
      timestamp: c.updatedAt,
    })),
    ...projects.slice(0, 4).map((p) => ({
      id: `act_proj_${p.id}`,
      type: 'project_created' as const,
      label: p.name,
      targetId: p.id,
      timestamp: p.updatedAt,
    })),
    ...savedItems.slice(0, 4).map((s) => ({
      id: `act_save_${s.id}`,
      type: 'saved_item' as const,
      label: s.title,
      targetId: s.id,
      timestamp: s.createdAt,
    })),
  ]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 8);

  return {
    counts: {
      projects: projects.length,
      conversations: conversations.length,
      messages: totalMessages,
      savedItems: savedItems.length,
    },
    recentProjects: projects.slice(0, 4),
    recentConversations: conversations.slice(0, 5),
    recentSaved: savedItems.slice(0, 4),
    recentActivity,
    aiStatus,
  };
}
