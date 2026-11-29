import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { readTaskFile } from '../service/media-file';
import { listTaskSummaries, parseTaskQuery, readTaskDetail } from '../service/tasks';
import { createTaskThumbnail } from '../service/thumbnail';
import { thumbnailResponse, thumbsDirOf } from './media';

/** `GET /api/tasks` — TaskSummary page (interface.md §4.7). */
export function taskListRoute(c: Context, ctx: ServerContext): Response {
  const filter = parseTaskQuery({
    group: c.req.query('group'),
    ids: c.req.query('ids'),
    kind: c.req.query('kind'),
    since: c.req.query('since'),
    limit: c.req.query('limit'),
  });
  return json(okEnvelope(listTaskSummaries(ctx.db, filter)));
}

/** `GET /api/tasks/:id` — TaskDetail. */
export function taskDetailRoute(c: Context, ctx: ServerContext): Response {
  const id = c.req.param('id') ?? '';
  return json(okEnvelope(readTaskDetail(ctx.db, id)));
}

/**
 * `GET/HEAD /api/tasks/:id/file` (interface.md §5.5): the row's own output only,
 * with the same Range behaviour as `/api/media/:id/file`.
 */
export function taskFileRoute(c: Context, ctx: ServerContext): Response {
  const result = readTaskFile(
    ctx.db,
    c.req.param('id') ?? '',
    c.req.header('range'),
    c.req.method === 'HEAD',
  );
  return new Response(result.body, { status: result.status, headers: result.headers });
}

/** `GET /api/tasks/:id/thumbnail?at_ms=` — cached JPEG frame of the output. */
export async function taskThumbnailRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const file = await createTaskThumbnail(ctx.db, c.req.param('id') ?? '', c.req.query('at_ms'), {
    ffmpegPath: ctx.ffmpeg.path,
    thumbsDir: thumbsDirOf(ctx),
    run: ctx.deps?.thumbnailRun,
  });
  return thumbnailResponse(file);
}
