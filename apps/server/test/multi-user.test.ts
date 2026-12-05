import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Project, ProjectMember, UserAccount } from '@thiran/shared';
import { makeTestApp, type TestApp } from './helpers.js';

const MEMBER_PW = 'correct-member-passphrase-123';

async function loginAs(t: TestApp, username: string, password: string): Promise<string> {
  const res = await t.post('/api/auth/login', { username, password });
  expect(res.statusCode).toBe(200);
  const c = res.cookies.find((x) => x.name === 'thiran_session');
  if (!c) throw new Error('missing session cookie');
  return `thiran_session=${c.value}`;
}

describe('multi-user accounts, roles and per-project sharing', () => {
  let root: string;
  let projDir: string;
  let t: TestApp;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'thiran-rbac-'));
    projDir = join(root, 'shared-app');
    await mkdir(projDir, { recursive: true });
    await writeFile(join(projDir, 'index.js'), 'export const x = 1;\n');
    t = await makeTestApp({ env: { WORKSPACE_ROOTS: root, LOGIN_RATE_LIMIT_MAX: '50' } });
  });

  afterEach(async () => {
    await t.app.close();
    await rm(root, { recursive: true, force: true });
  });

  it('isolates unshared projects and enforces viewer, editor, and admin roles', async () => {
    // Owner creates two projects: one shared, one private.
    const shared = (
      await t.post(
        '/api/projects',
        {
          name: 'Shared App',
          workspacePath: projDir,
          commands: { test: [process.execPath, '-e', 'process.exit(0)'] },
        },
        t.cookie,
      )
    ).json() as Project;
    const priv = (
      await t.post('/api/projects', { name: 'Private App' }, t.cookie)
    ).json() as Project;

    // Owner creates a member account ("alice").
    const createRes = await t.post(
      '/api/users',
      { username: 'alice', password: MEMBER_PW },
      t.cookie,
    );
    expect(createRes.statusCode).toBe(201);
    const alice = createRes.json() as UserAccount;
    expect(alice.username).toBe('alice');
    expect('passwordHash' in alice).toBe(false);

    // Duplicate username (case-insensitive) is refused.
    const dupRes = await t.post('/api/users', { username: 'ALICE', password: MEMBER_PW }, t.cookie);
    expect(dupRes.statusCode).toBe(409);

    // Alice signs in.
    const aliceCookie = await loginAs(t, 'alice', MEMBER_PW);
    expect((await t.get('/api/auth/me', aliceCookie)).json()).toEqual({
      id: alice.id,
      username: 'alice',
      role: 'member',
    });

    // Before sharing: Alice sees zero projects, gets 404 on both projects, and 403 on owner routes.
    expect((await t.get('/api/projects', aliceCookie)).json()).toEqual([]);
    expect((await t.get(`/api/projects/${shared.id}`, aliceCookie)).statusCode).toBe(404);
    expect((await t.get(`/api/projects/${priv.id}`, aliceCookie)).statusCode).toBe(404);
    expect((await t.get('/api/users', aliceCookie)).statusCode).toBe(403);
    expect((await t.get('/api/system/status', aliceCookie)).statusCode).toBe(403);
    expect((await t.get('/api/audit', aliceCookie)).statusCode).toBe(403);
    expect((await t.post('/api/projects', { name: 'Nope' }, aliceCookie)).statusCode).toBe(403);

    // Owner shares `shared` with Alice as VIEWER.
    const shareViewer = await t.post(
      `/api/projects/${shared.id}/members`,
      { userId: alice.id, role: 'viewer' },
      t.cookie,
    );
    expect(shareViewer.statusCode).toBe(200);
    expect((shareViewer.json() as ProjectMember).role).toBe('viewer');

    // Viewer can list only the shared project, read files & project audit, but cannot write.
    const listProjects = (await t.get('/api/projects', aliceCookie)).json() as Project[];
    expect(listProjects.map((p) => p.id)).toEqual([shared.id]);
    expect((await t.get(`/api/projects/${shared.id}/files?dir=`, aliceCookie)).statusCode).toBe(
      200,
    );
    expect((await t.get(`/api/audit?projectId=${shared.id}`, aliceCookie)).statusCode).toBe(200);
    expect((await t.get(`/api/audit?projectId=${priv.id}`, aliceCookie)).statusCode).toBe(404);

    // Viewer blocked (403) from creating tasks, running commands, proposing changes, editing settings.
    expect(
      (await t.post(`/api/projects/${shared.id}/tasks`, { title: 'Blocked' }, aliceCookie))
        .statusCode,
    ).toBe(403);
    expect(
      (await t.post(`/api/projects/${shared.id}/runs`, { name: 'test' }, aliceCookie)).statusCode,
    ).toBe(403);
    expect(
      (
        await t.app.inject({
          method: 'PATCH',
          url: `/api/projects/${shared.id}`,
          headers: { 'content-type': 'application/json', cookie: aliceCookie },
          payload: JSON.stringify({ description: 'nope' }),
        })
      ).statusCode,
    ).toBe(403);
    expect((await t.get(`/api/projects/${shared.id}/members`, aliceCookie)).statusCode).toBe(403);

    // Upgrade Alice to EDITOR: can create tasks & propose changes, still 403 on settings/members.
    await t.post(
      `/api/projects/${shared.id}/members`,
      { userId: alice.id, role: 'editor' },
      t.cookie,
    );
    expect(
      (await t.post(`/api/projects/${shared.id}/tasks`, { title: 'Allowed' }, aliceCookie))
        .statusCode,
    ).toBe(201);
    expect(
      (
        await t.app.inject({
          method: 'PATCH',
          url: `/api/projects/${shared.id}`,
          headers: { 'content-type': 'application/json', cookie: aliceCookie },
          payload: JSON.stringify({ description: 'still blocked' }),
        })
      ).statusCode,
    ).toBe(403);

    // Upgrade Alice to ADMIN: can update project settings and view/manage members, still 403 on owner global routes.
    await t.post(
      `/api/projects/${shared.id}/members`,
      { userId: alice.id, role: 'admin' },
      t.cookie,
    );
    expect(
      (
        await t.app.inject({
          method: 'PATCH',
          url: `/api/projects/${shared.id}`,
          headers: { 'content-type': 'application/json', cookie: aliceCookie },
          payload: JSON.stringify({ description: 'updated by project admin' }),
        })
      ).statusCode,
    ).toBe(200);
    expect((await t.get(`/api/projects/${shared.id}/members`, aliceCookie)).statusCode).toBe(200);
    expect((await t.get('/api/users', aliceCookie)).statusCode).toBe(403);

    // Owner removes Alice from the project -> immediate 404 again.
    const delRes = await t.app.inject({
      method: 'DELETE',
      url: `/api/projects/${shared.id}/members/${alice.id}`,
      headers: { 'content-type': 'application/json', cookie: t.cookie },
      payload: '{}',
    });
    expect(delRes.statusCode).toBe(200);
    expect((await t.get(`/api/projects/${shared.id}`, aliceCookie)).statusCode).toBe(404);
  });

  it('disabling a user or resetting their password immediately revokes active sessions', async () => {
    const bob = (
      await t.post('/api/users', { username: 'bob', password: MEMBER_PW }, t.cookie)
    ).json() as UserAccount;
    const bobCookie = await loginAs(t, 'bob', MEMBER_PW);
    expect((await t.get('/api/auth/me', bobCookie)).statusCode).toBe(200);

    // Disable Bob -> existing session is immediately invalid and login is rejected.
    const dis = await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${bob.id}`,
      headers: { 'content-type': 'application/json', cookie: t.cookie },
      payload: JSON.stringify({ disabled: true }),
    });
    expect(dis.statusCode).toBe(200);
    expect((await t.get('/api/auth/me', bobCookie)).statusCode).toBe(401);
    expect(
      (await t.post('/api/auth/login', { username: 'bob', password: MEMBER_PW })).statusCode,
    ).toBe(401);

    // Re-enable and reset password -> old password fails, new password works, old session revoked.
    await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${bob.id}`,
      headers: { 'content-type': 'application/json', cookie: t.cookie },
      payload: JSON.stringify({ disabled: false }),
    });
    const bobCookie2 = await loginAs(t, 'bob', MEMBER_PW);
    const newPw = 'brand-new-secure-passphrase-456';
    await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${bob.id}`,
      headers: { 'content-type': 'application/json', cookie: t.cookie },
      payload: JSON.stringify({ password: newPw }),
    });
    expect((await t.get('/api/auth/me', bobCookie2)).statusCode).toBe(401);
    const bobCookie3 = await loginAs(t, 'bob', newPw);
    expect((await t.get('/api/auth/me', bobCookie3)).statusCode).toBe(200);

    // Audit trail captures user lifecycle events.
    const audit = await t.store.listAudit({ limit: 50 });
    expect(audit.some((e) => e.action === 'user.created')).toBe(true);
    expect(audit.some((e) => e.action === 'user.updated')).toBe(true);
  });
});
