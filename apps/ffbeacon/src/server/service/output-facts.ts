import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { appendTaskWarning, setTaskOutputMedia } from '../repo/tasks';
import { type ProbeIo, probeMedia } from './probe';

/**
 * docs/spec.md §3.10: after a task finishes, the server probes the output
 * file into `media(kind=output)` and backfills `output_media_id`. Any failure
 * is a warning (`output_unprobed`); the task stays `done`.
 */
export async function recordOutputFacts(
  db: Database,
  row: { id: string; output_path: string | null },
  ffprobePath: string | null,
  io?: ProbeIo,
): Promise<void> {
  const warning = (message: string): void => {
    appendTaskWarning(db, row.id, { code: 'output_unprobed', message });
  };
  if (!row.output_path || !existsSync(row.output_path)) {
    warning('The finished output could not be found, so its media facts were not recorded.');
    return;
  }
  if (ffprobePath === null) {
    warning('ffprobe was not found, so the output media facts were not recorded.');
    return;
  }
  try {
    const probed = await probeMedia(
      db,
      { path: row.output_path, refresh: false },
      { ffprobePath, kind: 'output' },
      io,
    );
    setTaskOutputMedia(db, row.id, probed.media_id);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warning(`The output file could not be probed (${reason}), so its media facts are missing.`);
  }
}
