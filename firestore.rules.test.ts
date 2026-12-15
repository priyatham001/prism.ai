/**
 * Phase 0 / Phase 5 Security Specification Verification Suite for PRISM AI Firestore Rules.
 * Verifies the "Dirty Dozen" adversarial payloads against the schema invariants defined
 * in firebase-blueprint.json and firestore.rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
  enforcedBy: string;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated profile read',
    operation: 'get',
    path: '/users/alice',
    auth: null,
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isVerifiedOwner(userId)',
  },
  {
    id: 2,
    name: 'Unverified email profile create',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email_verified: false },
    payload: { uid: 'alice', name: 'Alice', email: 'alice@example.com', theme: 'dark', defaultProjectId: '' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isVerifiedUser() requires request.auth.token.email_verified == true',
  },
  {
    id: 3,
    name: 'Cross-tenant PII read',
    operation: 'get',
    path: '/users/alice',
    auth: { uid: 'bob', email_verified: true },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isVerifiedOwner(userId) checks request.auth.uid == userId',
  },
  {
    id: 4,
    name: 'Identity spoofing on project create',
    operation: 'create',
    path: '/users/alice/projects/prj_01',
    auth: { uid: 'alice', email_verified: true },
    payload: { userId: 'bob', name: 'Spoof', description: '', notes: '' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidProject(incoming(), userId) enforces data.userId == request.auth.uid',
  },
  {
    id: 5,
    name: 'Shadow field injection (isAdmin)',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email_verified: true },
    payload: { uid: 'alice', name: 'Alice', email: 'alice@example.com', theme: 'dark', defaultProjectId: '', isAdmin: true },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidUserProfile enforces data.keys().hasOnly([...])',
  },
  {
    id: 6,
    name: 'Privilege escalation via profile update',
    operation: 'update',
    path: '/users/alice',
    auth: { uid: 'alice', email_verified: true },
    payload: { role: 'admin' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'affectedKeys().hasOnly(["name", "theme", "defaultProjectId", "updatedAt"])',
  },
  {
    id: 7,
    name: 'Document ID poisoning (>128 chars)',
    operation: 'create',
    path: `/users/alice/projects/${'a'.repeat(140)}`,
    auth: { uid: 'alice', email_verified: true },
    payload: { userId: 'alice', name: 'Long ID', description: '', notes: '' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidId(projectId) enforces size <= 128 and regex ^[a-zA-Z0-9_\\-]+$',
  },
  {
    id: 8,
    name: 'Value poisoning (oversized project name >80 chars)',
    operation: 'update',
    path: '/users/alice/projects/prj_01',
    auth: { uid: 'alice', email_verified: true },
    payload: { name: 'X'.repeat(120) },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidProject enforces data.name.size() >= 1 && data.name.size() <= 80',
  },
  {
    id: 9,
    name: 'Client timestamp forgery on create',
    operation: 'create',
    path: '/users/alice/projects/prj_02',
    auth: { uid: 'alice', email_verified: true },
    payload: { userId: 'alice', name: 'Backdated', description: '', notes: '', createdAt: '1999-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().createdAt == request.time && incoming().updatedAt == request.time',
  },
  {
    id: 10,
    name: 'Immutable createdAt mutation on update',
    operation: 'update',
    path: '/users/alice/projects/prj_01',
    auth: { uid: 'alice', email_verified: true },
    payload: { createdAt: '2025-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().createdAt == existing().createdAt && affectedKeys().hasOnly(...)',
  },
  {
    id: 11,
    name: 'Orphaned message under nonexistent conversation',
    operation: 'create',
    path: '/users/alice/conversations/cnv_missing/messages/msg_01',
    auth: { uid: 'alice', email_verified: true },
    payload: { userId: 'alice', conversationId: 'cnv_missing', role: 'user', content: 'hi' },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'Master Gate checks exists(/databases/$(database)/documents/users/$(userId)/conversations/$(conversationId))',
  },
  {
    id: 12,
    name: 'Unbounded or invalid attachmentNames array',
    operation: 'create',
    path: '/users/alice/conversations/cnv_01/messages/msg_02',
    auth: { uid: 'alice', email_verified: true },
    payload: { userId: 'alice', conversationId: 'cnv_01', role: 'user', content: 'hi', attachmentNames: ['a', 'b', 'c', 'd', 'e'] },
    expected: 'PERMISSION_DENIED',
    enforcedBy: 'isValidAttachmentNames enforces list.size() <= 4 and first element string/size check',
  },
];
