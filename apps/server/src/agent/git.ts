import { execFile } from 'node:child_process';
import { access, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { GitInfo } from '@thiran/shared';
import { safeEnv } from './runner.js';

export type GitErrorCode =
  | 'git_unavailable'
  | 'git_not_repo'
  | 'git_not_root'
  | 'git_dirty'
  | 'git_detached'
  | 'git_in_progress'
  | 'git_branch_exists'
  | 'git_branch_missing'
  | 'git_merge_conflict'
  | 'git_failed';

export class GitError extends Error {
  constructor(
    readonly code: GitErrorCode,
    message: string,
    /** Files involved (dirty or conflicting paths), for the owner to see. */
    readonly paths: string[] = [],
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/** Commits made by Thiran carry this identity, so they are easy to tell apart. */
export const THIRAN_GIT_IDENTITY = { name: 'Thiran AI', email: 'thiran-ai@localhost' } as const;

const TIMEOUT_MS = 60_000;

/**
 * An empty folder used as core.hooksPath: repository hooks are code, and only
 * owner-configured commands may run. Created once, private to this process.
 */
let noHooksDir: Promise<string> | undefined;
const emptyHooksDir = () => (noHooksDir ??= mkdtemp(join(tmpdir(), 'thiran-nohooks-')));

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Run git in `root` without a shell, without server secrets in the environment,
 * without hooks, signing prompts or terminal prompts.
 */
export async function git(root: string, args: string[]): Promise<GitResult> {
  const hooks = await emptyHooksDir();
  const full = [
    '-c',
    `core.hooksPath=${hooks}`,
    '-c',
    'core.fsmonitor=false',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'tag.gpgsign=false',
    '-c',
    'core.quotepath=false',
    '-c',
    'color.ui=false',
    '-c',
    'advice.detachedHead=false',
    ...args,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      full,
      {
        cwd: root,
        env: safeEnv(process.env, {
          GIT_TERMINAL_PROMPT: '0',
          GIT_LITERAL_PATHSPECS: '1',
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
        }),
        timeout: TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reject(new GitError('git_unavailable', 'git is not installed on the server.'));
        }
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

async function must(root: string, args: string[]): Promise<string> {
  const r = await git(root, args);
  if (r.code !== 0) {
    throw new GitError('git_failed', `git ${args[0]} failed: ${r.stderr.trim().slice(0, 500)}`);
  }
  return r.stdout;
}

async function samePath(a: string, b: string): Promise<boolean> {
  const [ra, rb] = await Promise.all([realpath(a), realpath(b)]);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

/** Where the folder stands: is it a repository root, which branch, any uncommitted files. */
export async function gitInfo(root: string): Promise<GitInfo> {
  let top: GitResult;
  try {
    top = await git(root, ['rev-parse', '--show-toplevel']);
  } catch (e) {
    if (e instanceof GitError && e.code === 'git_unavailable') return { state: 'unavailable' };
    throw e;
  }
  if (top.code !== 0) return { state: 'none' };
  if (!(await samePath(top.stdout.trim(), root).catch(() => false))) return { state: 'not_root' };
  return {
    state: 'ok',
    branch: await currentBranch(root),
    clean: (await dirtyPaths(root)).length === 0,
  };
}

export async function currentBranch(root: string): Promise<string | null> {
  const r = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function headCommit(root: string): Promise<string> {
  return (await must(root, ['rev-parse', 'HEAD'])).trim();
}

/** Modified, staged or untracked (not ignored) paths. */
export async function dirtyPaths(root: string): Promise<string[]> {
  const out = await must(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const entries = out.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.length < 4) continue;
    paths.push(e.slice(3));
    if (e[0] === 'R' || e[0] === 'C') i++; // the next entry is the original path
  }
  return paths;
}

async function operationInProgress(root: string): Promise<boolean> {
  const dir = (await must(root, ['rev-parse', '--absolute-git-dir'])).trim();
  const markers = [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_LOG',
    'rebase-merge',
    'rebase-apply',
  ];
  for (const m of markers) {
    const p = isAbsolute(dir) ? join(dir, m) : join(root, dir, m);
    if (
      await access(p).then(
        () => true,
        () => false,
      )
    )
      return true;
  }
  return false;
}

/**
 * The folder must be the top of a git repository, on a branch, with nothing
 * uncommitted and no merge/rebase half done. Otherwise Thiran would mix its
 * commits with the owner's unfinished work.
 */
export async function requireReady(root: string): Promise<{ branch: string; head: string }> {
  const info = await gitInfo(root);
  if (info.state !== 'ok') {
    throw {
      unavailable: new GitError('git_unavailable', 'git is not installed.'),
      none: new GitError('git_not_repo', 'The project folder is not a git repository.'),
      not_root: new GitError(
        'git_not_root',
        'The project folder is not the top folder of its git repository.',
      ),
    }[info.state];
  }
  if (await operationInProgress(root)) {
    throw new GitError(
      'git_in_progress',
      'A merge, rebase or similar git operation is in progress.',
    );
  }
  if (!info.branch) throw new GitError('git_detached', 'No branch is checked out (detached HEAD).');
  const dirty = await dirtyPaths(root);
  if (dirty.length) {
    throw new GitError('git_dirty', 'The project has uncommitted changes.', dirty.slice(0, 20));
  }
  return { branch: info.branch, head: await headCommit(root) };
}

export async function branchExists(root: string, name: string): Promise<boolean> {
  return (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
}

export async function checkout(root: string, name: string): Promise<void> {
  if (!(await branchExists(root, name))) {
    throw new GitError('git_branch_missing', `Branch ${name} does not exist.`);
  }
  await must(root, ['checkout', '--quiet', name, '--']);
}

/** Create a branch at the current commit and check it out (files do not change). */
export async function createBranch(root: string, name: string): Promise<void> {
  await must(root, ['check-ref-format', '--branch', name]);
  await must(root, ['checkout', '--quiet', '-b', name]);
}

export async function deleteBranch(root: string, name: string): Promise<void> {
  await must(root, ['branch', '-D', '--quiet', name]);
}

/** Stage exactly these paths and commit them as Thiran. Returns the new commit. */
export async function commitPaths(root: string, paths: string[], message: string): Promise<string> {
  await must(root, ['add', '-A', '--', ...paths]);
  await must(root, [
    '-c',
    `user.name=${THIRAN_GIT_IDENTITY.name}`,
    '-c',
    `user.email=${THIRAN_GIT_IDENTITY.email}`,
    'commit',
    '--quiet',
    '--no-verify',
    '-m',
    message,
  ]);
  return headCommit(root);
}

/** Merge `branch` into the checked-out branch with a merge commit; aborts cleanly on conflict. */
export async function mergeBranch(root: string, branch: string, message: string): Promise<string> {
  const r = await git(root, [
    '-c',
    `user.name=${THIRAN_GIT_IDENTITY.name}`,
    '-c',
    `user.email=${THIRAN_GIT_IDENTITY.email}`,
    'merge',
    '--no-ff',
    '--no-edit',
    '-m',
    message,
    branch,
  ]);
  if (r.code !== 0) {
    const conflicted = (await git(root, ['diff', '--name-only', '--diff-filter=U'])).stdout
      .split('\n')
      .filter(Boolean);
    await git(root, ['merge', '--abort']);
    throw new GitError(
      'git_merge_conflict',
      'The branches conflict; nothing was merged.',
      conflicted.slice(0, 20),
    );
  }
  return headCommit(root);
}
