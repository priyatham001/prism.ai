import { relations } from 'drizzle-orm';
import { boolean, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  theme: text('theme').notNull().default('dark'),
  defaultProjectId: text('default_project_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  notes: text('notes').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const conversations = pgTable('conversations', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  mode: text('mode').notNull().default('general'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  content: text('content').notNull(),
  model: text('model'),
  thoughts: text('thoughts'),
  durationMs: integer('duration_ms'),
  tokensUsed: integer('tokens_used'),
  attachmentNamesJson: text('attachment_names_json'),
  processStepsJson: text('process_steps_json'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const savedItems = pgTable('saved_items', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  conversationId: text('conversation_id').references(() => conversations.id, {
    onDelete: 'set null',
  }),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// ---------------------------------------------------------------------------
// Team Documentation, Tasks, Prompt Archives, Versions & Audit Logs
// ---------------------------------------------------------------------------

export const teamMemberBindings = pgTable('team_member_bindings', {
  memberKey: text('member_key').primaryKey(),
  displayName: text('display_name').notNull(),
  code: text('code').notNull(),
  role: text('role').notNull(),
  emailsJson: text('emails_json').notNull().default('[]'),
  userIdsJson: text('user_ids_json').notNull().default('[]'),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const teamDocuments = pgTable('team_documents', {
  id: text('id').primaryKey(),
  memberKey: text('member_key').notNull(),
  subfolder: text('subfolder').notNull(),
  title: text('title').notNull(),
  fileName: text('file_name').notNull(),
  docType: text('doc_type').notNull().default('markdown'),
  mimeType: text('mime_type').notNull().default('text/markdown'),
  content: text('content').notNull().default(''),
  fileSize: integer('file_size').notNull().default(0),
  storageKey: text('storage_key'),
  origin: text('origin').notNull().default('new'),
  sharedWithTeam: boolean('shared_with_team').notNull().default(false),
  approvalStatus: text('approval_status').notNull().default('draft'),
  linkedProjectId: text('linked_project_id'),
  linkedTaskId: text('linked_task_id'),
  linkedPrUrl: text('linked_pr_url'),
  aiGeneratedLabel: text('ai_generated_label'),
  createdByUserId: text('created_by_user_id').notNull(),
  createdByName: text('created_by_name').notNull(),
  updatedByUserId: text('updated_by_user_id').notNull(),
  updatedByName: text('updated_by_name').notNull(),
  reviewedByName: text('reviewed_by_name'),
  reviewComment: text('review_comment'),
  reviewedAt: timestamp('reviewed_at'),
  versionCount: integer('version_count').notNull().default(1),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const teamDocumentVersions = pgTable('team_document_versions', {
  id: text('id').primaryKey(),
  documentId: text('document_id')
    .notNull()
    .references(() => teamDocuments.id, { onDelete: 'cascade' }),
  versionNumber: integer('version_number').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull().default(''),
  editedByUserId: text('edited_by_user_id').notNull(),
  editedByName: text('edited_by_name').notNull(),
  changeSummary: text('change_summary').notNull().default('Updated document'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const teamDocumentBlobs = pgTable('team_document_blobs', {
  storageKey: text('storage_key').primaryKey(),
  mimeType: text('mime_type').notNull(),
  dataBase64: text('data_base64').notNull(),
  size: integer('size').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const teamTasks = pgTable('team_tasks', {
  id: text('id').primaryKey(),
  memberKey: text('member_key').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status').notNull().default('todo'),
  priority: text('priority').notNull().default('medium'),
  projectId: text('project_id'),
  linkedDocIdsJson: text('linked_doc_ids_json').notNull().default('[]'),
  linkedPrUrl: text('linked_pr_url'),
  implementationReportDocId: text('implementation_report_doc_id'),
  createdByUserId: text('created_by_user_id').notNull(),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

export const teamPromptArchives = pgTable('team_prompt_archives', {
  id: text('id').primaryKey(),
  memberKey: text('member_key').notNull(),
  userId: text('user_id').notNull(),
  userName: text('user_name').notNull(),
  folderPath: text('folder_path').notNull(),
  promptText: text('prompt_text').notNull(),
  secretsRedactedCount: integer('secrets_redacted_count').notNull().default(0),
  projectId: text('project_id'),
  taskId: text('task_id'),
  provider: text('provider').notNull().default('gemini'),
  model: text('model').notNull().default('gemini-3.5-flash-lite'),
  executionStatus: text('execution_status').notNull().default('Submitted'),
  origin: text('origin').notNull().default('new'),
  conversationId: text('conversation_id'),
  assistantMessageId: text('assistant_message_id'),
  responseExcerpt: text('response_excerpt'),
  errorMessage: text('error_message'),
  durationMs: integer('duration_ms'),
  tokensUsed: integer('tokens_used'),
  switchedFromModel: text('switched_from_model'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const teamAuditLogs = pgTable('team_audit_logs', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id').notNull(),
  actorName: text('actor_name').notNull(),
  actorMemberKey: text('actor_member_key'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  targetMemberKey: text('target_member_key'),
  summary: text('summary').notNull(),
  metadataJson: text('metadata_json'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const groqSettings = pgTable('groq_settings', {
  id: text('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  defaultModel: text('default_model').notNull().default('llama-3.3-70b-versatile'),
  temperatureMilli: integer('temperature_milli').notNull().default(300),
  maxTokens: integer('max_tokens').notNull().default(2048),
  encryptedApiKey: text('encrypted_api_key'),
  maskedKeyHint: text('masked_key_hint'),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  projects: many(projects),
  conversations: many(conversations),
  messages: many(messages),
  savedItems: many(savedItems),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(users, {
    fields: [projects.userId],
    references: [users.id],
  }),
  conversations: many(conversations),
  savedItems: many(savedItems),
}));

export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  owner: one(users, {
    fields: [conversations.userId],
    references: [users.id],
  }),
  project: one(projects, {
    fields: [conversations.projectId],
    references: [projects.id],
  }),
  messages: many(messages),
  savedItems: many(savedItems),
}));

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
  owner: one(users, {
    fields: [messages.userId],
    references: [users.id],
  }),
}));

export const savedItemsRelations = relations(savedItems, ({ one }) => ({
  owner: one(users, {
    fields: [savedItems.userId],
    references: [users.id],
  }),
  conversation: one(conversations, {
    fields: [savedItems.conversationId],
    references: [conversations.id],
  }),
  project: one(projects, {
    fields: [savedItems.projectId],
    references: [projects.id],
  }),
}));

export const teamDocumentsRelations = relations(teamDocuments, ({ many }) => ({
  versions: many(teamDocumentVersions),
}));

export const teamDocumentVersionsRelations = relations(teamDocumentVersions, ({ one }) => ({
  document: one(teamDocuments, {
    fields: [teamDocumentVersions.documentId],
    references: [teamDocuments.id],
  }),
}));
