# ADR 0007 — Git branch per task

**Status:** Accepted (after Phase 8)

## Context

Applied changes were plain file writes. Rollback worked per change set, but an AI task's
work was mixed into whatever branch the owner had checked out, with no commit history and no
clean way to keep unverified work away from the main line.

## Decision

- **Opt-in per project** (`gitBranches`, Settings → Git). The Settings toggle can only be
  turned on when the project folder is the top folder of a git repository.
- **Every write is a commit** while it is on: applying or reverting any change set stages
  exactly its paths and commits them. Agent changes of a task go to `thiran/task-<id8>`
  (created from the checked-out branch on the task's first applied change, reused for later
  attempts); owner edits are committed on the current branch.
- **Never mix with the owner's work.** A write is refused (`git_dirty`, 409, paths listed) if
  the folder has uncommitted or untracked files, a merge/rebase is half done, or HEAD is
  detached. With the setting on, git is never silently skipped (`git_not_repo`/`git_not_root`).
- **All or nothing.** If writing or committing fails, files, the checked-out branch and a
  just-created branch are put back.
- **Checks run on the task branch.** Only a task whose checks all passed (`completed`) can be
  merged, by the owner, with a two-tap confirm: `git merge --no-ff` into the recorded base
  branch. A conflicting merge is aborted and the previous branch is checked out again.
- **Owner can switch** between the task branch and its base branch (clean tree required).
- **No hidden code runs.** Git runs without a shell, with the same secret-free environment as
  owner commands, `core.hooksPath` pointing at an empty private folder (repository hooks never
  run), no fsmonitor, no signing prompts, no terminal prompts and literal pathspecs. Commits are
  authored as `Thiran AI <thiran-ai@localhost>` with `Thiran-Task:`/`Thiran-Change:` trailers.
- **Nothing is pushed, rebased, reset or deleted** (except a branch Thiran created in the same
  failed operation). Remotes are untouched.
- Task git state (branch, base, commits, merge) lives in the task's agent state (JSON); the
  project flag is a new column (migration `0005_git_branches`, additive).

## Consequences

- Owners who edit the same folder on their PC must commit before approving an AI change.
- While a task branch is checked out, other work in the app happens on it; the task page shows
  which branch is checked out and offers a switch back.
- Commit signing configured by the owner is not applied to Thiran's commits.
- Agent planning still reads the working folder as it is; the task page warns when the task's
  branch is not the one checked out.
