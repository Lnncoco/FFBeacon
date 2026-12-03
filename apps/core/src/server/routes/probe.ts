import { okEnvelope, probeRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { probeMedia } from '../service/probe';

/** `POST /api/probe` — the route only parses and serializes. */
export async function probeRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = probeRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The probe request is not valid.',
      'Send {"path":"<absolute path>"} with an optional "refresh": true.',
      { fields: zodFields(parsed.error) },
    );
  }

  const data = await probeMedia(
    ctx.db,
    { path: parsed.data.path, refresh: parsed.data.refresh },
    { ffprobePath: ctx.ffmpeg.ffprobe },
    ctx.deps?.probeIo,
  );
  return json(okEnvelope(data));
}
