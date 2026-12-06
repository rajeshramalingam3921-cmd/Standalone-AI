import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Project, Task } from '@thiran/shared';
import { git } from '../src/agent/git.js';
import { createMockProvider } from '../src/ai/mock.js';
import type { AiProvider } from '../src/ai/types.js';
import { makeTestApp } from './helpers.js';

async function initRepo(dir: string) {
  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '-b', 'main']);
  await writeFile(join(dir, 'calc.mjs'), 'export const add = (a, b) => a - b;\n');
  await writeFile(
    join(dir, 'calc.test.mjs'),
    `import assert from 'node:assert/strict';
import test from 'node:test';
import { add } from './calc.mjs';
test('add sums two numbers', () => assert.equal(add(2, 3), 5));
`,
  );
  await git(dir, ['add', '.']);
  await git(dir, [
    '-c',
    'user.name=Owner',
    '-c',
    'user.email=owner@example.com',
    'commit',
    '-m',
    'initial',
  ]);
}

function scriptedProvider(proposedCalcContent: string): AiProvider {
  const base = createMockProvider();
  const ok = (stop: 'tool_stop' | 'end_turn' = 'tool_stop') => ({
    finalText: '',
    servedModel: 'mock-1',
    stop,
    usage: { inputTokens: 10, outputTokens: 10 },
  });
  return {
    ...base,
    async runAgent(opts) {
      const names = new Set(opts.tools.map((t) => t.name));
      if (names.has('submit_plan')) {
        await opts.execute('submit_plan', {
          summary: 'Fix add()',
          steps: ['Update calc.mjs'],
          files: ['calc.mjs'],
          checks: ['test'],
        });
        return ok('tool_stop');
      }
      if (names.has('write_file')) {
        await opts.execute('write_file', {
          path: 'calc.mjs',
          content: proposedCalcContent,
        });
        await opts.execute('finish', { summary: 'Updated calc.mjs' });
        return ok('tool_stop');
      }
      if (names.has('submit_review')) {
        await opts.execute('submit_review', {
          verdict: 'ok',
          summary: 'Looks good',
          findings: [],
        });
        return ok('tool_stop');
      }
      return ok('end_turn');
    },
  };
}

