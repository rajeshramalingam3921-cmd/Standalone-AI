import { lstat, mkdtemp, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentPreChecks, ChangeSet, CommandName, PreCheckItem, Project } from '@thiran/shared';
import { git, gitInfo } from './git.js';
import { runCommand } from './runner.js';
import { openWorkspace } from './workspace.js';

const SNIPPET_MAX = 2000;

export interface WorktreePreCheckOptions {
  project: Project;
  repoRoot: string;
  changeSet: ChangeSet;
  checks: CommandName[];
  timeoutMs: number;
  maxOutput: number;
  signal?: AbortSignal;
  onActivity?: (line: string) => void;
}

/**
 * Apply a proposed change set inside an ephemeral detached git worktree and run
 * the owner-configured check commands there.
 *
 * Security & safety invariants:
 * - Never writes to `repoRoot` (the owner's working folder stays untouched before approval).
 * - Uses `git()` so repository hooks, fsmonitor and server secrets are disabled.
 * - Runs only owner-configured allow-listed commands from `project.commands`.
 * - Always removes the worktree and temp folder in `finally`, even on failure or abort.
 */
export async function runWorktreePreChecks(opts: WorktreePreCheckOptions): Promise<AgentPreChecks> {
  const { project, repoRoot, changeSet, checks, timeoutMs, maxOutput, signal, onActivity } = opts;
  const base = { changeSetId: changeSet.id };

  if (checks.length === 0) {
    return { ...base, status: 'skipped', results: [], reason: 'no_checks' };
  }

  const info = await gitInfo(repoRoot);
  if (info.state !== 'ok') {
    const reason =
      info.state === 'none'
        ? 'git_not_repo'
        : info.state === 'not_root'
          ? 'git_not_root'
          : 'git_unavailable';
    return { ...base, status: 'skipped', results: [], reason };
  }

  // Verify repository has at least one commit (HEAD exists).
  const headCheck = await git(repoRoot, ['rev-parse', '--verify', 'HEAD']);
  if (headCheck.code !== 0) {
    return { ...base, status: 'skipped', results: [], reason: 'git_no_commits' };
  }

  const parent = await mkdtemp(join(tmpdir(), 'thiran-wt-'));
  const wtDir = join(parent, 'work');
  let worktreeAdded = false;
  let linkedNodeModules = false;

  try {
    const addRes = await git(repoRoot, ['worktree', 'add', '--detach', wtDir, 'HEAD']);
    if (addRes.code !== 0) {
      return {
        ...base,
        status: 'error',
        results: [],
        reason: `git worktree add failed: ${addRes.stderr.trim().slice(0, 300)}`,
      };
    }
    worktreeAdded = true;

    // Share existing node_modules read-through symlink if present so check commands can resolve packages.
    const srcNm = join(repoRoot, 'node_modules');
    const dstNm = join(wtDir, 'node_modules');
    const srcNmStat = await lstat(srcNm).catch(() => undefined);
    const dstNmStat = await lstat(dstNm).catch(() => undefined);
    if (srcNmStat?.isDirectory() && !srcNmStat.isSymbolicLink() && !dstNmStat) {
      await symlink(srcNm, dstNm, 'junction')
        .then(() => {
          linkedNodeModules = true;
        })
        .catch(() => undefined);
    }

    // Apply proposed files inside the isolated worktree only.
    const wtWs = openWorkspace(wtDir);
    for (const file of changeSet.files) {
      await wtWs.write(file.path, file.newContent);
    }

    const results: PreCheckItem[] = [];
    for (const name of checks) {
      if (signal?.aborted) {
        return { ...base, status: 'skipped', results, reason: 'aborted' };
      }
      const argv = project.commands[name];
      if (!argv) continue;
      onActivity?.(`worktree ▶ ${name}: ${argv.join(' ')}`);
      const r = await runCommand({ argv, cwd: wtDir, timeoutMs, maxOutput });
      const snippet =
        r.output.length > SNIPPET_MAX ? r.output.slice(r.output.length - SNIPPET_MAX) : r.output;
      results.push({
        name,
        status: r.status,
        exitCode: r.exitCode,
        outputSnippet: snippet.trim(),
      });
      if (r.status !== 'passed') {
        // Stop on first failing check to save time while still reporting what failed.
        break;
      }
    }

    if (results.length === 0) {
      return { ...base, status: 'skipped', results: [], reason: 'no_checks' };
    }
    const allPassed = results.every((r) => r.status === 'passed');
    return {
      ...base,
      status: allPassed ? 'passed' : 'failed',
      results,
      reason: null,
    };
  } catch (e) {
    return {
      ...base,
      status: 'error',
      results: [],
      reason: e instanceof Error ? e.message.slice(0, 300) : 'worktree_error',
    };
  } finally {
    if (linkedNodeModules) {
      await unlink(join(wtDir, 'node_modules')).catch(() => undefined);
    }
    if (worktreeAdded) {
      await git(repoRoot, ['worktree', 'remove', '--force', wtDir]).catch(() => undefined);
    }
    await rm(parent, { recursive: true, force: true }).catch(() => undefined);
    await git(repoRoot, ['worktree', 'prune']).catch(() => undefined);
  }
}
