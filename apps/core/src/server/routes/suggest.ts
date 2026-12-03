import { okEnvelope, suggestRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { loadCapabilitySnapshot } from '../service/doctor';
import { suggestTiers } from '../service/suggest';

/** `POST /api/suggest` — candidate tiers with estimates; no task rows. */
export async function suggestRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = suggestRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The suggest request is not valid.',
      'Send exactly one of media_id or source; see `schema --command suggest`.',
      { fields: zodFields(parsed.error) },
    );
  }
  const data = await suggestTiers(ctx.db, parsed.data, {
    ffmpeg: ctx.ffmpeg,
    capabilities: loadCapabilitySnapshot(ctx.dataDir, ctx.ffmpeg, ctx.deps?.doctorIo),
    probeIo: ctx.deps?.probeIo,
  });
  return json(okEnvelope(data));
}