describe('opt-in git worktree pre-approval checks', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'thiran-wt-test-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('runs checks in an isolated worktree before approval, leaves owner folder untouched, and cleans up', async () => {
    const repo = join(root, 'repo-pass');
    await initRepo(repo);

    // Plant a post-checkout hook that would create a marker file if hooks ever ran.
    const hookMarker = join(repo, 'HOOK_RAN');
    const hookPath = join(repo, '.git', 'hooks', 'post-checkout');
    await writeFile(hookPath, `#!/bin/sh\necho ran > "${hookMarker}"\n`);
    await chmod(hookPath, 0o755);

    const t = await makeTestApp({
      env: { WORKSPACE_ROOTS: root },
      provider: scriptedProvider('export const add = (a, b) => a + b;\n'),
    });

    const pRes = await t.post(
      '/api/projects',
      {
        name: 'WT Pass',
        workspacePath: repo,
        commands: { test: ['node', '--test'] },
        worktreeChecks: true,
      },
      t.cookie,
    );
    expect(pRes.statusCode).toBe(201);
    const project = pRes.json() as Project;
    expect(project.worktreeChecks).toBe(true);

    const taskRes = await t.post(
      `/api/projects/${project.id}/tasks`,
      { title: 'Fix add' },
      t.cookie,
    );
    const task = taskRes.json() as Task;

    await t.post(
      `/api/projects/${project.id}/tasks/${task.id}/actions`,
      { action: 'plan' },
      t.cookie,
    );
    await t.app.agent.idle();
    await t.post(
      `/api/projects/${project.id}/tasks/${task.id}/actions`,
      { action: 'approve' },
      t.cookie,
    );
    await t.app.agent.idle();

    const updated = (await t.store.getTask(project.id, task.id))!;
    expect(updated.agent?.phase).toBe('awaiting_diff');
    expect(updated.agent?.preChecks?.status).toBe('passed');
    expect(updated.agent?.preChecks?.results).toHaveLength(1);
    expect(updated.agent?.preChecks?.results[0]?.name).toBe('test');
    expect(updated.agent?.preChecks?.results[0]?.exitCode).toBe(0);

    // Owner's working folder must STILL have the original buggy file and clean git status!
    expect(await readFile(join(repo, 'calc.mjs'), 'utf8')).toBe(
      'export const add = (a, b) => a - b;\n',
    );
    const st = await git(repo, ['status', '--porcelain']);
    expect(st.stdout.trim()).toBe('');

    // Hook must never have executed.
    await expect(readFile(hookMarker, 'utf8')).rejects.toThrow();

    // Worktree must be completely cleaned up (only the main repo remains in `git worktree list`).
    const wtList = await git(repo, ['worktree', 'list', '--porcelain']);
    const worktreeLines = wtList.stdout.split('\n').filter((l) => l.startsWith('worktree '));
    expect(worktreeLines).toHaveLength(1);

    // Audit event recorded.
    const audit = await t.store.listAudit({ projectId: project.id, limit: 20 });
    expect(audit.some((e) => e.action === 'agent.prechecks' && e.detail.status === 'passed')).toBe(
      true,
    );

    await t.app.close();
  });

  it('reports failed pre-checks with output snippet and still cleans up the worktree', async () => {
    const repo = join(root, 'repo-fail');
    await initRepo(repo);

    const t = await makeTestApp({
      env: { WORKSPACE_ROOTS: root },
      provider: scriptedProvider('export const add = (a, b) => a * b;\n'),
    });

    const pRes = await t.post(
      '/api/projects',
      {
        name: 'WT Fail',
        workspacePath: repo,
        commands: { test: ['node', '--test'] },
        worktreeChecks: true,
      },
      t.cookie,
    );
    const project = pRes.json() as Project;
    const task = (
      await t.post(`/api/projects/${project.id}/tasks`, { title: 'Bad fix' }, t.cookie)
    ).json() as Task;

    await t.post(
      `/api/projects/${project.id}/tasks/${task.id}/actions`,
      { action: 'plan' },
      t.cookie,
    );
    await t.app.agent.idle();
    await t.post(
      `/api/projects/${project.id}/tasks/${task.id}/actions`,
      { action: 'approve' },
      t.cookie,
    );
    await t.app.agent.idle();

    const updated = (await t.store.getTask(project.id, task.id))!;
    expect(updated.agent?.phase).toBe('awaiting_diff');
    expect(updated.agent?.preChecks?.status).toBe('failed');
    expect(updated.agent?.preChecks?.results[0]?.status).toBe('failed');
    expect(updated.agent?.preChecks?.results[0]?.outputSnippet.length).toBeGreaterThan(0);

    // Cleaned up even on failure.
    const wtList = await git(repo, ['worktree', 'list', '--porcelain']);
    expect(wtList.stdout.split('\n').filter((l) => l.startsWith('worktree '))).toHaveLength(1);

    await t.app.close();
  });

  it('skips cleanly on non-git folders without blocking awaiting_diff', async () => {
    const nonGit = join(root, 'plain-folder');
    await mkdir(nonGit, { recursive: true });
    await writeFile(join(nonGit, 'calc.mjs'), 'export const add = (a, b) => a - b;\n');

    const t = await makeTestApp({
      env: { WORKSPACE_ROOTS: root },
      provider: scriptedProvider('export const add = (a, b) => a + b;\n'),
    });

    const project = (
      await t.post(
        '/api/projects',
        {
          name: 'Plain',
          workspacePath: nonGit,
          commands: { test: ['node', '--test'] },
          worktreeChecks: true,
        },
        t.cookie,
      )
    ).json() as Project;
    const task = (
      await t.post(`/api/projects/${project.id}/tasks`, { title: 'Fix' }, t.cookie)
    ).json() as Task;

    await t.post(
      `/api/projects/${project.id}/tasks/${task.id}/actions`,
      { action: 'plan' },
      t.cookie,
    );
    await t.app.agent.idle();
    await t.post(
      `/api/projects/${project.id}/tasks/${task.id}/actions`,
      { action: 'approve' },
      t.cookie,
    );
    await t.app.agent.idle();

    const updated = (await t.store.getTask(project.id, task.id))!;
    expect(updated.agent?.phase).toBe('awaiting_diff');
    expect(updated.agent?.preChecks?.status).toBe('skipped');
    expect(updated.agent?.preChecks?.reason).toBe('git_not_repo');

    await t.app.close();
  });
});
