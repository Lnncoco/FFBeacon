import {
  okEnvelope,
  tmpCleanupDataSchema,
  tmpCleanupRequestSchema,
  tmpUsageDataSchema,
} from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { cleanupTrialTemp, trialTempUsage } from '../service/tmp';

/** `GET /api/tmp` — current footprint, no deletes. */
export function tmpUsageRoute(_c: Context, ctx: ServerContext): Response {
  const usage = trialTempUsage(ctx.dataDir, ctx.execution.max_temp_bytes);
  return json(okEnvelope(tmpUsageDataSchema.parse(usage)));
}

/** `POST /api/tmp/cleanup` — manual retention sweep (interface.md §5.5). */
export async function tmpCleanupRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = tmpCleanupRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The cleanup request is not valid.',
      'Send {"mode":"retention"} or {"mode":"all"}; see `schema --command trial`.',
      { fields: zodFields(parsed.error) },
    );
  }
  const result = cleanupTrialTemp(ctx.db, ctx.dataDir, { mode: parsed.data.mode });
  const usage = trialTempUsage(ctx.dataDir, ctx.execution.max_temp_bytes);
  return json(okEnvelope(tmpCleanupDataSchema.parse({ ...result, ...usage })));
}
