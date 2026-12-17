# PRISM AI — Database Plan

> **Primary Relational Database:** Cloud SQL for PostgreSQL  
> **GCP Project:** `modular-hangout-3t3g1` | **Region:** `us-west1` | **Instance:** `ai-studio-7cdf8229`  
> **ORM:** Drizzle ORM (`src/db/schema.ts`, `src/db/index.ts`, `src/db/workspaceRepository.ts`)

---

## 1. Relational Schema (`src/db/schema.ts`)

Verified live in `information_schema.columns` (`public` schema):

### `users`
| Column | Type | Constraints | Purpose |
|---|---|---|---|
| `id` | `serial` (`integer`) | `PRIMARY KEY` | Internal integer surrogate key |
| `uid` | `text` | `NOT NULL UNIQUE` | Firebase UID or local/guest user ID (`usr_*` / `gst_*`) |
| `email` | `text` | `NOT NULL` | User email address |
| `name` | `text` | `NOT NULL` | Display name |
| `theme` | `text` | `NOT NULL DEFAULT 'dark'` | UI theme preference (`dark` / `light`) |
| `default_project_id` | `text` | nullable | Preferred project ID |
| `created_at` | `timestamp` | `DEFAULT now() NOT NULL` | Creation timestamp |
| `updated_at` | `timestamp` | `DEFAULT now() NOT NULL` | Last profile/settings update |

### `projects`
| Column | Type | Constraints | Purpose |
|---|---|---|---|
| `id` | `text` | `PRIMARY KEY` | `prj_<hex>` |
| `user_id` | `integer` | `NOT NULL FK -> users.id (ON DELETE CASCADE)` | Owner user |
| `name` | `text` | `NOT NULL` | Project title (1–80 chars) |
| `description` | `text` | `NOT NULL DEFAULT ''` | Short description |
| `notes` | `text` | `NOT NULL DEFAULT ''` | Persistent system prompt / context notes |
| `created_at` | `timestamp` | `DEFAULT now() NOT NULL` | Created time |
| `updated_at` | `timestamp` | `DEFAULT now() NOT NULL` | Last updated time |

### `conversations`
| Column | Type | Constraints | Purpose |
|---|---|---|---|
| `id` | `text` | `PRIMARY KEY` | `cnv_<hex>` |
| `user_id` | `integer` | `NOT NULL FK -> users.id (ON DELETE CASCADE)` | Owner user |
| `project_id` | `text` | `FK -> projects.id (ON DELETE SET NULL)` | Optional project link |
| `title` | `text` | `NOT NULL` | Auto-derived from first prompt |
| `mode` | `text` | `NOT NULL DEFAULT 'general'` | `general \| code \| writing \| analyze` |
| `created_at` | `timestamp` | `DEFAULT now() NOT NULL` | Created time |
| `updated_at` | `timestamp` | `DEFAULT now() NOT NULL` | Last message time |

### `messages`
| Column | Type | Constraints | Purpose |
|---|---|---|---|
| `id` | `text` | `PRIMARY KEY` | `msg_<ts>_<seq>_<hex>` |
| `conversation_id` | `text` | `NOT NULL FK -> conversations.id (ON DELETE CASCADE)` | Parent conversation |
| `user_id` | `integer` | `NOT NULL FK -> users.id (ON DELETE CASCADE)` | Owner user |
| `role` | `text` | `NOT NULL` | `user` or `assistant` |
| `content` | `text` | `NOT NULL` | Markdown message body |
| `model` | `text` | nullable | Model identifier (`gemini-3.5-flash-lite`) |
| `thoughts` | `text` | nullable | Optional Deep mode reasoning text |
| `duration_ms` | `integer` | nullable | Response generation duration (ms) |
| `attachment_names_json` | `text` | nullable | JSON array of attached filenames |
| `process_steps_json` | `text` | nullable | JSON array of `AiProcessStep` records |
| `created_at` | `timestamp` | `DEFAULT now() NOT NULL` | Creation time |

### `saved_items`
| Column | Type | Constraints | Purpose |
|---|---|---|---|
| `id` | `text` | `PRIMARY KEY` | `sav_<hex>` |
| `user_id` | `integer` | `NOT NULL FK -> users.id (ON DELETE CASCADE)` | Owner user |
| `conversation_id` | `text` | `FK -> conversations.id (ON DELETE SET NULL)` | Optional source chat |
| `project_id` | `text` | `FK -> projects.id (ON DELETE SET NULL)` | Optional source project |
| `title` | `text` | `NOT NULL` | Bookmark title |
| `content` | `text` | `NOT NULL` | Saved excerpt |
| `created_at` | `timestamp` | `DEFAULT now() NOT NULL` | Created time |

---

## 2. Entity Relationship Summary

```text
users (1) ──< (N) projects
  │                 │
  ├──< (N) conversations ──< (N) messages
  │                 │
  └──< (N) saved_items
```

All child queries join on `users.uid` or resolve `users.id` inside `src/db/workspaceRepository.ts` so user data isolation is strictly enforced server-side.

---

## 3. Connection & Fallbacks

- **Cloud SQL Pool (`src/db/index.ts`):** Lazy `pg.Pool` configured via structured `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` (no `DATABASE_URL`, no eager startup `SELECT 1`, no tight reconnect loops).
- **Schema Pushes (`src/db/drizzle.config.ts`):** Uses `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` via `cloudsql.UpdateSchema`.
- **Auth Credentials & Local Fallback:** Password hashes (`scrypt`), OAuth provider links, and ephemeral verification/reset tokens remain managed in `server/authStore.ts` (persisted via `.data/` locally or Vercel KV if `KV_REST_API_URL` / `KV_REST_API_TOKEN` are set). Migrating email credentials/sessions into a dedicated PostgreSQL `auth_credentials` / `sessions` table for serverless durability is marked `TBD` for P4 evaluation.
- **Dormant Firestore Assets:** `firestore.rules` and `src/firebase/firestoreWorkspace.ts` exist from earlier setup but are not queried by active workspace routes; cleanup vs. removal is `TBD` by P4.
