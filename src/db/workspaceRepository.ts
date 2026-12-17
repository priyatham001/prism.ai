import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm';
import { getDb } from './index.ts';
import { conversations, messages, projects, savedItems, users } from './schema.ts';
import type { AiEngineStatus, AiProcessStep, AiWorkspaceMode } from '../../server/aiService.ts';
import type {
  ActivityEntry,
  AiConversation,
  AiMessage,
  DashboardSummary,
  PrismProject,
  SavedItem,
  ThemeMode,
  UserPreferences,
} from '../../server/workspaceStore.ts';

const MAX_PROJECTS_PER_USER = 60;

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function toIso(date: Date | string | null | undefined): string {
  if (date instanceof Date) return date.toISOString();
  if (typeof date === 'string' && date.trim()) return date;
  return new Date().toISOString();
}

function normalizeMode(raw: string | null | undefined): AiWorkspaceMode {
  return raw === 'code' || raw === 'writing' || raw === 'analyze' ? raw : 'general';
}

function deriveTitle(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New conversation';
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : undefined;
  } catch {
    return undefined;
  }
}

function mapMessageRow(row: typeof messages.$inferSelect): AiMessage {
  const attachmentNames = parseJsonArray<string>(row.attachmentNamesJson);
  const processSteps = parseJsonArray<AiProcessStep>(row.processStepsJson);
  return {
    id: row.id,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    createdAt: toIso(row.createdAt),
    ...(row.model ? { model: row.model } : {}),
    ...(row.thoughts ? { thoughts: row.thoughts } : {}),
    ...(typeof row.durationMs === 'number' ? { durationMs: row.durationMs } : {}),
    ...(typeof row.tokensUsed === 'number' ? { tokensUsed: row.tokensUsed } : {}),
    ...(attachmentNames && attachmentNames.length > 0 ? { attachmentNames } : {}),
    ...(processSteps && processSteps.length > 0 ? { processSteps } : {}),
  };
}

/**
 * Atomic upsert synchronizing the authenticated user into PostgreSQL `users`
 * without concurrent insert race conditions.
 */
