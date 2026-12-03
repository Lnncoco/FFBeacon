import { okEnvelope, renderRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { currentBuild } from '../../infra/build';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { loadCapabilitySnapshot } from '../service/doctor';
import { createRenderDraft, type RenderRuntime } from '../service/render';

/** `POST /api/render` — creates a draft only; nothing is queued (interface.md §5.3). */
export async function renderRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = renderRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The render request is not valid.',
      'Send exactly one of media_id, source or from_trial, and exactly one of params or preset; see `schema --command render`.',
      { fields: zodFields(parsed.error) },
    );
  }
  const data = await createRenderDraft(ctx.db, parsed.data, renderRuntimeOf(ctx));
  return json(okEnvelope(data), 201);
}

export function renderRuntimeOf(ctx: ServerContext): RenderRuntime {
  return {
    dataDir: ctx.dataDir,
    ffmpeg: ctx.ffmpeg,
    outputDir: ctx.outputDir ?? null,
    probeIo: ctx.deps?.probeIo,
    events: ctx.events,
    notify: ctx.runner ? () => ctx.runner?.notify() : undefined,
    capabilities: loadCapabilitySnapshot(ctx.dataDir, ctx.ffmpeg, ctx.deps?.doctorIo),
    build: currentBuild(ctx.bootId, ctx.commit),
  };
}
