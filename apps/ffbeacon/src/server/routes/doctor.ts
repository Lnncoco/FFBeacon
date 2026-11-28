import { okEnvelope } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json } from '../reply';
import { getDoctor } from '../service/doctor';

/** `GET /api/doctor` — capability snapshot, cached until TTL or `?refresh=1`. */
export async function doctorRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const refresh = isTruthy(c.req.query('refresh'));
  const data = await getDoctor(ctx.dataDir, ctx.ffmpeg, { refresh }, ctx.deps?.doctorIo);
  return json(okEnvelope(data));
}

function isTruthy(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  return ['1', 'true', 'yes'].includes(value.trim().toLowerCase());
}