export async function syncSqlUser(input: {
  uid: string;
  email: string;
  name: string;
}): Promise<typeof users.$inferSelect> {
  try {
    const safeName = (input.name || input.email.split('@')[0] || 'Prism User').trim().slice(0, 80);
    const safeEmail = (input.email || `${input.uid}@local.invalid`).trim().slice(0, 254);
    const now = new Date();

    const db = await getDb();
    const result = await db
      .insert(users)
      .values({
        uid: input.uid,
        email: safeEmail,
        name: safeName,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: safeEmail,
          updatedAt: now,
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

async function resolveSqlUser(uid: string): Promise<typeof users.$inferSelect | null> {
  try {
    const db = await getDb();
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database user lookup failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export async function sqlListProjects(uid: string): Promise<PrismProject[]> {
  try {
    const db = await getDb();
    const rows = await db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        notes: projects.notes,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .innerJoin(users, eq(projects.userId, users.id))
      .where(eq(users.uid, uid))
      .orderBy(desc(projects.updatedAt));

    return rows.map((r) => ({
      id: r.id,
      userId: uid,
      name: r.name,
      description: r.description,
      notes: r.notes,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    }));
  } catch (error) {
    console.error('Database list projects failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlGetProject(uid: string, projectId: string): Promise<PrismProject | null> {
  try {
    const db = await getDb();
    const rows = await db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        notes: projects.notes,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .innerJoin(users, eq(projects.userId, users.id))
      .where(and(eq(users.uid, uid), eq(projects.id, projectId)))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: uid,
      name: row.name,
      description: row.description,
      notes: row.notes,
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  } catch (error) {
    console.error('Database get project failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlCreateProject(
  uid: string,
  input: { name: string; description?: string; notes?: string },
): Promise<PrismProject> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    throw new Error('User record not initialized.');
  }

  const existing = await sqlListProjects(uid);
  if (existing.length >= MAX_PROJECTS_PER_USER) {
    throw new Error('PROJECT_LIMIT_REACHED');
  }

  try {
    const id = makeId('prj');
    const now = new Date();
    const db = await getDb();
    const [inserted] = await db
      .insert(projects)
      .values({
        id,
        userId: userRow.id,
        name: input.name.trim().slice(0, 80),
        description: (input.description || '').trim().slice(0, 400),
        notes: (input.notes || '').trim().slice(0, 8000),
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return {
      id: inserted.id,
      userId: uid,
      name: inserted.name,
      description: inserted.description,
      notes: inserted.notes,
      createdAt: toIso(inserted.createdAt),
      updatedAt: toIso(inserted.updatedAt),
    };
  } catch (error) {
    console.error('Database create project failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlUpdateProject(
  uid: string,
  projectId: string,
  patch: { name?: string; description?: string; notes?: string },
): Promise<PrismProject | null> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return null;

  try {
    const db = await getDb();
    const existing = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userRow.id)))
      .limit(1);

    if (!existing[0]) return null;

    const [updated] = await db
      .update(projects)
      .set({
        name: patch.name !== undefined ? patch.name.trim().slice(0, 80) : existing[0].name,
        description:
          patch.description !== undefined
            ? patch.description.trim().slice(0, 400)
            : existing[0].description,
        notes: patch.notes !== undefined ? patch.notes.trim().slice(0, 8000) : existing[0].notes,
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, projectId), eq(projects.userId, userRow.id)))
      .returning();

    if (!updated) return null;
    return {
      id: updated.id,
      userId: uid,
      name: updated.name,
      description: updated.description,
      notes: updated.notes,
      createdAt: toIso(updated.createdAt),
      updatedAt: toIso(updated.updatedAt),
    };
  } catch (error) {
    console.error('Database update project failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlDeleteProject(uid: string, projectId: string): Promise<boolean> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return false;

  try {
    const db = await getDb();
    const deleted = await db
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userRow.id)))
      .returning({ id: projects.id });

    if (deleted.length === 0) return false;

    if (userRow.defaultProjectId === projectId) {
      await db
        .update(users)
        .set({ defaultProjectId: null, updatedAt: new Date() })
        .where(eq(users.id, userRow.id));
    }

    return true;
  } catch (error) {
    console.error('Database delete project failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Conversations & Messages
// ---------------------------------------------------------------------------

export async function sqlListConversations(
  uid: string,
  searchQuery?: string,
): Promise<AiConversation[]> {
  try {
    const db = await getDb();
    const convRows = await db
      .select({
        id: conversations.id,
        title: conversations.title,
        projectId: conversations.projectId,
        mode: conversations.mode,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
      })
      .from(conversations)
      .innerJoin(users, eq(conversations.userId, users.id))
      .where(eq(users.uid, uid))
      .orderBy(desc(conversations.updatedAt));

    if (convRows.length === 0) return [];

    const convIds = convRows.map((c) => c.id);
    const msgRows = await db
      .select()
      .from(messages)
      .where(inArray(messages.conversationId, convIds))
      .orderBy(asc(messages.createdAt), asc(messages.id));

    const msgsByConv = new Map<string, AiMessage[]>();
    for (const m of msgRows) {
      const list = msgsByConv.get(m.conversationId) || [];
      list.push(mapMessageRow(m));
      msgsByConv.set(m.conversationId, list);
    }

    let list: AiConversation[] = convRows.map((c) => ({
      id: c.id,
      userId: uid,
      title: c.title,
      projectId: c.projectId,
      mode: normalizeMode(c.mode),
      messages: msgsByConv.get(c.id) || [],
      createdAt: toIso(c.createdAt),
      updatedAt: toIso(c.updatedAt),
    }));

    const needle = (searchQuery || '').trim().toLowerCase();
    if (needle) {
      list = list.filter(
        (c) =>
          c.title.toLowerCase().includes(needle) ||
          c.messages.some((m) => m.content.toLowerCase().includes(needle)),
      );
    }

    return list;
  } catch (error) {
    console.error('Database list conversations failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlGetConversation(
  uid: string,
  conversationId: string,
): Promise<AiConversation | null> {
  try {
    const db = await getDb();
    const rows = await db
      .select({
        id: conversations.id,
        title: conversations.title,
        projectId: conversations.projectId,
        mode: conversations.mode,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
      })
      .from(conversations)
      .innerJoin(users, eq(conversations.userId, users.id))
      .where(and(eq(users.uid, uid), eq(conversations.id, conversationId)))
      .limit(1);

    const conv = rows[0];
    if (!conv) return null;

    const msgRows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conv.id))
      .orderBy(asc(messages.createdAt), asc(messages.id));

    return {
      id: conv.id,
      userId: uid,
      title: conv.title,
      projectId: conv.projectId,
      mode: normalizeMode(conv.mode),
      messages: msgRows.map(mapMessageRow),
      createdAt: toIso(conv.createdAt),
      updatedAt: toIso(conv.updatedAt),
    };
  } catch (error) {
    console.error('Database get conversation failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlAppendConversationExchange(input: {
  uid: string;
  conversationId?: string | null;
  replaceFromMessageId?: string | null;
  projectId?: string | null;
  mode: AiWorkspaceMode;
  userPrompt: string;
  attachmentNames?: string[];
  assistantReply: string;
  model: string;
  processSteps?: AiProcessStep[];
  thoughts?: string;
  durationMs?: number;
  tokensUsed?: number;
}): Promise<{
  conversation: AiConversation;
  userMessage: AiMessage;
  assistantMessage: AiMessage;
}> {
  const userRow = await resolveSqlUser(input.uid);
  if (!userRow) {
    throw new Error('User record not initialized.');
  }

  try {
    const db = await getDb();
    const now = new Date();
    const replyTime = new Date(now.getTime() + 1);
    let convId = input.conversationId || '';
    let existingConv: typeof conversations.$inferSelect | null = null;

    if (convId) {
      const found = await db
        .select()
        .from(conversations)
        .where(and(eq(conversations.id, convId), eq(conversations.userId, userRow.id)))
        .limit(1);
      existingConv = found[0] ?? null;
    }

    if (existingConv) {
      convId = existingConv.id;
      if (input.replaceFromMessageId) {
        const anchor = await db
          .select({ createdAt: messages.createdAt })
          .from(messages)
          .where(
            and(
              eq(messages.id, input.replaceFromMessageId),
              eq(messages.conversationId, convId),
              eq(messages.userId, userRow.id),
            ),
          )
          .limit(1);
        if (anchor[0]) {
          await db
            .delete(messages)
            .where(
              and(
                eq(messages.conversationId, convId),
                eq(messages.userId, userRow.id),
                gte(messages.createdAt, anchor[0].createdAt),
              ),
            );
        }
      }
      await db
        .update(conversations)
        .set({
          projectId: input.projectId ?? existingConv.projectId,
          mode: input.mode,
          updatedAt: replyTime,
        })
        .where(eq(conversations.id, convId));
    } else {
      convId = makeId('cnv');
      await db.insert(conversations).values({
        id: convId,
        userId: userRow.id,
        projectId: input.projectId ?? null,
        title: deriveTitle(input.userPrompt),
        mode: input.mode,
        createdAt: now,
        updatedAt: replyTime,
      });
    }

    const tsPrefix = Date.now().toString(36);
    const userMsgId = `msg_${tsPrefix}_1_${crypto.randomBytes(4).toString('hex')}`;
    const assistantMsgId = `msg_${tsPrefix}_2_${crypto.randomBytes(4).toString('hex')}`;

    const [insertedUser, insertedAssistant] = await db
      .insert(messages)
      .values([
        {
          id: userMsgId,
          conversationId: convId,
          userId: userRow.id,
          role: 'user',
          content: input.userPrompt,
          attachmentNamesJson:
            input.attachmentNames && input.attachmentNames.length > 0
              ? JSON.stringify(input.attachmentNames)
              : null,
          createdAt: now,
        },
        {
          id: assistantMsgId,
          conversationId: convId,
          userId: userRow.id,
          role: 'assistant',
          content: input.assistantReply,
          model: input.model,
          thoughts: input.thoughts || null,
          durationMs:
            typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
              ? Math.max(0, Math.round(input.durationMs))
              : null,
          tokensUsed:
            typeof input.tokensUsed === 'number' && Number.isFinite(input.tokensUsed)
              ? Math.max(0, Math.round(input.tokensUsed))
              : null,
          processStepsJson:
            input.processSteps && input.processSteps.length > 0
              ? JSON.stringify(input.processSteps)
              : null,
          createdAt: replyTime,
        },
      ])
      .returning();

    const fullConversation = await sqlGetConversation(input.uid, convId);
    if (!fullConversation) {
      throw new Error('Failed to load saved conversation.');
    }

    return {
      conversation: fullConversation,
      userMessage: mapMessageRow(insertedUser),
      assistantMessage: mapMessageRow(insertedAssistant),
    };
  } catch (error) {
    console.error('Database append conversation exchange failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlDeleteConversation(
  uid: string,
  conversationId: string,
): Promise<boolean> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return false;

  try {
    const db = await getDb();
    const deleted = await db
      .delete(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userRow.id)))
      .returning({ id: conversations.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database delete conversation failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlClearUserConversations(uid: string): Promise<number> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return 0;

  try {
    const db = await getDb();
    const deleted = await db
      .delete(conversations)
      .where(eq(conversations.userId, userRow.id))
      .returning({ id: conversations.id });
    return deleted.length;
  } catch (error) {
    console.error('Database clear conversations failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Saved Items
// ---------------------------------------------------------------------------

export async function sqlListSavedItems(uid: string): Promise<SavedItem[]> {
  try {
    const db = await getDb();
    const rows = await db
      .select({
        id: savedItems.id,
        title: savedItems.title,
        content: savedItems.content,
        conversationId: savedItems.conversationId,
        projectId: savedItems.projectId,
        createdAt: savedItems.createdAt,
      })
      .from(savedItems)
      .innerJoin(users, eq(savedItems.userId, users.id))
      .where(eq(users.uid, uid))
      .orderBy(desc(savedItems.createdAt));

    return rows.map((r) => ({
      id: r.id,
      userId: uid,
      title: r.title,
      content: r.content,
      conversationId: r.conversationId,
      projectId: r.projectId,
      createdAt: toIso(r.createdAt),
    }));
  } catch (error) {
    console.error('Database list saved items failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlCreateSavedItem(
  uid: string,
  input: {
    title: string;
    content: string;
    conversationId?: string | null;
    projectId?: string | null;
  },
): Promise<SavedItem> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    throw new Error('User record not initialized.');
  }

  try {
    const id = makeId('sav');
    const db = await getDb();
    const [inserted] = await db
      .insert(savedItems)
      .values({
        id,
        userId: userRow.id,
        title: input.title.trim().slice(0, 120) || 'Saved response',
        content: input.content.trim().slice(0, 32000),
        conversationId: input.conversationId ?? null,
        projectId: input.projectId ?? null,
        createdAt: new Date(),
      })
      .returning();

    return {
      id: inserted.id,
      userId: uid,
      title: inserted.title,
      content: inserted.content,
      conversationId: inserted.conversationId,
      projectId: inserted.projectId,
      createdAt: toIso(inserted.createdAt),
    };
  } catch (error) {
    console.error('Database create saved item failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlDeleteSavedItem(uid: string, itemId: string): Promise<boolean> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return false;

  try {
    const db = await getDb();
    const deleted = await db
      .delete(savedItems)
      .where(and(eq(savedItems.id, itemId), eq(savedItems.userId, userRow.id)))
      .returning({ id: savedItems.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database delete saved item failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Settings & Dashboard Summary
// ---------------------------------------------------------------------------

export async function sqlGetUserPreferences(uid: string): Promise<UserPreferences> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    return { theme: 'dark', defaultProjectId: null };
  }
  const theme: ThemeMode = userRow.theme === 'light' ? 'light' : 'dark';
  return {
    theme,
    defaultProjectId: userRow.defaultProjectId ?? null,
  };
}

export async function sqlUpdateUserPreferences(
  uid: string,
  patch: { theme?: ThemeMode; defaultProjectId?: string | null; name?: string },
): Promise<UserPreferences> {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    return {
      theme: patch.theme === 'light' ? 'light' : 'dark',
      defaultProjectId: patch.defaultProjectId ?? null,
    };
  }

  try {
    const nextTheme: ThemeMode =
      patch.theme === 'light' || patch.theme === 'dark'
        ? patch.theme
        : userRow.theme === 'light'
          ? 'light'
          : 'dark';
    const nextDefaultProjectId =
      patch.defaultProjectId !== undefined ? patch.defaultProjectId : userRow.defaultProjectId;
    const nextName =
      typeof patch.name === 'string' && patch.name.trim().length >= 2
        ? patch.name.trim().slice(0, 80)
        : userRow.name;

    const db = await getDb();
    await db
      .update(users)
      .set({
        theme: nextTheme,
        defaultProjectId: nextDefaultProjectId,
        name: nextName,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userRow.id));

    return {
      theme: nextTheme,
      defaultProjectId: nextDefaultProjectId ?? null,
    };
  } catch (error) {
    console.error('Database update preferences failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function sqlGetDashboardSummary(
  uid: string,
  aiStatus: AiEngineStatus,
): Promise<DashboardSummary> {
  const [userProjects, userConversations, userSaved] = await Promise.all([
    sqlListProjects(uid),
    sqlListConversations(uid),
    sqlListSavedItems(uid),
  ]);

  const totalMessages = userConversations.reduce((acc, conv) => acc + conv.messages.length, 0);

  const recentActivity: ActivityEntry[] = [
    ...userConversations.slice(0, 6).map((c) => ({
      id: `act_conv_${c.id}`,
      type: 'prompt' as const,
      label: c.title,
      targetId: c.id,
      timestamp: c.updatedAt,
    })),
    ...userProjects.slice(0, 4).map((p) => ({
      id: `act_proj_${p.id}`,
      type: 'project_created' as const,
      label: p.name,
      targetId: p.id,
      timestamp: p.updatedAt,
    })),
    ...userSaved.slice(0, 4).map((s) => ({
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
      projects: userProjects.length,
      conversations: userConversations.length,
      messages: totalMessages,
      savedItems: userSaved.length,
    },
    recentProjects: userProjects.slice(0, 4),
    recentConversations: userConversations.slice(0, 5),
    recentSaved: userSaved.slice(0, 4),
    recentActivity,
    aiStatus,
  };
}
