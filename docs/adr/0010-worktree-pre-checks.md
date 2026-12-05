# ADR 0010: Opt-In Agent Pre-Approval Checks in Isolated Git Worktree

## Context

Previously, checks (`build`, `test`, `lint`) only ran after the owner approved and applied a
proposed diff to the project folder. Owners who want early feedback on whether the AI's proposed
change compiles and passes tests before applying it need a way to run checks without mutating
their working folder prior to approval.

## Decision

1. **Per-project opt-in (`worktreeChecks`, default `false`)**:
   - Stored as `worktree_checks` on `projects` (additive migration `0006_worktree_checks`).
   - Only runs when explicitly enabled by the owner in Project Settings.

2. **Isolated detached `git worktree` execution (`apps/server/src/agent/worktree.ts`)**:
   - After the AI produces a `ChangeSet` (and after the optional second-AI diff review), Thiran
     creates a temporary detached worktree at `HEAD` outside the project folder using the safe
     `git()` helper (no shell, no server secrets, empty `core.hooksPath`, `core.fsmonitor=false`).
   - If the project root has a real `node_modules` directory, it is symlinked/junctioned into the
     worktree so package-dependent check commands work without re-installing dependencies; the link
     is always unlinked before worktree removal.
   - Proposed files are written only inside the worktree via `openWorkspace(wtDir).write(...)`.
   - Owner-configured allow-listed commands (`project.commands`) run inside the worktree.
   - A `finally` block always removes the worktree (`git worktree remove --force`), deletes the
     temporary directory, and prunes worktree metadata.

3. **Advisory only, never mutating or blocking**:
   - The owner's working folder is never touched before approval.
   - Results (`passed` / `failed` / `skipped` / `error`) and failure output snippets are saved in
     `task.agent.preChecks`, logged via `agent.prechecks` audit events, and displayed on the task
     page alongside the diff link.
   - Post-approval verification (`verifyJob`) still runs in the real project folder after the owner
     applies the diff; a task still cannot become `completed` without post-apply verification.

## Consequences

- Owners get fast, trustworthy pass/fail evidence before approving a diff without risking dirty
  files in their workspace.
- Non-git folders skip cleanly (`status: 'skipped'`) without blocking the workflow.
