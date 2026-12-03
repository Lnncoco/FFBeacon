import { statSync } from 'node:fs';

/**
 * Regular-file size, or null when the path is missing/not a file. Callers that
 * treat an empty file as absent (thumbnails, log tails) pass `requirePositive`.
 */
export function fileSizeOf(
  path: string,
  options: { requirePositive?: boolean } = {},
): number | null {
  try {
    const stats = statSync(path);
    if (!stats.isFile()) {
      return null;
    }
    if (options.requirePositive === true && stats.size <= 0) {
      return null;
    }
    return stats.size;
  } catch {
    return null;
  }
}
