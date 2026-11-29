import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { getDoctor } from '../service/doctor';
import {
  beginFfmpegInstall,
  getFfmpegInstallState,
  type InstallOutcome,
} from '../service/ffmpeg-install';
import { applySettings, readSettings } from '../service/settings';

/** `GET /api/ffmpeg/install` — the single in-process state. */
export function ffmpegInstallStateRoute(_c: Context, _ctx: ServerContext): Response {
  return json(okEnvelope(getFfmpegInstallState()));
}

/**
 * `POST /api/ffmpeg/install` — start the one-click fetch (cookie only: a human
 * action). Returns 202 with the initial state; the card polls GET until done.
 */
export function ffmpegInstallStartRoute(_c: Context, ctx: ServerContext): Response {
  const state = beginFfmpegInstall(
    ctx.dataDir,
    (outcome) => adoptInstalled(ctx, outcome),
    ctx.deps?.installIo,
  );
  return json(okEnvelope(state), 202);
}

/** Make the new build effective without a restart (docs/spec.md §5.8). */
function adoptInstalled(ctx: ServerContext, outcome: InstallOutcome): void {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const ffmpegPath = join(outcome.binDir, `ffmpeg${suffix}`);
  const ffprobePath = join(outcome.binDir, `ffprobe${suffix}`);
  ctx.ffmpeg.path = ffmpegPath;
  ctx.ffmpeg.ffprobe = ffprobePath;
  ctx.ffmpeg.version = outcome.version;
  // A configured path that no longer exists must not shadow the new build.
  try {
    const view = readSettings(ctx.configPath);
    const stale =
      (view.ffmpeg.path !== null && !existsSync(view.ffmpeg.path)) ||
      (view.ffmpeg.ffprobe_path !== null && !existsSync(view.ffmpeg.ffprobe_path));
    if (stale) {
      applySettings(ctx.configPath, {
        ffmpeg: { path: null, ffprobe_path: null },
      });
    }
  } catch {
    // The new binaries are in place; a config rewrite failure only means the
    // stale path stays visible in settings, where the user can clear it.
  }
  void getDoctor(ctx.dataDir, ctx.ffmpeg, { refresh: true }).catch(() => {
    // The settings card re-tests on demand; a failed warm-up is not an error.
  });
}
