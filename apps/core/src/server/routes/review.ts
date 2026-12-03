import { confirmRequestSchema, okEnvelope, rejectRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { confirmRenderDraft, rejectRenderDraft } from '../service/render';
import { renderRuntimeOf } from './render';

/** `POST /api/tasks/:id/confirm` — human-only cookie route (interface.md §5.4). */
export async function confirmRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = confirmRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The confirm request is not valid.',
      'Send the params_hash and params_contract shown by `show`, plus an optional output and overwrite.',
      { fields: zodFields(parsed.error) },
    );
  }
  const data = confirmRenderDraft(
    ctx.db,
    c.req.param('id') ?? '',
    parsed.data,
    renderRuntimeOf(ctx),
  );
  return json(okEnvelope(data));
}

/** `POST /api/tasks/:id/reject` — the note is required feedback for the agent. */
export async function rejectRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = rejectRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The reject request is not valid.',
      'Send a note explaining what should change; it is stored as the review feedback.',
      { fields: zodFields(parsed.error) },
    );
  }
  const data = rejectRenderDraft(
    ctx.db,
    c.req.param('id') ?? '',
    parsed.data.note,
    renderRuntimeOf(ctx),
  );
  return json(okEnvelope(data));
}
