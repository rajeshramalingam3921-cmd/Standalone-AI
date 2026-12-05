import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChangeSetView, Project, Task, WorkspaceInfo } from '@thiran/shared';
import { createMockProvider } from '../src/ai/mock.js';
import { makeTestApp, type TestApp } from './helpers.js';

let base: string;
let proj: string;
let t: TestApp;
const node = process.execPath;
const PASS = [node, '-e', 'process.exit(0)'];
const FAIL = [node, '-e', 'process.exit(1)'];

/** git in the test repository, as the "owner" would run it. */
const sh = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', ...args], {
    cwd: proj,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: base, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'thiran-git-'));
  proj = join(base, 'roots', 'pos');
  await mkdir(join(proj, 'src'), { recursive: true });
  await writeFile(join(proj, 'src', 'billing.js'), 'module.exports = 1;\n');
  await writeFile(join(proj, '.gitignore'), '.env\n');
  await writeFile(join(proj, '.env'), 'SECRET=hunter2');
  sh('init', '--quiet', '-b', 'main');
  sh('add', '-A');
  sh('commit', '--quiet', '-m', 'init');
});
afterEach(async () => {
  await t?.app.agent.idle();
  await t?.app.close();
  await rm(base, { recursive: true, force: true });
});

async function setup(opts: { commands?: object; gitBranches?: boolean; path?: string } = {}) {
  t = await makeTestApp({
    provider: createMockProvider({ delayMs: 0 }),
    env: { WORKSPACE_ROOTS: join(base, 'roots'), AI_PROVIDER: 'mock' },
  });
  const p = (
    await t.post(
      '/api/projects',
      {
        name: 'POS',
        workspacePath: opts.path ?? proj,
        commands: opts.commands ?? { test: PASS },
        gitBranches: opts.gitBranches ?? true,
      },
      t.cookie,
    )
  ).json<Project>();
  const task = (
    await t.post(`/api/projects/${p.id}/tasks`, { title: 'Billing GST', description: '' }, t.cookie)
  ).json<Task>();
  return { p, task };
}

const act = (p: Project, task: Task, action: string) =>
  t.post(`/api/projects/${p.id}/tasks/${task.id}/actions`, { action }, t.cookie);
const gitAct = (p: Project, task: Task, action: string) =>
  t.post(`/api/projects/${p.id}/tasks/${task.id}/git`, { action }, t.cookie);
const getTask = async (p: Project, task: Task) =>
  (await t.get(`/api/projects/${p.id}/tasks`, t.cookie))
    .json<Task[]>()
    .find((x) => x.id === task.id)!;
