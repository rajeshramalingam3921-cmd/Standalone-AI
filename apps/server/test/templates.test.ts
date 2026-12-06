import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEMPLATE_IDS, type Project, type ProjectTemplate } from '@thiran/shared';
import { runCommand } from '../src/agent/runner.js';
import { makeTestApp } from './helpers.js';

describe('starter templates', () => {
  let root: string;
  let outside: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'thiran-tpl-root-'));
    outside = await mkdtemp(join(tmpdir(), 'thiran-tpl-outside-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('lists all 5 starter templates with honest disclaimers on regulated domains', async () => {
    const t = await makeTestApp({ env: { WORKSPACE_ROOTS: root } });
    const res = await t.get('/api/templates', t.cookie);
    expect(res.statusCode).toBe(200);
    const list = res.json() as ProjectTemplate[];
    expect(list.map((x) => x.id)).toEqual([...TEMPLATE_IDS]);

    for (const id of ['pos', 'erp', 'accounting'] as const) {
      const item = list.find((x) => x.id === id);
      expect(item?.disclaimer).toBeTruthy();
    }
    await t.app.close();
  });

  it('scaffolds every template and each builds and passes its own tests', async () => {
    const t = await makeTestApp({ env: { WORKSPACE_ROOTS: root } });

    for (const templateId of TEMPLATE_IDS) {
      const target = join(root, `demo-${templateId}`);
      const res = await t.post(
        '/api/templates/scaffold',
        {
          templateId,
          name: `Demo ${templateId}`,
          workspacePath: target,
        },
        t.cookie,
      );
      expect(res.statusCode).toBe(201);
      const project = res.json() as Project;
      expect(project.commands.build).toEqual(['node', 'scripts/build.mjs']);
      expect(project.commands.test).toEqual(['node', '--test']);

      const buildRes = await runCommand({
        cwd: project.workspacePath,
        argv: project.commands.build!,
        timeoutMs: 15_000,
        maxOutput: 16_000,
      });
      expect(buildRes.status, `build failed for ${templateId}: ${buildRes.output}`).toBe('passed');

      const testRes = await runCommand({
        cwd: project.workspacePath,
        argv: project.commands.test!,
        timeoutMs: 15_000,
        maxOutput: 16_000,
      });
      expect(testRes.status, `test failed for ${templateId}: ${testRes.output}`).toBe('passed');
    }

    const events = await t.store.listAudit({ limit: 50 });
    expect(events.filter((e) => e.action === 'template.scaffolded')).toHaveLength(
      TEMPLATE_IDS.length,
    );
    await t.app.close();
  });

  it('refuses paths outside WORKSPACE_ROOTS, root itself, symlinks, and non-empty folders', async () => {
    const t = await makeTestApp({ env: { WORKSPACE_ROOTS: root } });

    // Outside allowed roots
    const rOutside = await t.post(
      '/api/templates/scaffold',
      { templateId: 'business-site', name: 'Outside', workspacePath: join(outside, 'app') },
      t.cookie,
    );
    expect(rOutside.statusCode).toBe(403);

    // Allowed root itself
    const rRoot = await t.post(
      '/api/templates/scaffold',
      { templateId: 'business-site', name: 'RootItself', workspacePath: root },
      t.cookie,
    );
    expect(rRoot.statusCode).toBe(403);

    // Symlink pointing outside
    const link = join(root, 'escape');
    await symlink(outside, link);
    const rLink = await t.post(
      '/api/templates/scaffold',
      { templateId: 'business-site', name: 'ViaLink', workspacePath: join(link, 'sub') },
      t.cookie,
    );
    expect(rLink.statusCode).toBe(403);

    // Non-empty existing folder
    const existing = join(root, 'occupied');
    await mkdir(existing);
    await writeFile(join(existing, 'keep.txt'), 'do not touch');
    const rOccupied = await t.post(
      '/api/templates/scaffold',
      { templateId: 'business-site', name: 'Occupied', workspacePath: existing },
      t.cookie,
    );
    expect(rOccupied.statusCode).toBe(409);
    expect(rOccupied.json().error).toBe('folder_not_empty');

    await t.app.close();
  });
});
