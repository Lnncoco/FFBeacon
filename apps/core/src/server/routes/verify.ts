import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { verifyTask } from '../service/verify';

/** `GET /api/tasks/:id/verify` — read-only checks against a done task's output. */
export async function verifyRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const id = c.req.param('id')?.trim() ?? '';
  if (id === '') {
    throw new AppError(
      'parameter_invalid',
      'A task id is required.',
      'Run `ffbeacon status` to list task ids.',
      { fields: [{ field: 'id', reason: 'required' }] },
    );
  }
  const data = await verifyTask(ctx.db, id, ctx.ffmpeg, ctx.deps?.verifyIo);
  return json(okEnvelope(data));
}