async function waitFor(p: Project, task: Task, pred: (t: Task) => boolean) {
  for (let i = 0; i < 200; i++) {
    await t.app.agent.idle();
    const cur = await getTask(p, task);
    if (pred(cur)) return cur;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timeout');
}
/** Plan → approve → wait for the proposed change. */
async function propose(p: Project, task: Task) {
  await act(p, task, 'plan');
  await waitFor(p, task, (x) => x.status === 'awaiting_approval');
  await act(p, task, 'approve');
  return (await waitFor(p, task, (x) => x.agent?.phase === 'awaiting_diff')).agent!.changeSetId!;
}
const apply = (p: Project, id: string) =>
  t.post(`/api/projects/${p.id}/changes/${id}/apply`, {}, t.cookie);

describe('git branch per task', () => {
  it('commits the agent change on its own branch, verifies there, then merges on request', async () => {
    const { p, task } = await setup();
    const mainBefore = sh('rev-parse', 'main');
    const csId = await propose(p, task);
    expect(sh('branch', '--show-current')).toBe('main'); // proposing changes nothing

    expect((await apply(p, csId)).statusCode).toBe(200);
    const branch = `thiran/task-${task.id.slice(0, 8)}`;
    expect(sh('branch', '--show-current')).toBe(branch);
    expect(sh('status', '--porcelain')).toBe(''); // everything committed
    expect(sh('rev-parse', 'main')).toBe(mainBefore); // main untouched
    expect(sh('log', '-1', '--format=%an <%ae>|%s', branch)).toBe(
      'Thiran AI <thiran-ai@localhost>|AI: Billing GST',
    );
    expect(sh('log', '-1', '--format=%B', branch)).toContain(`Thiran-Task: ${task.id}`);

    const done = await waitFor(p, task, (x) => x.status === 'completed');
    const g = done.agent!.git!;
    expect(g).toMatchObject({ branch, baseBranch: 'main', baseCommit: mainBefore, merged: null });
    expect(g.commits).toEqual([
      expect.objectContaining({ sha: sh('rev-parse', branch), kind: 'apply', changeSetId: csId }),
    ]);
    expect(done.agent!.report).toContain(branch);
    expect(done.agent!.report).toContain('இன்னும் merge செய்யப்படவில்லை');

    const ws = (await t.get(`/api/projects/${p.id}/workspace`, t.cookie)).json<WorkspaceInfo>();
    expect(ws.git).toEqual({ state: 'ok', branch, clean: true });

    const merged = await gitAct(p, task, 'merge');
    expect(merged.statusCode).toBe(200);
    expect(sh('branch', '--show-current')).toBe('main');
    expect(sh('log', '-1', '--format=%P', 'main').split(' ')).toEqual([
      mainBefore,
      sh('rev-parse', branch),
    ]);
    expect(await readFile(join(proj, 'src', 'billing.js'), 'utf8')).toContain('Thiran mock agent');
    const after = merged.json<{ task: Task }>().task.agent!.git!;
    expect(after.merged).toMatchObject({ into: 'main', commit: sh('rev-parse', 'main') });
    const report = merged.json<{ task: Task }>().task.agent!.report!;
    expect(report).toContain('main`-இல் merge செய்யப்பட்டது');
    expect(report).not.toContain('இன்னும் merge செய்யப்படவில்லை');
    expect((await gitAct(p, task, 'merge')).json().error).toBe('already_merged');

    const audit = (await t.get(`/api/audit?projectId=${p.id}&limit=100`, t.cookie)).json<
      { action: string }[]
    >();
    const actions = audit.map((a) => a.action);
    for (const a of ['git.branch_created', 'git.committed', 'git.merged']) {
      expect(actions).toContain(a);
    }
  });

  it('refuses to write when the folder has uncommitted work, and changes nothing', async () => {
    const { p, task } = await setup();
    const csId = await propose(p, task);
    await writeFile(join(proj, 'notes.txt'), 'owner work in progress');
    const res = await apply(p, csId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'git_dirty', paths: ['notes.txt'] });
    expect(sh('branch', '--show-current')).toBe('main');
    expect(sh('branch', '--list', 'thiran/*')).toBe('');
    expect(await readFile(join(proj, 'src', 'billing.js'), 'utf8')).toBe('module.exports = 1;\n');
    const cs = (
      await t.get(`/api/projects/${p.id}/changes/${csId}`, t.cookie)
    ).json<ChangeSetView>();
    expect(cs.status).toBe('pending'); // can be applied once the owner commits
  });

  it('refuses (does not silently skip git) when the folder is not a repository root', async () => {
    const { p, task } = await setup({ path: join(proj, 'src') });
    const csId = await propose(p, task);
    const res = await apply(p, csId);
    expect(res.json().error).toBe('git_not_root');
    expect(await readFile(join(proj, 'src', 'billing.js'), 'utf8')).toBe('module.exports = 1;\n');
  });

  it('leaves git alone when the setting is off', async () => {
    const { p, task } = await setup({ gitBranches: false });
    const csId = await propose(p, task);
    expect((await apply(p, csId)).statusCode).toBe(200);
    expect(sh('branch', '--show-current')).toBe('main');
    expect(sh('status', '--porcelain')).toContain('src/billing.js');
    const done = await waitFor(p, task, (x) => x.status === 'completed');
    expect(done.agent!.git).toBeNull();
  });

  it('only merges verified tasks; switching between task and base branch', async () => {
    const { p, task } = await setup({ commands: { test: FAIL } });
    await apply(p, await propose(p, task));
    await waitFor(p, task, (x) => x.status === 'needs_attention');
    expect((await gitAct(p, task, 'merge')).json().error).toBe('not_verified');

    expect((await gitAct(p, task, 'switch_to_base')).statusCode).toBe(200);
    expect(sh('branch', '--show-current')).toBe('main');
    expect(await readFile(join(proj, 'src', 'billing.js'), 'utf8')).toBe('module.exports = 1;\n');
    expect((await gitAct(p, task, 'switch_to_task')).statusCode).toBe(200);
    expect(sh('branch', '--show-current')).toBe(`thiran/task-${task.id.slice(0, 8)}`);
  });

  it('a second attempt adds a commit to the same branch', async () => {
    const { p, task } = await setup({ commands: { test: FAIL } });
    await apply(p, await propose(p, task));
    await waitFor(p, task, (x) => x.status === 'needs_attention');
    await apply(p, await propose(p, task)); // re-plan reads the task branch's files
    const t2 = await waitFor(
      p,
      task,
      (x) => x.status === 'needs_attention' && x.agent!.attempts === 2,
    );
    expect(t2.agent!.git!.commits).toHaveLength(2);
    const branch = t2.agent!.git!.branch;
    expect(sh('rev-list', '--count', `main..${branch}`)).toBe('2');
  });

  it('a conflicting merge is aborted and nothing changes', async () => {
    const { p, task } = await setup();
    await apply(p, await propose(p, task));
    const done = await waitFor(p, task, (x) => x.status === 'completed');
    const branch = done.agent!.git!.branch;
    // Meanwhile main changed the same line.
    sh('checkout', '--quiet', 'main');
    await writeFile(join(proj, 'src', 'billing.js'), 'module.exports = 2;\n// owner\n');
    sh('commit', '--quiet', '-am', 'owner change');
    const mainHead = sh('rev-parse', 'main');
    sh('checkout', '--quiet', branch);

    const res = await gitAct(p, task, 'merge');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'git_merge_conflict', paths: ['src/billing.js'] });
    expect(sh('branch', '--show-current')).toBe(branch);
    expect(sh('status', '--porcelain')).toBe('');
    expect(sh('rev-parse', 'main')).toBe(mainHead);
  });

  it('commits owner edits and reverts too, and never runs repository hooks', async () => {
    const marker = join(base, 'hook-ran');
    for (const h of ['pre-commit', 'post-commit', 'post-checkout']) {
      const f = join(proj, '.git', 'hooks', h);
      await writeFile(f, `#!/bin/sh\necho ran > "${marker}"\n`);
      await chmod(f, 0o755);
    }
    const { p, task } = await setup();
    const created = await t.post(
      `/api/projects/${p.id}/changes`,
      { title: 'Owner fix', files: [{ path: 'src/billing.js', content: 'module.exports = 3;\n' }] },
      t.cookie,
    );
    const csId = created.json<ChangeSetView>().id;
    expect((await apply(p, csId)).statusCode).toBe(200);
    expect(sh('branch', '--show-current')).toBe('main'); // owner edits stay on the current branch
    expect(sh('log', '-1', '--format=%s')).toBe('Owner fix');
    expect(
      (await t.post(`/api/projects/${p.id}/changes/${csId}/revert`, {}, t.cookie)).statusCode,
    ).toBe(200);
    expect(sh('log', '-1', '--format=%s')).toBe('Revert: Owner fix');
    expect(sh('status', '--porcelain')).toBe('');

    await apply(p, await propose(p, task));
    await waitFor(p, task, (x) => x.status === 'completed');
    expect(existsSync(marker)).toBe(false);
  });
});
