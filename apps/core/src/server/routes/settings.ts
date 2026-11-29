import { okEnvelope, settingsUpdateDataSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json, readJsonBody } from '../reply';
import { applySettings, readSettings } from '../service/settings';

/**
 * `GET` reads the safe view; `PATCH` (cookie-only, enforced by the registry
 * flag) merges human-editable keys. Execution limits apply to the next queue
 * pump; ffmpeg paths need a restart and say so in the answer.
 */
export async function settingsRoute(c: Context, ctx: ServerContext): Promise<Response> {
  if (c.req.method === 'PATCH') {
    return settingsPatch(c, ctx);
  }
  return json(okEnvelope(readSettings(ctx.configPath)));
}

async function settingsPatch(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const applied = applySettings(ctx.configPath, body);
  Object.assign(ctx.execution, applied.config.execution);
  ctx.outputDir = applied.config.output.default_dir;
  return json(
    okEnvelope(
      settingsUpdateDataSchema.parse({
        ...applied.view,
        restart_required: applied.restartRequired,
      }),
    ),
  );
}
