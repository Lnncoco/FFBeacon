import { okEnvelope, trialRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { currentBuild } from '../../infra/build';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { loadCapabilitySnapshot } from '../service/doctor';
import type { TrialRuntime } from '../service/trial';
import { createTrials, previewTrials } from '../service/trial';

/** `POST /api/trial` — parse, delegate, serialize (interface.md §8). */
export async function trialRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const request = await parseTrialRequest(c);
  const data = await createTrials(ctx.db, request, trialRuntimeOf(ctx));
  return json(okEnvelope(data), 201);
}

/** `POST /api/trial/preview` — compiles the plan without writing a task row. */
export async function trialPreviewRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const request = await parseTrialRequest(c);
  const data = await previewTrials(ctx.db, request, trialRuntimeOf(ctx));
  return json(okEnvelope(data));
}

function trialRuntimeOf(ctx: ServerContext): TrialRuntime {
  return {
    dataDir: ctx.dataDir,
    ffmpeg: ctx.ffmpeg,
    execution: ctx.execution,
    probeIo: ctx.deps?.probeIo,
    events: ctx.events,
    notify: ctx.runner ? () => ctx.runner?.notify() : undefined,
    capabilities: loadCapabilitySnapshot(ctx.dataDir, ctx.ffmpeg, ctx.deps?.doctorIo),
    build: currentBuild(ctx.bootId, ctx.commit),
  };
}

async function parseTrialRequest(c: Context) {
  const body = await readJsonBody(c);
  const parsed = trialRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The trial request is not valid.',
      'Send {media_id|source, params|preset}; see `schema --command trial`.',
      { fields: zodFields(parsed.error) },
    );
  }
  return parsed.data;
}
