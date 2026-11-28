import { okEnvelope, tmpCleanupDataSchema, tmpCleanupRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { AppError } from '../errors';
import { json, readJsonBody, zodFields } from '../reply';
import { cleanupTrialTemp, trialTempUsage } from '../service/tmp';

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
