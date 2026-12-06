import { lstat, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_TEMPLATES, type ProjectTemplate, type TemplateId } from '@thiran/shared';
import { openWorkspace } from '../agent/workspace.js';

/** Templates root (same 4-level depth from apps/server/src/templates and apps/server/dist/templates). */
export const TEMPLATES_ROOT = fileURLToPath(new URL('../../../../templates', import.meta.url));

export type ScaffoldErrorCode = 'not_allowed' | 'invalid_path' | 'folder_not_empty' | 'not_found';

export class ScaffoldError extends Error {
  constructor(
    readonly code: ScaffoldErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ScaffoldError';
  }
}

export function listTemplates(): ProjectTemplate[] {
  return PROJECT_TEMPLATES.map((t) => ({
    ...t,
    techStack: [...t.techStack],
    commands: { ...t.commands },
  }));
}

export function getTemplate(id: TemplateId): ProjectTemplate | undefined {
  return PROJECT_TEMPLATES.find((t) => t.id === id);
}

const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'thiran-project';
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Resolve and prepare a target directory strictly inside one of `allowedRoots`.
 * Refuses symlinks, non-empty directories, or any path outside `allowedRoots`.
 */
async function prepareTargetDir(targetPath: string, allowedRoots: string[]): Promise<string> {
  if (!targetPath || !isAbsolute(targetPath) || /[\0]/.test(targetPath)) {
    throw new ScaffoldError('invalid_path', 'Workspace path must be an absolute path.');
  }
  const abs = resolve(targetPath);

  // Find the nearest existing ancestor so we can verify realpath against WORKSPACE_ROOTS
  // before creating any directories.
  let existing = abs;
  const toCreate: string[] = [];
  for (;;) {
    const st = await lstat(existing).catch(() => undefined);
    if (st) {
      if (st.isSymbolicLink()) {
        throw new ScaffoldError('not_allowed', 'Target path must not be a symlink.');
      }
      if (!st.isDirectory()) {
        throw new ScaffoldError('folder_not_empty', 'Target path exists and is not a folder.');
      }
      break;
    }
    const parent = dirname(existing);
    if (parent === existing) {
      throw new ScaffoldError('not_allowed', 'Target path is outside allowed workspace roots.');
    }
    const seg = existing.slice(parent.length).replace(/^[/\\]+/, '');
    if (!seg || seg === '.' || seg === '..' || WINDOWS_DEVICE.test(seg) || /[. ]$/.test(seg)) {
      throw new ScaffoldError('invalid_path', 'Workspace path contains an invalid folder name.');
    }
    toCreate.unshift(seg);
    existing = parent;
  }

  const realExisting = await realpath(existing);
  const candidateReal = toCreate.length > 0 ? join(realExisting, ...toCreate) : realExisting;

  let allowed = false;
  for (const r of allowedRoots) {
    try {
      const realRoot = await realpath(resolve(r));
      // Target must be strictly inside a root, never the root itself.
      if (candidateReal !== realRoot && inside(realRoot, candidateReal)) {
        allowed = true;
        break;
      }
    } catch {
      /* ignore missing configured root */
    }
  }
  if (!allowed) {
    throw new ScaffoldError(
      'not_allowed',
      'Workspace path must be strictly inside a configured WORKSPACE_ROOTS folder.',
    );
  }

  // If target already exists, it must be completely empty so we never overwrite user files.
  if (toCreate.length === 0) {
    const entries = await readdir(realExisting);
    if (entries.length > 0) {
      throw new ScaffoldError(
        'folder_not_empty',
        'Target folder already contains files. Choose an empty or new folder.',
      );
    }
    return realExisting;
  }

  let cur = realExisting;
  for (const seg of toCreate) {
    cur = join(cur, seg);
    await mkdir(cur);
  }
  return realpath(cur);
}

const SKIP_DIRS = new Set(['dist', 'node_modules', '.git']);

async function collectFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      out.push(...(await collectFiles(join(dir, e.name), rel)));
    } else if (e.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

export async function scaffoldTemplate(opts: {
  templateId: TemplateId;
  projectName: string;
  targetPath: string;
  allowedRoots: string[];
}): Promise<{ root: string; files: string[] }> {
  const tpl = getTemplate(opts.templateId);
  if (!tpl) throw new ScaffoldError('not_found', 'Template not found.');

  const srcDir = join(TEMPLATES_ROOT, tpl.id);
  const srcStat = await stat(srcDir).catch(() => undefined);
  if (!srcStat?.isDirectory()) {
    throw new ScaffoldError('not_found', 'Template source directory is missing on server.');
  }

  const root = await prepareTargetDir(opts.targetPath, opts.allowedRoots);
  const ws = openWorkspace(root);
  const relFiles = await collectFiles(srcDir);

  const slug = slugify(opts.projectName);
  const safeHtmlName = escapeHtml(opts.projectName);

  for (const rel of relFiles) {
    const raw = await readFile(join(srcDir, rel), 'utf8');
    const rendered = raw
      .replaceAll('{{PROJECT_SLUG}}', slug)
      .replaceAll('{{PROJECT_NAME_HTML}}', safeHtmlName)
      .replaceAll('{{PROJECT_NAME}}', opts.projectName);
    await ws.write(rel, rendered);
  }

  return { root, files: relFiles };
}
