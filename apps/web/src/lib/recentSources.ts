const RECENT_KEY = 'ffbeacon.recent-sources';
const LAST_DIR_KEY = 'ffbeacon.last-dir';
const RECENT_LIMIT = 6;

/** Recently probed sources, newest first; empty when storage is unavailable. */
export function readRecentSources(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function rememberSource(path: string): string[] {
  const value = path.trim();
  const current = readRecentSources();
  if (value === '') {
    return current;
  }
  const next = [
    value,
    ...current.filter((existing) => existing.toLowerCase() !== value.toLowerCase()),
  ].slice(0, RECENT_LIMIT);
  write(RECENT_KEY, next);
  return next;
}

/** Last folder the picker opened successfully, so it reopens where you left. */
export function readLastDir(): string | undefined {
  try {
    const raw = localStorage.getItem(LAST_DIR_KEY);
    if (raw === null || raw.trim() === '') {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return raw.trim();
    }
    return typeof parsed === 'string' && parsed.trim() !== '' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function rememberLastDir(path: string): void {
  const value = path.trim();
  if (value !== '') {
    write(LAST_DIR_KEY, value);
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be full or blocked; recents are a convenience, not state.
  }
}
