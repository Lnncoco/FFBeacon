import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { APP_VERSION, type TaskBuild } from '@ffbeacon/contract';

/**
 * Identity of the running binary. While the program is being edited and the
 * server restarted, an old background job must stay distinguishable from a
 * bug in the current build: every task stores the build that created it and
 * the build that ran it, and each attempt's log starts with the same header.
 *
 * `FFBEACON_BUILD_COMMIT` wins for packaged builds; a dev checkout is read
 * from `.git` once at module load. Anything unreadable is simply null.
 */
export const BUILD_COMMIT: string | null = resolveCommit();

export function currentBuild(
  bootId?: string | null,
  commit: string | null = BUILD_COMMIT,
): TaskBuild {
  return {
    version: APP_VERSION,
    commit,
    boot_id: bootId ?? null,
  };
}

function resolveCommit(): string | null {
  const fromEnv = process.env.FFBEACON_BUILD_COMMIT?.trim();
  if (fromEnv) {
    const normalized = normalizeCommit(fromEnv);
    if (normalized) {
      return normalized;
    }
  }
  try {
    let dir = import.meta.dir;
    for (let depth = 0; depth < 8; depth += 1) {
      const candidate = join(dir, '.git');
      if (existsSync(candidate)) {
        return commitFromGitDir(candidate);
      }
      const parent = dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  } catch {
    // A missing or malformed checkout is not an error; identity stays unknown.
  }
  return null;
}

function commitFromGitDir(gitPath: string): string | null {
  let gitDir = gitPath;
  if (statSync(gitPath).isFile()) {
    // Worktrees and submodules store the real directory in a `gitdir:` line.
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitPath, 'utf8'));
    if (!pointer?.[1]) {
      return null;
    }
    gitDir = resolve(dirname(gitPath), pointer[1].trim());
  }
  const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
  if (!head.startsWith('ref: ')) {
    return normalizeCommit(head);
  }
  const ref = head.slice(5).trim();
  const refFile = join(gitDir, ref);
  if (existsSync(refFile)) {
    return normalizeCommit(readFileSync(refFile, 'utf8'));
  }
  const packed = join(gitDir, 'packed-refs');
  if (existsSync(packed)) {
    for (const line of readFileSync(packed, 'utf8').split('\n')) {
      if (line.endsWith(` ${ref}`)) {
        return normalizeCommit(line);
      }
    }
  }
  return null;
}

function normalizeCommit(text: string): string | null {
  const match = /^[0-9a-f]{7,64}$/i.exec(text.trim().split(/\s+/)[0] ?? '');
  return match ? match[0].toLowerCase() : null;
}
