import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const src = join(root, 'src');
const dist = join(root, 'dist');

if (!existsSync(join(src, 'server.mjs')) || !existsSync(join(src, 'domain.mjs'))) {
  throw new Error('Missing required source files in src/.');
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(src, dist, { recursive: true });
process.stdout.write('Built business-site to dist/\n');
