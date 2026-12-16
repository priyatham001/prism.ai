# PRISM AI — GitHub Workflow & Branch Protection

> **Controlled By:** Priyatham (P4, SUPER ADMIN)  
> **Repository Status Note:** Local container check showed `NO_GIT_REPO` (`.git` not initialized inside this workspace yet; remote GitHub URL is `TBD`).

---

## 1. Branch Structure

| Branch | Owner | Purpose | Direct Push Allowed? |
|---|---|---|---|
| `main` | **Priyatham (P4 — SUPER ADMIN)** | Official production-ready codebase | **Protected** (PR + P4 approval only) |
| `team/sujith` | **Sujith (P1)** | Intro animation & authentication frontend | Sujith only |
| `team/avinash` | **Avinash (P2)** | Main frontend, dashboard, workspace, projects, history, settings | Avinash only |
| `team/vikas` | **Vikas (P3)** | AI engine, model integration, problem-statement tools, AI tests | Vikas only |

---

## 2. Standard Development Workflow

1. Sync latest verified `main` into your personal branch before starting new work:
   ```bash
   git checkout team/<your-name>
   git fetch origin
   git merge origin/main
   ```
2. Work strictly inside your assigned module files (refer to `docs/FILE_OWNERSHIP.md`).
3. If a task requires changes to shared files (`src/types/contracts.ts`, `src/App.tsx`, `server/createAuthApp.ts`, `src/db/schema.ts`, `package.json`), open a coordination note with **Priyatham (P4)** first.
4. Verify locally before pushing (`npm run lint`, `npm run build`, and module-specific checks).
5. Push strictly to your own branch (`git push origin team/<your-name>`). Never force-push (`git push --force`) or push directly to `main`.
6. Open a Pull Request targeting `main` describing:
   - Summary of changes and files touched
   - Any new env vars or API contract dependencies
   - Screenshots / command outputs from local tests performed

---

## 3. Priyatham (P4) SUPER ADMIN PR Review Gate

Before approving and merging any Pull Request into `main`, Priyatham verifies:
1. Only files belonging to the contributor's module (or pre-approved shared changes) are modified.
2. Zero accidental deletions of working features or other developers' modules.
3. No `.env` files, API keys, service secrets, or raw credentials committed.
4. No duplicate components or duplicate API endpoints introduced.
5. API requests/responses match `docs/API_CONTRACTS.md` and `src/types/contracts.ts`.
6. TypeScript (`npm run lint`) and production build (`npm run build`) pass cleanly, and affected flows pass live verification.
7. Merge using clean merge/squash without losing working code; delete/reject incomplete PRs with clear review feedback.

---

## 4. Recommended GitHub Repository Protection Rules (P4 Setup Checklist)

- [ ] Initialize Git & configure remote origin (`TBD` — remote URL needed).
- [ ] Create branches `main`, `team/sujith`, `team/avinash`, and `team/vikas`.
- [ ] Protect `main` in GitHub Settings → Branches / Rulesets:
  - Require Pull Request before merging.
  - Require approval from **Priyatham (P4, SUPER ADMIN)** (`CODEOWNERS` recommended).
  - Dismiss stale reviews when new commits are pushed.
  - Block force pushes and branch deletions on `main`.
  - Require status checks (`tsc --noEmit` + `npm run build`) when CI is enabled (`TBD`).
