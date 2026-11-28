import { existsSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const source = join(root, 'apps', 'web', 'dist');
const target = join(root, 'apps', 'ffbeacon', 'embed');

if (!existsSync(join(source, 'index.html'))) {
  throw new Error(`Vite output missing: ${source}. Run \`bun --cwd apps/web run build\` first.`);
}

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true });
console.log(`copied web assets: ${source} -> ${target}`);
