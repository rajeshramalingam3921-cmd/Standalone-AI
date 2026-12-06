import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { InvalidTransitionError } from '@thiran/shared';
import { applyMigrations, pendingMigrations } from '../src/db/migrations.js';
import { ConflictError, NotFoundError } from '../src/store/errors.js';
import { createJsonFileStore } from '../src/store/json-file-store.js';
import { createPool, createPostgresStore, importSnapshot } from '../src/store/postgres-store.js';
import type { Store } from '../src/store/types.js';

/**
 * Every Store implementation must pass the same behavioural contract.
 * PostgreSQL runs only when TEST_DATABASE_URL points at a disposable database.
 */
const PG_URL = process.env.TEST_DATABASE_URL;

let pool: pg.Pool | undefined;
beforeAll(async () => {
  if (!PG_URL) return;
  pool = createPool(PG_URL);
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE;');
  expect((await pendingMigrations(pool)).length).toBeGreaterThan(0);
  await applyMigrations(pool);
  expect(await pendingMigrations(pool)).toEqual([]);
});
afterAll(async () => {
  await pool?.end();
});

async function resetPg() {
  await pool!.query(
    'TRUNCATE project_members, audit_events, command_runs, change_sets, chat_messages, conversations, tasks, projects, sessions, users, owner',
  );
}

const impls: [string, () => Promise<Store>][] = [
  ['json', () => createJsonFileStore({ file: null })],
];
if (PG_URL) {
  impls.push([
    'postgres',
    async () => {
      await resetPg();
      // Pool is shared across tests; close() must not end it here.
      return { ...createPostgresStore({ pool: pool! }), close: async () => {} };
    },
  ]);
}

const project = (name: string) => ({
  name,
  description: '',
  techStack: ['React'],
  workspacePath: '',
  commands: {},
});

