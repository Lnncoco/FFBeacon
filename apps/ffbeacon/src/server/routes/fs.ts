import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { defaultFsIo, type FsIo, listDirectory } from '../service/fs';

/** `GET /api/fs` — read-only local browser for the picker. */
export function fsRoute(c: Context, ctx: ServerContext): Response {
  const io = ctx.deps?.fsIo ?? fsIoFor(ctx);
  const data = listDirectory({ path: c.req.query('path'), mode: c.req.query('mode') }, io);
  return json(okEnvelope(data));
}

function fsIoFor(ctx: ServerContext): FsIo {
  return ctx.homeDir === undefined ? defaultFsIo : { ...defaultFsIo, home: ctx.homeDir };
}
