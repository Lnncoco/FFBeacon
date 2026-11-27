import { join } from 'node:path';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { readMediaFile } from '../service/media-file';
import { createMediaThumbnail, type ThumbnailFile } from '../service/thumbnail';

/**
 * `GET/HEAD /api/media/:id/file`. Streams and range responses are deliberately
 * outside the JSON envelope (interface.md §8); auth is still enforced.
 */
export function mediaFileRoute(c: Context, ctx: ServerContext): Response {
  const result = readMediaFile(
    ctx.db,
    c.req.param('id') ?? '',
    c.req.header('range'),
    c.req.method === 'HEAD',
  );
  return new Response(result.body, { status: result.status, headers: result.headers });
}

/** `GET /api/media/:id/thumbnail?at_ms=` — cached JPEG frame. */
export async function mediaThumbnailRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const file = await createMediaThumbnail(ctx.db, c.req.param('id') ?? '', c.req.query('at_ms'), {
    ffmpegPath: ctx.ffmpeg.path,
    thumbsDir: thumbsDirOf(ctx),
    run: ctx.deps?.thumbnailRun,
  });
  return thumbnailResponse(file);
}

/** Shared by the media and task thumbnail routes: one cached JPEG, no envelope. */
export function thumbnailResponse(file: ThumbnailFile): Response {
  return new Response(Bun.file(file.path), {
    status: 200,
    headers: {
      'Content-Type': file.contentType,
      'Content-Length': String(file.size),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function thumbsDirOf(ctx: ServerContext): string {
  return join(ctx.dataDir, 'tmp', 'thumbs');
}
