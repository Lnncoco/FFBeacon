import { okEnvelope, rawRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { runRaw } from '../service/raw';

/** `POST /api/raw` — token-only diagnostic passthrough; never creates a task. */
export async function rawRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = rawRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The raw request is not valid.',
      'Send {"argv":[...]} or {"from_task":"t_..."} with optional tool, timeout and dry_run.',
      { fields: zodFields(parsed.error) },
    );
  }
  const data = await runRaw(ctx.db, ctx.dataDir, ctx.ffmpeg, parsed.data, ctx.deps?.rawIo);
  return json(okEnvelope(data));
}
