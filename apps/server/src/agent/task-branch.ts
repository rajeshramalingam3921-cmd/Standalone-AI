import type { ChangeSet, Task, TaskGitState } from '@thiran/shared';
import { applyChangeSet, revertChangeSet } from './changes.js';
import {
  GitError,
  branchExists,
  checkout,
  commitPaths,
  createBranch,
  currentBranch,
  deleteBranch,
  mergeBranch,
  requireReady,
} from './git.js';
import type { Workspace } from './workspace.js';

/**
 * Branch per task: when a project has `gitBranches` on, every change set Thiran
 * writes is committed. An agent task's changes go to its own branch
 * (thiran/task-<id>), created from whatever branch was checked out, and stay
 * there until the owner merges it. Nothing is ever pushed, rebased or reset.
 */

export function taskBranchName(taskId: string, long = false): string {
  return `thiran/task-${long ? taskId : taskId.slice(0, 8)}`;
}

function commitMessage(prefix: string, cs: ChangeSet): string {
  const title = cs.title.replace(/[\r\n]+/g, ' ').slice(0, 150);
  return [
    `${prefix}${title}`,
    '',
    ...(cs.taskId ? [`Thiran-Task: ${cs.taskId}`] : []),
    `Thiran-Change: ${cs.id}`,
  ].join('\n');
}

export interface GitWriteResult {
  branch: string;
  commit: string;
  /** Set when this call created the task branch. */
  createdBranch: string | null;
  /** Branch that was checked out before, when this call switched branches. */
  switchedFrom: string | null;
  /** New git state for the task (agent changes only). */
  git: TaskGitState | null;
}

/**
 * Apply a change set and commit it. For an agent change of a task, the commit
 * goes on the task's branch (created or checked out first). If anything fails,
 * files and the checked-out branch are put back as they were.
 */
export async function applyWithGit(
  ws: Workspace,
  cs: ChangeSet,
  task: Task | undefined,
): Promise<GitWriteResult> {
  const root = ws.root;
  const ready = await requireReady(root);
  const original = ready.branch;
  let git = task?.agent?.git ?? null;
  let createdBranch: string | null = null;
  let switchedFrom: string | null = null;

  if (task) {
    if (!git) {
      let name = taskBranchName(task.id);
      if (await branchExists(root, name)) name = taskBranchName(task.id, true);
      if (await branchExists(root, name)) {
        throw new GitError('git_branch_exists', `Branch ${name} already exists.`);
      }
      git = {
        branch: name,
        baseBranch: original,
        baseCommit: ready.head,
        commits: [],
        merged: null,
      };
    }
    if (original !== git.branch) {
      if (await branchExists(root, git.branch)) {
        await checkout(root, git.branch);
      } else {
        // First change of the task, or the owner deleted the branch: start it here.
        await createBranch(root, git.branch);
        createdBranch = git.branch;
      }
      switchedFrom = original;
    }
  }

  const undoSwitch = async () => {
    if (switchedFrom) await checkout(root, switchedFrom).catch(() => undefined);
    if (createdBranch) await deleteBranch(root, createdBranch).catch(() => undefined);
  };

  try {
    await applyChangeSet(ws, cs);
  } catch (e) {
    await undoSwitch();
    throw e;
  }
  let commit: string;
  try {
    commit = await commitPaths(
      root,
      cs.files.map((f) => f.path),
      commitMessage('', cs), // agent change titles already start with "AI: "
    );
  } catch (e) {
    await revertChangeSet(ws, cs).catch(() => undefined);
    await undoSwitch();
    throw e;
  }
  const branch = (await currentBranch(root)) ?? original;
  if (git) {
    git = {
      ...git,
      commits: [
        ...git.commits,
        {
          sha: commit,
          message: cs.title.slice(0, 400),
          changeSetId: cs.id,
          kind: 'apply' as const,
        },
      ].slice(-100),
    };
  }
  return { branch, commit, createdBranch, switchedFrom, git };
}

/** Undo an applied change set and commit the undo on the checked-out branch. */
export async function revertWithGit(
  ws: Workspace,
  cs: ChangeSet,
  task: Task | undefined,
): Promise<GitWriteResult> {
  const root = ws.root;
  const ready = await requireReady(root);
  await revertChangeSet(ws, cs);
  let commit: string;
  try {
    commit = await commitPaths(
      root,
      cs.files.map((f) => f.path),
      commitMessage('Revert: ', cs),
    );
  } catch (e) {
    await applyChangeSet(ws, cs).catch(() => undefined);
    throw e;
  }
  let git = task?.agent?.git ?? null;
  if (git) {
    git = {
      ...git,
      commits: [
        ...git.commits,
        {
          sha: commit,
          message: `Revert: ${cs.title}`.slice(0, 400),
          changeSetId: cs.id,
          kind: 'revert' as const,
        },
      ].slice(-100),
    };
  }
  return { branch: ready.branch, commit, createdBranch: null, switchedFrom: null, git };
}

/** Check out the task's branch or its base branch. */
export async function switchBranch(root: string, to: string): Promise<{ from: string }> {
  const { branch } = await requireReady(root);
  if (branch !== to) await checkout(root, to);
  return { from: branch };
}

/**
 * Merge a verified task branch into its base branch (merge commit, never a
 * fast-forward, so the task stays visible in history). On conflict nothing
 * changes: the merge is aborted and the previous branch is checked out again.
 */
export async function mergeTaskBranch(
  root: string,
  git: TaskGitState,
  title: string,
): Promise<{ commit: string }> {
  const { branch: original } = await requireReady(root);
  if (!(await branchExists(root, git.branch))) {
    throw new GitError('git_branch_missing', `Branch ${git.branch} does not exist.`);
  }
  if (original !== git.baseBranch) await checkout(root, git.baseBranch);
  try {
    const commit = await mergeBranch(
      root,
      git.branch,
      `Merge ${git.branch}: ${title.replace(/[\r\n]+/g, ' ').slice(0, 150)}`,
    );
    return { commit };
  } catch (e) {
    if (original !== git.baseBranch) await checkout(root, original).catch(() => undefined);
    throw e;
  }
}
