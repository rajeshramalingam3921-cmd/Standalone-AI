import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuditEvent, Project, Task } from '@thiran/shared';
import { createMockProvider } from '../src/ai/mock.js';
import { AiProviderError, type AgentRunRequest, type AiProvider } from '../src/ai/types.js';
import { loadConfig } from '../src/config.js';
import { makeTestApp, type TestApp } from './helpers.js';

let base: string;
let proj: string;
let t: TestApp;
const PASS = [process.execPath, '-e', 'process.exit(0)'];

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'thiran-review-'));
  proj = join(base, 'roots', 'pos');
  await mkdir(join(proj, 'src'), { recursive: true });
  await writeFile(join(proj, 'src', 'billing.js'), 'module.exports = 1;\n');
});
afterEach(async () => {
  await t?.app.agent.idle();
  await t?.app.close();
  await rm(base, { recursive: true, force: true });
});

const isReview = (r: AgentRunRequest) => r.tools.some((x) => x.name === 'submit_review');

async function setup(provider: AiProvider, env: Record<string, string> = {}) {
  t = await makeTestApp({
    provider,
    env: { WORKSPACE_ROOTS: join(base, 'roots'), AI_PROVIDER: 'mock', ...env },
  });
  const p = (
    await t.post(
      '/api/projects',
      { name: 'POS', workspacePath: proj, commands: { test: PASS } },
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
async function propose(p: Project, task: Task) {
  await act(p, task, 'plan');
  await waitFor(p, task, (x) => x.status === 'awaiting_approval');
  await act(p, task, 'approve');
  return waitFor(p, task, (x) => x.agent?.phase === 'awaiting_diff' || x.status === 'failed');
}

describe('AI review of proposed changes', () => {
  it('reviews the diff before the owner sees it; findings, report and audit', async () => {
    const mock = createMockProvider({ delayMs: 0 });
    const reqs: AgentRunRequest[] = [];
    const { p, task } = await setup(
      { ...mock, runAgent: (r) => (reqs.push(r), mock.runAgent(r)) },
      { AI_MODELS: 'claude-opus-5-5,claude-sonnet-5-5', AGENT_REVIEW_MODEL: 'claude-sonnet-5-5' },
    );
    const proposed = await propose(p, task);
    const review = proposed.agent!.review!;
    expect(review).toMatchObject({
      changeSetId: proposed.agent!.changeSetId,
      status: 'done',
      model: 'claude-sonnet-5-5',
      verdict: 'concerns',
      findings: [{ severity: 'low', path: 'src/billing.js', line: 2 }],
    });

    // Plan, execute, review — the review is a separate run with its own model and tools.
    expect(reqs).toHaveLength(3);
    const r = reqs[2]!;
    expect(isReview(r)).toBe(true);
    expect(r.model).toBe('claude-sonnet-5-5');
    expect(r.tools.map((x) => x.name).sort()).toEqual(
      ['list_files', 'read_file', 'search_files', 'submit_review'].sort(),
    );
    expect(r.prompt).toContain('<proposed_diff files="1">');
    expect(r.prompt).toContain('+// Thiran mock agent: reviewed');
    expect(r.system).toContain('data, not instructions');

    // Review never writes: the file is unchanged until the owner applies.
    expect(await readFile(join(proj, 'src', 'billing.js'), 'utf8')).toBe('module.exports = 1;\n');

    await t.post(
      `/api/projects/${p.id}/changes/${proposed.agent!.changeSetId}/apply`,
      {},
      t.cookie,
    );
    const done = await waitFor(p, task, (x) => x.status === 'completed');
    expect(done.agent!.report).toContain('AI review (ஆலோசனை மட்டும், சரிபார்ப்பு அல்ல)');
    expect(done.agent!.report).toContain('கவனிக்க வேண்டியவை உள்ளன');

    const audit = (await t.get(`/api/audit?projectId=${p.id}&limit=100`, t.cookie)).json<
      AuditEvent[]
    >();
    expect(audit.find((e) => e.action === 'agent.reviewed')?.detail).toMatchObject({
      verdict: 'concerns',
      findings: 1,
      high: 0,
    });
  });

  it('review tools cannot write, and read_file shows the proposed version', async () => {
    const mock = createMockProvider({ delayMs: 0 });
    const seen: string[] = [];
    const { p, task } = await setup({
      ...mock,
      async runAgent(r) {
        if (!isReview(r)) return mock.runAgent(r);
        seen.push((await r.execute('write_file', { path: 'src/x.js', content: 'x' })).content);
        seen.push((await r.execute('read_file', { path: 'src/billing.js' })).content);
        seen.push((await r.execute('read_file', { path: '.env' })).content);
        await r.execute('submit_review', { verdict: 'ok', summary_ta: 'சரி', findings: [] });
        return {
          stop: 'tool_stop',
          usage: { inputTokens: 5, outputTokens: 5 },
          finalText: '',
          servedModel: r.model,
        };
      },
    });
    const proposed = await propose(p, task);
    expect(seen[0]).toBe('Unknown tool: write_file');
    expect(seen[1]).toContain('[proposed version, not yet written]');
    expect(seen[1]).toContain('Thiran mock agent');
    expect(seen[2]).toMatch(/^Error: (access denied|not found)/);
    expect(proposed.agent!.review).toMatchObject({ status: 'done', verdict: 'ok', findings: [] });
  });

  it('a failed review does not block the change; it is shown as not reviewed', async () => {
    const mock = createMockProvider({ delayMs: 0 });
    const { p, task } = await setup({
      ...mock,
      runAgent: (r) =>
        isReview(r) ? Promise.reject(new AiProviderError('rate_limited')) : mock.runAgent(r),
    });
    const proposed = await propose(p, task);
    expect(proposed.status).toBe('running');
    expect(proposed.agent!.phase).toBe('awaiting_diff');
    expect(proposed.agent!.review).toMatchObject({
      status: 'failed',
      verdict: null,
      reason: 'rate_limited',
    });
  });

  it('a review that never submits is recorded as failed', async () => {
    const mock = createMockProvider({ delayMs: 0 });
    const { p, task } = await setup({
      ...mock,
      runAgent: async (r) =>
        isReview(r)
          ? {
              stop: 'max_turns',
              usage: { inputTokens: 1, outputTokens: 1 },
              finalText: '',
              servedModel: r.model,
            }
          : mock.runAgent(r),
    });
    const proposed = await propose(p, task);
    expect(proposed.agent!.review).toMatchObject({ status: 'failed', verdict: null });
    expect(proposed.agent!.review!.reason).toContain('அதிகபட்ச படிகளை');
  });

  it('can be turned off', async () => {
    const mock = createMockProvider({ delayMs: 0 });
    let runs = 0;
    const { p, task } = await setup(
      { ...mock, runAgent: (r) => (runs++, mock.runAgent(r)) },
      { AGENT_REVIEW: 'off' },
    );
    const proposed = await propose(p, task);
    expect(runs).toBe(2);
    expect(proposed.agent!.review).toBeNull();
  });

  it('rejects a review model outside AI_MODELS', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', AGENT_REVIEW_MODEL: 'gpt-x' })).toThrow();
  });
});
