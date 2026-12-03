import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { cancelTasks } from '../service/cancel';

/** `POST /api/tasks/:id/cancel`; the id comes from the path only. */
export function cancelRoute(c: Context, ctx: ServerContext): Response {
  const id = c.req.param('id')?.trim() ?? '';
  if (id === '') {
    throw new AppError(
      'parameter_invalid',
      'A task id is required.',
      'Call the command with the id from `ffbeacon status`.',
      { fields: [{ field: 'id', reason: 'required' }] },
    );
  }
  const data = cancelTasks(ctx.db, [id], {
    events: ctx.events,
    runner: ctx.runner,
  });
  return json(okEnvelope(data));
}
