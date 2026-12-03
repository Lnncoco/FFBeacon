import { inspectRequestSchema, okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, zodFields } from '../reply';
import { inspectFile } from '../service/inspect';

/** `GET /api/inspect?path=&section=&refresh=` — read-only raw ffprobe view. */
export async function inspectRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const path = c.req.query('path') ?? '';
  const parsed = inspectRequestSchema.safeParse({
    path,
    section: c.req.queries('section') ?? [],
    refresh: c.req.query('refresh') === '1' || c.req.query('refresh') === 'true',
  });
  if (!parsed.success || parsed.data.path.trim() === '') {
    throw new AppError(
      'parameter_invalid',
      'The inspect request is not valid.',
      'Send `path` (required) and optional repeatable `section` (streams|format|chapters|hdr); see `schema --command inspect`.',
      {
        fields: parsed.success ? [{ field: 'path', reason: 'required' }] : zodFields(parsed.error),
      },
    );
  }
  const data = await inspectFile(parsed.data, ctx.ffmpeg, {
    statFile: ctx.deps?.inspectIo?.statFile,
    runProbe: ctx.deps?.inspectIo?.runProbe,
  });
  return json(okEnvelope(data));
}
