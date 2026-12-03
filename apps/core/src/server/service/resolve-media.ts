import type { Database } from 'bun:sqlite';
import type { FfmpegInfo } from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';
import { getMediaById, type MediaRow } from '../repo/media';
import { type ProbeIo, probeMedia } from './probe';

/** Shared by trial, render and suggest: `media_id` or a synchronously probed `source`. */
export async function resolveMedia(
  db: Database,
  request: { media_id?: string; source?: string },
  runtime: { ffmpeg: FfmpegInfo; probeIo?: ProbeIo },
): Promise<MediaRow> {
  if (request.media_id !== undefined) {
    const media = getMediaById(db, request.media_id);
    if (!media) {
      throw new AppError(
        'not_found',
        'The requested media does not exist.',
        'Probe the source first, or use --source so the server probes it.',
        { reason: 'media_not_found' },
      );
    }
    return media;
  }
  const probed = await probeMedia(
    db,
    { path: request.source as string, refresh: false },
    { ffprobePath: runtime.ffmpeg.ffprobe },
    runtime.probeIo,
  );
  const media = getMediaById(db, probed.media_id);
  if (!media) {
    throw new AppError(
      'not_found',
      'The probed media row disappeared before the request was handled.',
      'Probe the source again.',
      { reason: 'media_not_found' },
    );
  }
  return media;
}