describe.each(impls)('Store contract: %s', (_name, make) => {
  let s: Store;
  beforeEach(async () => {
    s = await make();
  });

  it('creates and reads projects, newest first', async () => {
    const a = await s.createProject(project('A'));
    await new Promise((r) => setTimeout(r, 5));
    const b = await s.createProject(project('B'));
    expect(await s.getProject(a.id)).toEqual(a);
    expect((await s.listProjects()).map((p) => p.id)).toEqual([b.id, a.id]);
    expect(a.techStack).toEqual(['React']);
  });

  it('rejects duplicate project names case-insensitively', async () => {
    await s.createProject(project('Inventory'));
    await expect(s.createProject(project('inventory'))).rejects.toBeInstanceOf(ConflictError);
  });

  it('returns undefined for unknown ids', async () => {
    expect(await s.getProject('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('refuses tasks for unknown projects', async () => {
    await expect(
      s.createTask('00000000-0000-4000-8000-000000000000', { title: 'x', description: '' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('keeps tasks isolated per project', async () => {
    const a = await s.createProject(project('A'));
    const b = await s.createProject(project('B'));
    const t = await s.createTask(a.id, { title: 'only in A', description: '' });
    expect(t.status).toBe('draft');
    expect(await s.listTasks(b.id)).toEqual([]);
    expect(await s.getTask(b.id, t.id)).toBeUndefined();
    await expect(s.transitionTask(b.id, t.id, 'cancelled', 'user')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('enforces the state machine and records history', async () => {
    const p = await s.createProject(project('P'));
    const t = await s.createTask(p.id, { title: 'x', description: '' });
    await expect(s.transitionTask(p.id, t.id, 'completed', 'user')).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
    const done = await s.transitionTask(p.id, t.id, 'cancelled', 'user');
    expect(done.status).toBe('cancelled');
    expect(done.history.map((h) => h.to)).toEqual(['draft', 'cancelled']);
    expect(await s.getTask(p.id, t.id)).toEqual(done);
  });

  it('serializes concurrent transitions of one task (only one wins)', async () => {
    const p = await s.createProject(project('P'));
    const t = await s.createTask(p.id, { title: 'x', description: '' });
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => s.transitionTask(p.id, t.id, 'cancelled', 'user')),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await s.getTask(p.id, t.id))?.history).toHaveLength(2);
  });

  it('stores conversations and messages, scoped per project', async () => {
    const a = await s.createProject(project('A'));
    const b = await s.createProject(project('B'));
    const c = await s.createConversation(a.id, { title: '', model: 'claude-opus-5-5' });
    expect(await s.getConversation(b.id, c.id)).toBeUndefined();
    expect(await s.listConversations(b.id)).toEqual([]);
    await expect(s.touchConversation(b.id, c.id, 'x')).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      s.createConversation('00000000-0000-4000-8000-000000000000', { title: '', model: 'm' }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const base = { conversationId: c.id, model: null, error: null, usage: null } as const;
    const u = await s.addMessage({
      ...base,
      id: '11111111-1111-4111-8111-111111111111',
      role: 'user',
      content: 'வணக்கம்',
      status: 'complete',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await s.addMessage({
      ...base,
      id: '22222222-2222-4222-8222-222222222222',
      role: 'assistant',
      content: 'partial',
      status: 'error',
      error: 'rate_limited',
      model: 'claude-opus-5-5',
      usage: { inputTokens: 1, outputTokens: 2 },
      createdAt: '2026-01-01T00:00:01.000Z',
    });
    const msgs = await s.listMessages(c.id);
    expect(msgs[0]).toEqual(u);
    expect(msgs[1]).toMatchObject({
      status: 'error',
      error: 'rate_limited',
      usage: { inputTokens: 1, outputTokens: 2 },
    });

    await new Promise((r) => setTimeout(r, 5));
    await s.touchConversation(a.id, c.id, 'New title');
    const [updated] = await s.listConversations(a.id);
    expect(updated!.title).toBe('New title');
    expect(updated!.updatedAt > c.updatedAt).toBe(true);
    await expect(
      s.addMessage({
        ...base,
        conversationId: '00000000-0000-4000-8000-000000000000',
        id: '33333333-3333-4333-8333-333333333333',
        role: 'user',
        content: 'x',
        status: 'complete',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('updates projects (incl. commands) and keeps names unique', async () => {
    const a = await s.createProject(project('A'));
    expect(a.gitBranches).toBe(false); // off unless asked for
    await s.createProject(project('B'));
    const u = await s.updateProject(a.id, {
      workspacePath: '/w/a',
      commands: { test: ['pnpm', 'test'] },
      gitBranches: true,
    });
    expect(u).toMatchObject({
      name: 'A',
      workspacePath: '/w/a',
      commands: { test: ['pnpm', 'test'] },
      gitBranches: true,
    });
    expect(await s.getProject(a.id)).toEqual(u);
    await expect(s.updateProject(a.id, { name: 'b' })).rejects.toBeInstanceOf(ConflictError);
    await expect(
      s.updateProject('00000000-0000-4000-8000-000000000000', { name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('stores change sets and allows each status transition only once', async () => {
    const p = await s.createProject(project('P'));
    const cs = {
      id: '44444444-4444-4444-8444-444444444444',
      projectId: p.id,
      title: 'Fix',
      source: 'user' as const,
      taskId: null,
      status: 'pending' as const,
      files: [
        {
          path: 'a.ts',
          action: 'modify' as const,
          baseSha256: 'b',
          originalContent: 'x',
          newContent: 'y',
          newSha256: 'n',
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      decidedAt: null,
    };
    expect(await s.createChangeSet(cs)).toEqual(cs);
    expect(await s.getChangeSet(p.id, cs.id)).toEqual(cs);
    const other = await s.createProject(project('Other'));
    expect(await s.getChangeSet(other.id, cs.id)).toBeUndefined();
    expect(
      await s.setChangeSetStatus(other.id, cs.id, 'pending', 'applied', '2026-01-02T00:00:00.000Z'),
    ).toBe(false);

    const results = await Promise.all(
      [1, 2, 3].map(() =>
        s.setChangeSetStatus(p.id, cs.id, 'pending', 'applied', '2026-01-02T00:00:00.000Z'),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await s.listChangeSets(p.id))[0]).toMatchObject({
      status: 'applied',
      decidedAt: '2026-01-02T00:00:00.000Z',
    });
  });

  it('stores command runs and fails interrupted ones', async () => {
    const p = await s.createProject(project('P'));
    const run = {
      id: '55555555-5555-4555-8555-555555555555',
      projectId: p.id,
      name: 'test' as const,
      argv: ['pnpm', 'test'],
      status: 'running' as const,
      exitCode: null,
      output: 'partial',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: null,
    };
    await s.createRun(run);
    await s.createRun({
      ...run,
      id: '66666666-6666-4666-8666-666666666666',
      status: 'passed',
      exitCode: 0,
      startedAt: '2026-01-01T00:00:01.000Z',
    });
    expect(await s.failInterruptedRuns('2026-01-01T01:00:00.000Z')).toBe(1);
    const r = await s.getRun(p.id, run.id);
    expect(r).toMatchObject({ status: 'error', finishedAt: '2026-01-01T01:00:00.000Z' });
    expect(r!.output).toContain('Server restarted');
    await s.updateRun(p.id, run.id, {
      status: 'passed',
      exitCode: 0,
      output: 'ok',
      finishedAt: '2026-01-01T02:00:00.000Z',
    });
    expect((await s.listRuns(p.id)).map((x) => x.id)).toEqual([
      '66666666-6666-4666-8666-666666666666',
      run.id,
    ]);
    expect(await s.listRuns((await s.createProject(project('Q'))).id)).toEqual([]);
  });

  it('stores task agent state and finds tasks with an active agent', async () => {
    const p = await s.createProject(project('P'));
    const t1 = await s.createTask(p.id, { title: 'a', description: '' });
    const t2 = await s.createTask(p.id, { title: 'b', description: '' });
    expect(t1.agent).toBeNull();
    const state = {
      attempts: 1,
      plans: 1,
      phase: 'executing' as const,
      plan: { summary: 'திட்டம்', steps: ['x'], files: ['a.ts'], checks: ['test' as const] },
      feedback: null,
      changeSetId: null,
      checks: [],
      summary: null,
      report: null,
      error: null,
      activity: [{ at: '2026-01-01T00:00:00.000Z', kind: 'tool' as const, text: 'read_file a.ts' }],
      usage: { inputTokens: 10, outputTokens: 5 },
      git: null,
      review: null,
      preChecks: null,
    };
    const saved = await s.setTaskAgent(p.id, t1.id, state);
    expect(saved.agent).toEqual(state);
    expect((await s.getTask(p.id, t1.id))!.agent).toEqual(state);
    await s.setTaskAgent(p.id, t2.id, { ...state, phase: 'awaiting_diff' });
    expect((await s.listActiveAgentTasks()).map((t) => t.id)).toEqual([t1.id]);
    const other = await s.createProject(project('Q'));
    await expect(s.setTaskAgent(other.id, t1.id, state)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('appends audit events and lists them newest first, filtered and paged', async () => {
    const p = await s.createProject(project('P'));
    const ev = (i: number, projectId: string | null) => ({
      id: `7777777${i}-7777-4777-8777-777777777777`,
      at: `2026-01-01T00:00:0${i}.000Z`,
      actor: 'owner' as const,
      action: 'project.updated' as const,
      projectId,
      targetType: 'project',
      targetId: projectId,
      detail: { fields: ['name'], n: i, ok: true, none: null },
    });
    for (let i = 1; i <= 4; i++) await s.appendAudit(ev(i, i === 4 ? null : p.id));
    expect((await s.listAudit({ limit: 10 })).map((e) => e.detail.n)).toEqual([4, 3, 2, 1]);
    expect((await s.listAudit({ limit: 10, projectId: p.id })).map((e) => e.detail.n)).toEqual([
      3, 2, 1,
    ]);
    expect(
      (await s.listAudit({ limit: 2, before: '2026-01-01T00:00:03.000Z' })).map((e) => e.detail.n),
    ).toEqual([2, 1]);
    expect((await s.listAudit({ limit: 1 }))[0]).toEqual(ev(4, null));
  });

  it('manages owner password and sessions', async () => {
    expect(await s.getOwnerPasswordHash()).toBeUndefined();
    await s.setOwnerPasswordHash('scrypt$hash1');
    const h = 'a'.repeat(64);
    await s.createSession({
      tokenHash: h,
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-02-01T00:00:00.000Z',
    });
    expect((await s.getSession(h))?.expiresAt).toBe('2026-02-01T00:00:00.000Z');

    await s.setOwnerPasswordHash('scrypt$hash2'); // signs everyone out
    expect(await s.getOwnerPasswordHash()).toBe('scrypt$hash2');
    expect(await s.getSession(h)).toBeUndefined();
  });

  it('deletes sessions and expired sessions', async () => {
    const mk = (c: string, exp: string) =>
      s.createSession({
        tokenHash: c.repeat(64),
        createdAt: '2026-01-01T00:00:00.000Z',
        expiresAt: exp,
      });
    await mk('a', '2026-01-02T00:00:00.000Z');
    await mk('b', '2026-03-01T00:00:00.000Z');
    await mk('c', '2026-03-01T00:00:00.000Z');
    expect(await s.deleteExpiredSessions(new Date('2026-02-01T00:00:00Z'))).toBe(1);
    await s.deleteSession('b'.repeat(64));
    expect(await s.getSession('a'.repeat(64))).toBeUndefined();
    expect(await s.getSession('b'.repeat(64))).toBeUndefined();
    expect(await s.getSession('c'.repeat(64))).toBeDefined();
  });
});

describe.runIf(PG_URL)('audit table is append-only in PostgreSQL', () => {
  it('rejects UPDATE and DELETE at the database level', async () => {
    await resetPg();
    await pool!.query(
      `INSERT INTO audit_events (id, at, actor, action, detail) VALUES ('88888888-8888-4888-8888-888888888888', now(), 'owner', 'auth.login', '{}')`,
    );
    await expect(pool!.query(`UPDATE audit_events SET action = 'x'`)).rejects.toThrow(
      /append-only/,
    );
    await expect(pool!.query(`DELETE FROM audit_events`)).rejects.toThrow(/append-only/);
    expect((await pool!.query('SELECT count(*)::int AS n FROM audit_events')).rows[0].n).toBe(1);
  });
});

describe.runIf(PG_URL)('JSON → PostgreSQL import', () => {
  beforeEach(resetPg);

  it('copies projects, tasks and owner into an empty database', async () => {
    const src = await createJsonFileStore({ file: null });
    const p = await src.createProject(project('POS'));
    const t = await src.createTask(p.id, { title: 'Billing', description: 'd' });
    await src.transitionTask(p.id, t.id, 'cancelled', 'user');
    await src.setOwnerPasswordHash('scrypt$owner');

    const snapshot = {
      version: 1 as const,
      projects: await src.listProjects(),
      tasks: await src.listTasks(p.id),
      owner: { passwordHash: 'scrypt$owner' },
      sessions: [],
      conversations: [],
      messages: [],
      changeSets: [],
      runs: [],
      audit: [],
      users: [],
      projectMembers: [],
    };
    expect(await importSnapshot(pool!, snapshot)).toEqual({ projects: 1, tasks: 1 });

    const dst = createPostgresStore({ pool: pool! });
    expect(await dst.getProject(p.id)).toEqual(await src.getProject(p.id));
    expect(await dst.getTask(p.id, t.id)).toEqual(await src.getTask(p.id, t.id));
    expect(await dst.getOwnerPasswordHash()).toBe('scrypt$owner');
  });

  it('refuses to import into a non-empty database', async () => {
    await createPostgresStore({ pool: pool! }).createProject(project('Existing'));
    await expect(
      importSnapshot(pool!, {
        version: 1,
        projects: [],
        tasks: [],
        owner: null,
        sessions: [],
        conversations: [],
        messages: [],
        changeSets: [],
        runs: [],
        audit: [],
        users: [],
        projectMembers: [],
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
