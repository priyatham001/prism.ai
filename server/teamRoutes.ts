import type { Express, NextFunction, Request, Response } from 'express';
import { PublicUser } from './authStore.ts';
import {
  MAX_UPLOAD_BYTES,
  TEAM_MEMBERS,
  TEAM_SUBFOLDERS,
  TeamDocOrigin,
  TeamDocType,
  TeamMemberIdentity,
  TeamMemberKey,
  TeamSubfolder,
  TeamTaskPriority,
  TeamTaskStatus,
  detectAllowedDocType,
  ensureTeamDirectoryStructure,
  extractPreviewTextFromUpload,
  isValidTeamMemberKey,
  isValidTeamSubfolder,
  makeTeamId,
  sanitizeFileName,
  sanitizePrUrl,
} from './teamUtils.ts';
import {
  appendTeamAuditLog,
  canAccessTask,
  canModifyDocument,
  canReadDocument,
  createTeamDocument,
  createTeamTask,
  deleteTeamDocument,
  deleteTeamTask,
  generateTaskImplementationReport,
  getCanonicalFolderTreeSummary,
  getTeamBlob,
  getTeamDocument,
  getTeamTask,
  listTeamAuditLogs,
  listTeamDocumentVersions,
  listTeamDocuments,
  listTeamMemberBindings,
  listTeamPromptArchives,
  listTeamTasks,
  resolveTeamMemberIdentity,
  saveTeamBlob,
  syncVerifiedRepoDocsIfNeeded,
  updateTeamDocument,
  updateTeamMemberBinding,
  updateTeamTask,
} from './teamService.ts';

interface TeamRouteDeps {
  requireAuth: (req: Request, res: Response, next: NextFunction) => Promise<void>;
  requireSameOrigin: (req: Request, res: Response, next: NextFunction) => void;
}

