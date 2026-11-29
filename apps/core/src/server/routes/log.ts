import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { readTaskLog } from '../service/log';

/** `GET /api/tasks/:id/log?tail=&cursor=` (interface.md §8). */
export function taskLogRoute(c: Context, ctx: ServerContext): Response {
  const id = c.req.param('id') ?? '';
  const data = readTaskLog(ctx.db, id, {
    tail: c.req.query('tail'),
    cursor: c.req.query('cursor'),
  });
  return json(okEnvelope(data));
}
