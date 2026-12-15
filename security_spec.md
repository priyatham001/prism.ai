# PRISM AI Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict PII & Tenant Isolation**: Every document lives under `/users/{userId}` (or its subcollections) and can only be read, listed, created, updated, or deleted by the verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`).
2. **Parent Existence (Master Gate)**:
   - Subcollections (`projects`, `conversations`, `savedItems`) require the parent `/users/{userId}` profile document to exist.
   - Messages under `/users/{userId}/conversations/{conversationId}/messages/{messageId}` require the parent conversation document to exist and belong to `request.auth.uid`, and `incoming().conversationId == conversationId`.
3. **Immutable Ownership & Timestamps**:
   - `uid`/`userId`, `conversationId`, and `createdAt` can never be mutated on `update`.
   - `createdAt` MUST equal `request.time` on `create`; `updatedAt` MUST equal `request.time` on `create` and `update`.
4. **Strict Schema & Bounds**:
   - All document IDs validated with `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars) on single-doc operations (`get`, `create`, `update`, `delete`).
   - Exact allowlisted keys (`hasAll` + `hasOnly`) on `create`, and action-based `affectedKeys().hasOnly(...)` on `update` to block shadow fields.
   - Bounded string lengths matching `firebase-blueprint.json` verbatim, and bounded `attachmentNames` array (`<= 4` items, first element string check).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Read/Write**: Reading `/users/alice` with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Creating `/users/alice` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Cross-Tenant PII Read**: `bob` reading `/users/alice` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: `alice` creating `/users/alice/projects/p1` with `userId: "bob"` -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: `alice` creating `/users/alice` with extra `isAdmin: true` -> `PERMISSION_DENIED`.
6. **Privilege Escalation via Update**: `alice` updating `/users/alice` with `role: "admin"` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: `alice` creating `/users/alice/projects/<150-char-junk-id>` -> `PERMISSION_DENIED`.
8. **Value Poisoning / Oversized Payload**: `alice` writing a `500`-char project `name` (max 80) -> `PERMISSION_DENIED`.
9. **Timestamp Forgery**: `alice` creating a project with client-backdated `createdAt` (`!= request.time`) -> `PERMISSION_DENIED`.
10. **Immutable Field Mutation**: `alice` updating a project to change `createdAt` or `userId` -> `PERMISSION_DENIED`.
11. **Orphaned Message Write**: `alice` writing a message under a non-existent `conversationId` or mismatched `incoming().conversationId` -> `PERMISSION_DENIED`.
12. **Array Exhaustion**: `alice` creating a message with 5 `attachmentNames` (limit 4) or non-string first element -> `PERMISSION_DENIED`.
