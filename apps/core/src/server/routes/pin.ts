import { okEnvelope, pinRequestSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { json, readJsonBody, zodFields } from '../reply';
import { getMediaById } from '../repo/media';
import { setTaskPinned, toTaskDetail } from '../repo/tasks';

/** `POST /api/tasks/:id/pin` — manual pin toggle (docs/spec.md §6.5). */
export async function taskPinRoute(c: Context, ctx: ServerContext): Promise<Response> {
  const body = await readJsonBody(c);
  const parsed = pinRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'The pin request is not valid.',
      'Send {"pinned": true} to pin the artifact or {"pinned": false} to unpin it.',
      { fields: zodFields(parsed.error) },
    );
  }
  const row = setTaskPinned(ctx.db, c.req.param('id') ?? '', parsed.data.pinned);
  if (!row) {
    throw new AppError(
      'not_found',
      'The requested task does not exist.',
      'Run `ffbeacon status` to list current task ids.',
      { reason: 'task_not_found' },
    );
  }
  const detail = toTaskDetail(
    row,
    row.media_id ? getMediaById(ctx.db, row.media_id) : null,
    row.output_media_id ? getMediaById(ctx.db, row.output_media_id) : null,
  );
  return json(okEnvelope(detail));
}