export function registerTeamRoutes(app: Express, deps: TeamRouteDeps): void {
  const { requireAuth, requireSameOrigin } = deps;
  ensureTeamDirectoryStructure();

  async function requireTeamMember(
    _req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const user = res.locals['user'] as PublicUser;
    const identity = await resolveTeamMemberIdentity(user);
    if (!identity.isTeamMember || !identity.memberKey) {
      res.status(403).json({
        error:
          'Team membership is required to access Team Documentation folders. Ask Super Admin Priyatham to bind your account.',
        code: 'FORBIDDEN_TEAM_MEMBER_REQUIRED',
      });
      return;
    }
    await syncVerifiedRepoDocsIfNeeded();
    res.locals['teamIdentity'] = identity;
    next();
  }

  function requireSuperAdmin(_req: Request, res: Response, next: NextFunction): void {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity | undefined;
    if (!identity?.isSuperAdmin) {
      res.status(403).json({
        error: 'Super Admin (Priyatham) access is required for this action.',
        code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
      });
      return;
    }
    next();
  }

  // Identity & Roster
  app.get('/api/team/me', requireAuth, async (_req, res) => {
    const user = res.locals['user'] as PublicUser;
    try {
      const identity = await resolveTeamMemberIdentity(user);
      if (identity.isTeamMember) {
        await syncVerifiedRepoDocsIfNeeded();
      }
      res.json({
        ok: true,
        identity,
        membersPublic: TEAM_MEMBERS,
        subfolders: TEAM_SUBFOLDERS,
      });
    } catch (err) {
      console.error('Team identity lookup error:', err);
      res.status(500).json({ error: 'Unable to resolve team identity.' });
    }
  });

  app.get('/api/team/members', requireAuth, requireTeamMember, async (_req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    try {
      if (identity.isSuperAdmin) {
        const bindings = await listTeamMemberBindings();
        res.json({ ok: true, members: bindings, meta: TEAM_MEMBERS });
        return;
      }
      res.json({
        ok: true,
        members: TEAM_MEMBERS.map((m) => ({
          memberKey: m.key,
          displayName: m.displayName,
          code: m.code,
          role: m.role,
          emails: [],
          userIds: [],
          updatedBy: null,
          updatedAt: '',
        })),
        meta: TEAM_MEMBERS,
      });
    } catch (err) {
      console.error('List team members error:', err);
      res.status(500).json({ error: 'Unable to load team members.' });
    }
  });

  app.patch(
    '/api/team/members/:memberKey',
    requireSameOrigin,
    requireAuth,
    requireTeamMember,
    requireSuperAdmin,
    async (req, res) => {
      const user = res.locals['user'] as PublicUser;
      const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
      const rawKey = String(req.params['memberKey'] || '').toLowerCase();
      if (!isValidTeamMemberKey(rawKey)) {
        res.status(400).json({ error: 'Invalid team member key.' });
        return;
      }

      const emails = Array.isArray(req.body?.emails)
        ? req.body.emails.filter((e: unknown): e is string => typeof e === 'string')
        : undefined;
      const userIds = Array.isArray(req.body?.userIds)
        ? req.body.userIds.filter((u: unknown): u is string => typeof u === 'string')
        : undefined;

      try {
        const updated = await updateTeamMemberBinding(rawKey, {
          emails,
          userIds,
          updatedBy: identity.displayName || user.name,
        });
        await appendTeamAuditLog({
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          actorMemberKey: identity.memberKey,
          action: 'member_binding_updated',
          targetType: 'member_binding',
          targetId: rawKey,
          targetMemberKey: rawKey,
          summary: `Updated account bindings for ${updated.displayName} (${updated.emails.length} emails, ${updated.userIds.length} user IDs)`,
        });
        res.json({ ok: true, binding: updated });
      } catch (err) {
        console.error('Update member binding error:', err);
        res.status(500).json({ error: 'Unable to update member account bindings.' });
      }
    },
  );

  // Canonical Folder Tree
  app.get('/api/team/folders', requireAuth, requireTeamMember, async (_req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    try {
      const [allDocs, allPrompts] = await Promise.all([
        listTeamDocuments(identity.isSuperAdmin ? {} : { memberKey: identity.memberKey! }),
        listTeamPromptArchives(identity.isSuperAdmin ? {} : { memberKey: identity.memberKey! }),
      ]);
      const tree = getCanonicalFolderTreeSummary(identity, allDocs, allPrompts);
      res.json({ ok: true, tree });
    } catch (err) {
      console.error('Folder tree error:', err);
      res.status(500).json({ error: 'Unable to load documentation folders.' });
    }
  });

  // Documents CRUD, Upload, Download, Version History, Submit & Review
  app.get('/api/team/docs', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const rawMemberKey = typeof req.query['memberKey'] === 'string' ? req.query['memberKey'].toLowerCase() : '';
    const requestedMemberKey = isValidTeamMemberKey(rawMemberKey) ? rawMemberKey : undefined;
    const rawSubfolder = typeof req.query['subfolder'] === 'string' ? req.query['subfolder'] : '';
    const subfolder = isValidTeamSubfolder(rawSubfolder) ? rawSubfolder : undefined;
    const rawDocType = typeof req.query['docType'] === 'string' ? req.query['docType'] : undefined;
    const docType =
      rawDocType === 'markdown' || rawDocType === 'txt' || rawDocType === 'pdf' || rawDocType === 'docx'
        ? (rawDocType as TeamDocType)
        : undefined;
    const approvalStatus =
      typeof req.query['approvalStatus'] === 'string' &&
      ['draft', 'pending_review', 'approved', 'changes_requested'].includes(req.query['approvalStatus'])
        ? (req.query['approvalStatus'] as 'draft' | 'pending_review' | 'approved' | 'changes_requested')
        : undefined;
    const origin =
      req.query['origin'] === 'new' || req.query['origin'] === 'imported'
        ? (req.query['origin'] as TeamDocOrigin)
        : undefined;

    if (
      !identity.isSuperAdmin &&
      requestedMemberKey &&
      requestedMemberKey !== identity.memberKey &&
      subfolder === 'Prompts'
    ) {
      res.status(403).json({
        error: 'Prompts folders are private to each team member and Super Admin.',
        code: 'FORBIDDEN_CROSS_MEMBER_PROMPTS',
      });
      return;
    }

    try {
      const docs = await listTeamDocuments({
        memberKey: requestedMemberKey,
        subfolder,
        docType,
        approvalStatus,
        origin,
        projectId: typeof req.query['projectId'] === 'string' ? req.query['projectId'] : undefined,
        taskId: typeof req.query['taskId'] === 'string' ? req.query['taskId'] : undefined,
        q: typeof req.query['q'] === 'string' ? req.query['q'] : undefined,
        fromDate: typeof req.query['fromDate'] === 'string' ? req.query['fromDate'] : undefined,
        toDate: typeof req.query['toDate'] === 'string' ? req.query['toDate'] : undefined,
      });

      const filtered = identity.isSuperAdmin
        ? docs
        : docs.filter((d) => canReadDocument(identity, d));

      res.json({ ok: true, documents: filtered });
    } catch (err) {
      console.error('List team docs error:', err);
      res.status(500).json({ error: 'Unable to load team documents.' });
    }
  });

  app.get('/api/team/docs/:id', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const docId = String(req.params['id'] || '');
    try {
      const doc = await getTeamDocument(docId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (!canReadDocument(identity, doc)) {
        res.status(403).json({
          error: 'You do not have permission to view this private team document.',
          code: 'FORBIDDEN_DOCUMENT',
        });
        return;
      }
      res.json({ ok: true, document: doc });
    } catch (err) {
      console.error('Get team doc error:', err);
      res.status(500).json({ error: 'Unable to load document.' });
    }
  });

  app.get('/api/team/docs/:id/download', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const docId = String(req.params['id'] || '');
    try {
      const doc = await getTeamDocument(docId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (!canReadDocument(identity, doc)) {
        res.status(403).json({
          error: 'You do not have permission to download this document.',
          code: 'FORBIDDEN_DOCUMENT',
        });
        return;
      }

      const safeDownloadName = sanitizeFileName(doc.fileName, `${doc.id}.txt`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);

      if (doc.storageKey) {
        const blob = await getTeamBlob(doc.storageKey);
        if (blob) {
          res.setHeader('Content-Type', doc.mimeType || blob.mimeType);
          res.send(blob.buffer);
          return;
        }
      }

      res.setHeader('Content-Type', doc.mimeType || 'text/markdown; charset=utf-8');
      res.send(Buffer.from(doc.content, 'utf8'));
    } catch (err) {
      console.error('Download team doc error:', err);
      res.status(500).json({ error: 'Unable to download document.' });
    }
  });

  app.post('/api/team/docs', requireSameOrigin, requireAuth, requireTeamMember, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;

    const requestedMemberKey =
      typeof req.body?.memberKey === 'string' && isValidTeamMemberKey(req.body.memberKey.toLowerCase())
        ? (req.body.memberKey.toLowerCase() as TeamMemberKey)
        : identity.memberKey!;

    if (!identity.isSuperAdmin && requestedMemberKey !== identity.memberKey) {
      res.status(403).json({
        error: 'You can only create documents inside your own documentation folder.',
        code: 'FORBIDDEN_CROSS_MEMBER_WRITE',
      });
      return;
    }

    const subfolder: TeamSubfolder = isValidTeamSubfolder(req.body?.subfolder)
      ? req.body.subfolder
      : 'Documentation';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const docType = req.body?.docType === 'txt' ? 'txt' : 'markdown';
    const sharedWithTeam = req.body?.sharedWithTeam === true;
    const linkedProjectId =
      typeof req.body?.linkedProjectId === 'string' && req.body.linkedProjectId.trim()
        ? req.body.linkedProjectId.trim()
        : null;
    const linkedTaskId =
      typeof req.body?.linkedTaskId === 'string' && req.body.linkedTaskId.trim()
        ? req.body.linkedTaskId.trim()
        : null;
    const linkedPrUrl = sanitizePrUrl(req.body?.linkedPrUrl);

    if (!title || title.length > 160) {
      res.status(400).json({ error: 'Document title must be between 1 and 160 characters.' });
      return;
    }

    try {
      const doc = await createTeamDocument({
        memberKey: requestedMemberKey,
        subfolder,
        title,
        docType,
        content,
        origin: 'new',
        sharedWithTeam,
        approvalStatus: 'draft',
        linkedProjectId,
        linkedTaskId,
        linkedPrUrl,
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        changeSummary: 'Created document',
      });

      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: 'document_created',
        targetType: 'document',
        targetId: doc.id,
        targetMemberKey: doc.memberKey,
        summary: `Created "${doc.title}" in ${doc.folderPath}`,
      });

      res.status(201).json({ ok: true, document: doc });
    } catch (err) {
      console.error('Create team doc error:', err);
      res.status(500).json({ error: 'Unable to create document.' });
    }
  });

  app.post(
    '/api/team/docs/upload',
    requireSameOrigin,
    requireAuth,
    requireTeamMember,
    async (req, res) => {
      const user = res.locals['user'] as PublicUser;
      const identity = res.locals['teamIdentity'] as TeamMemberIdentity;

      const requestedMemberKey =
        typeof req.body?.memberKey === 'string' && isValidTeamMemberKey(req.body.memberKey.toLowerCase())
          ? (req.body.memberKey.toLowerCase() as TeamMemberKey)
          : identity.memberKey!;

      if (!identity.isSuperAdmin && requestedMemberKey !== identity.memberKey) {
        res.status(403).json({
          error: 'You can only upload files into your own documentation folder.',
          code: 'FORBIDDEN_CROSS_MEMBER_WRITE',
        });
        return;
      }

      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
      const contentBase64 = typeof req.body?.contentBase64 === 'string' ? req.body.contentBase64.trim() : '';
      const subfolder: TeamSubfolder = isValidTeamSubfolder(req.body?.subfolder)
        ? req.body.subfolder
        : 'Documentation';

      if (!fileName || !contentBase64) {
        res.status(400).json({ error: 'File name and file payload are required.' });
        return;
      }

      const cleanBase64 = contentBase64.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
        res.status(400).json({ error: 'Uploaded file must be between 1 byte and 4 MB.' });
        return;
      }

      const detected = detectAllowedDocType(fileName, buffer);
      if (!detected) {
        res.status(400).json({
          error: 'Unsupported or invalid file format. Allowed formats: PDF, DOCX, Markdown (.md), and TXT (.txt).',
        });
        return;
      }

      const safeName = sanitizeFileName(fileName);
      const title =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 160)
          : safeName.replace(/\.[^.]+$/, '');
      const sharedWithTeam = req.body?.sharedWithTeam === true;
      const linkedProjectId =
        typeof req.body?.linkedProjectId === 'string' && req.body.linkedProjectId.trim()
          ? req.body.linkedProjectId.trim()
          : null;
      const linkedTaskId =
        typeof req.body?.linkedTaskId === 'string' && req.body.linkedTaskId.trim()
          ? req.body.linkedTaskId.trim()
          : null;
      const linkedPrUrl = sanitizePrUrl(req.body?.linkedPrUrl);

      try {
        const storageKey = makeTeamId('blob');
        await saveTeamBlob(storageKey, detected.mimeType, buffer);
        const previewText = extractPreviewTextFromUpload(detected.docType, buffer);

        const doc = await createTeamDocument({
          memberKey: requestedMemberKey,
          subfolder,
          title,
          fileName: safeName,
          docType: detected.docType,
          mimeType: detected.mimeType,
          content: previewText,
          fileSize: buffer.length,
          storageKey,
          origin: 'new',
          sharedWithTeam,
          approvalStatus: 'draft',
          linkedProjectId,
          linkedTaskId,
          linkedPrUrl,
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          changeSummary: `Uploaded ${safeName} (${detected.docType.toUpperCase()})`,
        });

        await appendTeamAuditLog({
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          actorMemberKey: identity.memberKey,
          action: 'document_uploaded',
          targetType: 'document',
          targetId: doc.id,
          targetMemberKey: doc.memberKey,
          summary: `Uploaded "${doc.fileName}" (${doc.fileSize} bytes) to ${doc.folderPath}`,
        });

        res.status(201).json({ ok: true, document: doc });
      } catch (err) {
        console.error('Upload team doc error:', err);
        res.status(500).json({ error: 'Unable to upload document.' });
      }
    },
  );

  app.patch('/api/team/docs/:id', requireSameOrigin, requireAuth, requireTeamMember, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const docId = String(req.params['id'] || '');

    try {
      const existing = await getTeamDocument(docId);
      if (!existing) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (!canModifyDocument(identity, existing)) {
        res.status(403).json({
          error: 'Only the document owner or Super Admin Priyatham can modify this document.',
          code: 'FORBIDDEN_DOCUMENT_EDIT',
        });
        return;
      }

      const patch = {
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        content: typeof req.body?.content === 'string' ? req.body.content : undefined,
        subfolder: isValidTeamSubfolder(req.body?.subfolder) ? req.body.subfolder : undefined,
        sharedWithTeam:
          typeof req.body?.sharedWithTeam === 'boolean' ? req.body.sharedWithTeam : undefined,
        linkedProjectId:
          req.body?.linkedProjectId === null
            ? null
            : typeof req.body?.linkedProjectId === 'string'
              ? req.body.linkedProjectId.trim() || null
              : undefined,
        linkedTaskId:
          req.body?.linkedTaskId === null
            ? null
            : typeof req.body?.linkedTaskId === 'string'
              ? req.body.linkedTaskId.trim() || null
              : undefined,
        linkedPrUrl:
          req.body?.linkedPrUrl === null
            ? null
            : req.body?.linkedPrUrl !== undefined
              ? sanitizePrUrl(req.body.linkedPrUrl)
              : undefined,
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        changeSummary:
          typeof req.body?.changeSummary === 'string' && req.body.changeSummary.trim()
            ? req.body.changeSummary.trim().slice(0, 120)
            : 'Updated document',
      };

      const updated = await updateTeamDocument(docId, patch);
      if (!updated) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: 'document_updated',
        targetType: 'document',
        targetId: updated.id,
        targetMemberKey: updated.memberKey,
        summary: `Updated "${updated.title}" (v${updated.versionCount})`,
      });

      res.json({ ok: true, document: updated });
    } catch (err) {
      console.error('Update team doc error:', err);
      res.status(500).json({ error: 'Unable to update document.' });
    }
  });

  app.delete('/api/team/docs/:id', requireSameOrigin, requireAuth, requireTeamMember, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const docId = String(req.params['id'] || '');
    try {
      const existing = await getTeamDocument(docId);
      if (!existing) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (!canModifyDocument(identity, existing)) {
        res.status(403).json({
          error: 'Only the document owner or Super Admin Priyatham can delete this document.',
          code: 'FORBIDDEN_DOCUMENT_DELETE',
        });
        return;
      }
      const deleted = await deleteTeamDocument(docId);
      if (!deleted) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: 'document_deleted',
        targetType: 'document',
        targetId: existing.id,
        targetMemberKey: existing.memberKey,
        summary: `Deleted "${existing.title}" from ${existing.folderPath}`,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete team doc error:', err);
      res.status(500).json({ error: 'Unable to delete document.' });
    }
  });

  app.get('/api/team/docs/:id/versions', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const docId = String(req.params['id'] || '');
    try {
      const existing = await getTeamDocument(docId);
      if (!existing) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (!canReadDocument(identity, existing)) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const versions = await listTeamDocumentVersions(docId);
      res.json({ ok: true, versions });
    } catch (err) {
      console.error('List doc versions error:', err);
      res.status(500).json({ error: 'Unable to load document version history.' });
    }
  });

  app.post(
    '/api/team/docs/:id/revert/:versionId',
    requireSameOrigin,
    requireAuth,
    requireTeamMember,
    async (req, res) => {
      const user = res.locals['user'] as PublicUser;
      const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
      const docId = String(req.params['id'] || '');
      const versionId = String(req.params['versionId'] || '');
      try {
        const existing = await getTeamDocument(docId);
        if (!existing) {
          res.status(404).json({ error: 'Document not found.' });
          return;
        }
        if (!canModifyDocument(identity, existing)) {
          res.status(403).json({ error: 'Forbidden.' });
          return;
        }
        const versions = await listTeamDocumentVersions(docId);
        const target = versions.find((v) => v.id === versionId);
        if (!target) {
          res.status(404).json({ error: 'Version not found.' });
          return;
        }
        const updated = await updateTeamDocument(docId, {
          title: target.title,
          content: target.content,
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          changeSummary: `Reverted to v${target.versionNumber}`,
        });
        await appendTeamAuditLog({
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          actorMemberKey: identity.memberKey,
          action: 'document_reverted',
          targetType: 'document',
          targetId: docId,
          targetMemberKey: existing.memberKey,
          summary: `Reverted "${existing.title}" to version ${target.versionNumber}`,
        });
        res.json({ ok: true, document: updated });
      } catch (err) {
        console.error('Revert doc version error:', err);
        res.status(500).json({ error: 'Unable to revert document version.' });
      }
    },
  );

  app.post(
    '/api/team/docs/:id/submit',
    requireSameOrigin,
    requireAuth,
    requireTeamMember,
    async (req, res) => {
      const user = res.locals['user'] as PublicUser;
      const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
      const docId = String(req.params['id'] || '');
      try {
        const existing = await getTeamDocument(docId);
        if (!existing) {
          res.status(404).json({ error: 'Document not found.' });
          return;
        }
        if (!canModifyDocument(identity, existing)) {
          res.status(403).json({ error: 'Forbidden.' });
          return;
        }
        const updated = await updateTeamDocument(docId, {
          approvalStatus: 'pending_review',
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          createVersion: false,
        });
        await appendTeamAuditLog({
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          actorMemberKey: identity.memberKey,
          action: 'document_submitted_for_review',
          targetType: 'document',
          targetId: docId,
          targetMemberKey: existing.memberKey,
          summary: `Submitted "${existing.title}" for Super Admin Priyatham review`,
        });
        res.json({ ok: true, document: updated });
      } catch (err) {
        console.error('Submit doc error:', err);
        res.status(500).json({ error: 'Unable to submit document for review.' });
      }
    },
  );

  app.post(
    '/api/team/docs/:id/review',
    requireSameOrigin,
    requireAuth,
    requireTeamMember,
    requireSuperAdmin,
    async (req, res) => {
      const user = res.locals['user'] as PublicUser;
      const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
      const docId = String(req.params['id'] || '');
      const decision = req.body?.decision;
      if (decision !== 'approved' && decision !== 'changes_requested') {
        res.status(400).json({ error: 'Decision must be "approved" or "changes_requested".' });
        return;
      }
      const comment =
        typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 600) : null;

      try {
        const existing = await getTeamDocument(docId);
        if (!existing) {
          res.status(404).json({ error: 'Document not found.' });
          return;
        }
        const updated = await updateTeamDocument(docId, {
          approvalStatus: decision,
          reviewedByName: identity.displayName || user.name,
          reviewComment: comment,
          reviewedAt: new Date().toISOString(),
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          createVersion: false,
        });
        await appendTeamAuditLog({
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
          actorMemberKey: identity.memberKey,
          action: decision === 'approved' ? 'document_approved' : 'document_changes_requested',
          targetType: 'document',
          targetId: docId,
          targetMemberKey: existing.memberKey,
          summary: `${decision === 'approved' ? 'Approved' : 'Requested changes on'} "${existing.title}"`,
        });
        res.json({ ok: true, document: updated });
      } catch (err) {
        console.error('Review doc error:', err);
        res.status(500).json({ error: 'Unable to review document.' });
      }
    },
  );

  // Tasks + Automated Implementation Reports
  app.get('/api/team/tasks', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const rawMemberKey = typeof req.query['memberKey'] === 'string' ? req.query['memberKey'].toLowerCase() : '';
    const requestedMemberKey = isValidTeamMemberKey(rawMemberKey) ? rawMemberKey : undefined;

    if (!identity.isSuperAdmin && requestedMemberKey && requestedMemberKey !== identity.memberKey) {
      res.status(403).json({ error: 'You can only view your own tasks.', code: 'FORBIDDEN_TASKS' });
      return;
    }

    try {
      const tasks = await listTeamTasks(
        identity.isSuperAdmin ? requestedMemberKey : identity.memberKey!,
      );
      res.json({ ok: true, tasks });
    } catch (err) {
      console.error('List team tasks error:', err);
      res.status(500).json({ error: 'Unable to load tasks.' });
    }
  });

  app.post('/api/team/tasks', requireSameOrigin, requireAuth, requireTeamMember, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const requestedMemberKey =
      typeof req.body?.memberKey === 'string' && isValidTeamMemberKey(req.body.memberKey.toLowerCase())
        ? (req.body.memberKey.toLowerCase() as TeamMemberKey)
        : identity.memberKey!;

    if (!identity.isSuperAdmin && requestedMemberKey !== identity.memberKey) {
      res.status(403).json({ error: 'You can only create tasks for yourself.' });
      return;
    }

    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > 160) {
      res.status(400).json({ error: 'Task title must be between 1 and 160 characters.' });
      return;
    }

    const priority: TeamTaskPriority =
      req.body?.priority === 'low' || req.body?.priority === 'high' ? req.body.priority : 'medium';

    try {
      const task = await createTeamTask({
        memberKey: requestedMemberKey,
        title,
        description: typeof req.body?.description === 'string' ? req.body.description : '',
        priority,
        projectId:
          typeof req.body?.projectId === 'string' && req.body.projectId.trim()
            ? req.body.projectId.trim()
            : null,
        linkedDocIds: Array.isArray(req.body?.linkedDocIds)
          ? req.body.linkedDocIds.filter((x: unknown): x is string => typeof x === 'string')
          : [],
        linkedPrUrl: sanitizePrUrl(req.body?.linkedPrUrl),
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
      });

      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: 'task_created',
        targetType: 'task',
        targetId: task.id,
        targetMemberKey: task.memberKey,
        summary: `Created task "${task.title}" (${task.priority})`,
      });

      res.status(201).json({ ok: true, task });
    } catch (err) {
      console.error('Create task error:', err);
      res.status(500).json({ error: 'Unable to create task.' });
    }
  });

  app.patch('/api/team/tasks/:id', requireSameOrigin, requireAuth, requireTeamMember, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const taskId = String(req.params['id'] || '');

    try {
      const existing = await getTeamTask(taskId);
      if (!existing) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }
      if (!canAccessTask(identity, existing)) {
        res.status(403).json({ error: 'You can only modify your own tasks.' });
        return;
      }

      const nextStatus: TeamTaskStatus | undefined =
        req.body?.status === 'todo' ||
        req.body?.status === 'in_progress' ||
        req.body?.status === 'completed'
          ? req.body.status
          : undefined;
      const transitioningToCompleted =
        nextStatus === 'completed' && existing.status !== 'completed';

      const updated = await updateTeamTask(taskId, {
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        description: typeof req.body?.description === 'string' ? req.body.description : undefined,
        status: nextStatus,
        priority:
          req.body?.priority === 'low' ||
          req.body?.priority === 'medium' ||
          req.body?.priority === 'high'
            ? req.body.priority
            : undefined,
        projectId:
          req.body?.projectId === null
            ? null
            : typeof req.body?.projectId === 'string'
              ? req.body.projectId.trim() || null
              : undefined,
        linkedDocIds: Array.isArray(req.body?.linkedDocIds)
          ? req.body.linkedDocIds.filter((x: unknown): x is string => typeof x === 'string')
          : undefined,
        linkedPrUrl:
          req.body?.linkedPrUrl === null
            ? null
            : req.body?.linkedPrUrl !== undefined
              ? sanitizePrUrl(req.body.linkedPrUrl)
              : undefined,
        completedAt: transitioningToCompleted
          ? new Date().toISOString()
          : nextStatus && nextStatus !== 'completed'
            ? null
            : undefined,
      });

      if (!updated) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      let implementationReport = null;
      if (transitioningToCompleted && !updated.implementationReportDocId) {
        implementationReport = await generateTaskImplementationReport({
          task: updated,
          actorUserId: user.id,
          actorName: identity.displayName || user.name,
        });
        updated.implementationReportDocId = implementationReport.id;
      }

      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: transitioningToCompleted ? 'task_completed' : 'task_updated',
        targetType: 'task',
        targetId: updated.id,
        targetMemberKey: updated.memberKey,
        summary: transitioningToCompleted
          ? `Completed task "${updated.title}"`
          : `Updated task "${updated.title}" (${updated.status})`,
      });

      res.json({ ok: true, task: updated, implementationReport });
    } catch (err) {
      console.error('Update task error:', err);
      res.status(500).json({ error: 'Unable to update task.' });
    }
  });

  app.delete('/api/team/tasks/:id', requireSameOrigin, requireAuth, requireTeamMember, async (req, res) => {
    const user = res.locals['user'] as PublicUser;
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const taskId = String(req.params['id'] || '');
    try {
      const existing = await getTeamTask(taskId);
      if (!existing) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }
      if (!canAccessTask(identity, existing)) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      await deleteTeamTask(taskId);
      await appendTeamAuditLog({
        actorUserId: user.id,
        actorName: identity.displayName || user.name,
        actorMemberKey: identity.memberKey,
        action: 'task_deleted',
        targetType: 'task',
        targetId: taskId,
        targetMemberKey: existing.memberKey,
        summary: `Deleted task "${existing.title}"`,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete task error:', err);
      res.status(500).json({ error: 'Unable to delete task.' });
    }
  });

  // Complete Prompt Archive (Private per member; Priyatham sees all 4)
  app.get('/api/team/prompts', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const rawMemberKey = typeof req.query['memberKey'] === 'string' ? req.query['memberKey'].toLowerCase() : '';
    const requestedMemberKey = isValidTeamMemberKey(rawMemberKey) ? rawMemberKey : undefined;

    if (!identity.isSuperAdmin && requestedMemberKey && requestedMemberKey !== identity.memberKey) {
      res.status(403).json({
        error: 'You can only view prompts inside your own folder.',
        code: 'FORBIDDEN_CROSS_MEMBER_PROMPTS',
      });
      return;
    }

    try {
      const prompts = await listTeamPromptArchives({
        memberKey: identity.isSuperAdmin ? requestedMemberKey : identity.memberKey!,
        projectId: typeof req.query['projectId'] === 'string' ? req.query['projectId'] : undefined,
        taskId: typeof req.query['taskId'] === 'string' ? req.query['taskId'] : undefined,
        provider: typeof req.query['provider'] === 'string' ? req.query['provider'] : undefined,
        executionStatus:
          typeof req.query['executionStatus'] === 'string'
            ? req.query['executionStatus']
            : undefined,
        origin:
          req.query['origin'] === 'new' || req.query['origin'] === 'imported'
            ? (req.query['origin'] as TeamDocOrigin)
            : undefined,
        fromDate: typeof req.query['fromDate'] === 'string' ? req.query['fromDate'] : undefined,
        toDate: typeof req.query['toDate'] === 'string' ? req.query['toDate'] : undefined,
        q: typeof req.query['q'] === 'string' ? req.query['q'] : undefined,
      });

      res.json({ ok: true, prompts });
    } catch (err) {
      console.error('List prompt archives error:', err);
      res.status(500).json({ error: 'Unable to load prompt archive.' });
    }
  });

  app.get('/api/team/prompts/export', requireAuth, requireTeamMember, async (req, res) => {
    const identity = res.locals['teamIdentity'] as TeamMemberIdentity;
    const rawMemberKey = typeof req.query['memberKey'] === 'string' ? req.query['memberKey'].toLowerCase() : '';
    const requestedMemberKey = isValidTeamMemberKey(rawMemberKey) ? rawMemberKey : undefined;
    const format = req.query['format'] === 'csv' ? 'csv' : 'json';

    if (!identity.isSuperAdmin && requestedMemberKey && requestedMemberKey !== identity.memberKey) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    try {
      const prompts = await listTeamPromptArchives({
        memberKey: identity.isSuperAdmin ? requestedMemberKey : identity.memberKey!,
        provider: typeof req.query['provider'] === 'string' ? req.query['provider'] : undefined,
        executionStatus:
          typeof req.query['executionStatus'] === 'string'
            ? req.query['executionStatus']
            : undefined,
        q: typeof req.query['q'] === 'string' ? req.query['q'] : undefined,
      });

      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (format === 'csv') {
        const csvEscape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const header = [
          'id',
          'memberKey',
          'userName',
          'folderPath',
          'provider',
          'model',
          'executionStatus',
          'tokensUsed',
          'durationMs',
          'taskId',
          'projectId',
          'origin',
          'createdAt',
          'promptText',
        ].join(',');
        const lines = prompts.map((p) =>
          [
            p.id,
            p.memberKey,
            p.userName,
            p.folderPath,
            p.provider,
            p.model,
            p.executionStatus,
            p.tokensUsed ?? '',
            p.durationMs ?? '',
            p.taskId ?? '',
            p.projectId ?? '',
            p.origin,
            p.createdAt,
            p.promptText,
          ]
            .map(csvEscape)
            .join(','),
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="prism-prompt-archive.csv"');
        res.send([header, ...lines].join('\n'));
        return;
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="prism-prompt-archive.json"');
      res.send(JSON.stringify({ exportedAt: new Date().toISOString(), count: prompts.length, prompts }, null, 2));
    } catch (err) {
      console.error('Export prompts error:', err);
      res.status(500).json({ error: 'Unable to export prompt archive.' });
    }
  });

  // Super Admin Team Overview & Audit Logs
  app.get(
    '/api/team/overview',
    requireAuth,
    requireTeamMember,
    requireSuperAdmin,
    async (_req, res) => {
      try {
        const [bindings, docs, prompts, tasks, auditLogs] = await Promise.all([
          listTeamMemberBindings(),
          listTeamDocuments(),
          listTeamPromptArchives(),
          listTeamTasks(),
          listTeamAuditLogs(undefined, 80),
        ]);

        const members = TEAM_MEMBERS.map((meta) => {
          const mDocs = docs.filter((d) => d.memberKey === meta.key);
          const mPrompts = prompts.filter((p) => p.memberKey === meta.key);
          const mTasks = tasks.filter((t) => t.memberKey === meta.key);
          return {
            memberKey: meta.key,
            displayName: meta.displayName,
            code: meta.code,
            role: meta.role,
            scopeSummary: meta.scopeSummary,
            docsCount: mDocs.length,
            promptsCount: mPrompts.length,
            tasksOpenCount: mTasks.filter((t) => t.status !== 'completed').length,
            tasksCompletedCount: mTasks.filter((t) => t.status === 'completed').length,
            pendingApprovalsCount: mDocs.filter((d) => d.approvalStatus === 'pending_review').length,
            lastActivityAt:
              mPrompts[0]?.createdAt || mDocs[0]?.updatedAt || mTasks[0]?.updatedAt || null,
          };
        });

        res.json({
          ok: true,
          overview: {
            totals: {
              documents: docs.length,
              prompts: prompts.length,
              tasks: tasks.length,
              pendingApprovals: docs.filter((d) => d.approvalStatus === 'pending_review').length,
            },
            members,
            bindings,
            pendingReviewDocs: docs.filter((d) => d.approvalStatus === 'pending_review'),
            auditLogs,
          },
        });
      } catch (err) {
        console.error('Team overview error:', err);
        res.status(500).json({ error: 'Unable to load Super Admin team overview.' });
      }
    },
  );

  app.get(
    '/api/team/audit-logs',
    requireAuth,
    requireTeamMember,
    requireSuperAdmin,
    async (req, res) => {
      const rawMemberKey = typeof req.query['memberKey'] === 'string' ? req.query['memberKey'].toLowerCase() : '';
      const memberKey = isValidTeamMemberKey(rawMemberKey) ? rawMemberKey : undefined;
      try {
        const logs = await listTeamAuditLogs(memberKey, 200);
        res.json({ ok: true, logs });
      } catch (err) {
        console.error('Audit logs error:', err);
        res.status(500).json({ error: 'Unable to load audit logs.' });
      }
    },
  );
}
