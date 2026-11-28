import { z } from 'zod';
import { paramsInputSchema } from './params';
import { taskStatusSchema } from './tasks';
import { createdBySchema } from './trial';

/**
 * Render drafts (interface.md §5.3 `render`, §5.4 confirm/reject).
 *
 * A render creates a `draft` row only: nothing runs until a human confirms it
 * from the UI. `output` must be absolute; the CLI resolves it against its own
 * cwd before sending.
 */
export const renderRequestSchema = z
  .strictObject({
    media_id: z.string().min(1).max(64).optional(),
    source: z.string().min(1).max(4096).optional(),
    from_trial: z.string().min(1).max(64).optional(),
    params: paramsInputSchema.optional(),
    preset: z.string().min(1).max(128).optional(),
    output: z.string().min(1).max(4096).optional(),
    group: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'group ids are letters, digits, underscore and dash')
      .optional(),
    overwrite: z.boolean().default(false),
    created_by: createdBySchema.default('cli'),
  })
  .superRefine((value, ctx) => {
    const sources = [value.media_id, value.source, value.from_trial].filter(
      (item) => item !== undefined,
    );
    if (sources.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of media_id, source or from_trial is required',
        path: ['media_id'],
      });
    }
    if (value.from_trial !== undefined) {
      if (value.params !== undefined || value.preset !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'params and preset are not allowed with from_trial',
          path: ['params'],
        });
      }
      return;
    }
    if ((value.params === undefined) === (value.preset === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of params or preset is required',
        path: ['params'],
      });
    }
  });
export type RenderRequest = z.infer<typeof renderRequestSchema>;
/** What a caller may send; `overwrite` and `created_by` have defaults. */
export type RenderRequestInput = z.input<typeof renderRequestSchema>;

export const renderResponseSchema = z.strictObject({
  id: z.string().min(1),
  status: z.literal('draft'),
  media_id: z.string().min(1),
  group_id: z.string().min(1),
  params_hash: z.string().regex(/^[0-9a-f]{64}$/),
  params_contract: z.number().int(),
  output: z.string().min(1),
  derived_from: z.string().nullable(),
  /** The source trial's params hash, kept for audit (docs/spec.md §3.6). */
  derived_params_hash: z.string().nullable(),
});
export type RenderResponse = z.infer<typeof renderResponseSchema>;

/**
 * `POST /api/tasks/:id/confirm`: the caller echoes the hash and contract that
 * were shown at review time, so a stale review cannot enqueue changed params.
 */
export const confirmRequestSchema = z.strictObject({
  params_hash: z.string().regex(/^[0-9a-f]{64}$/),
  params_contract: z.number().int(),
  output: z.string().min(1).max(4096).optional(),
  overwrite: z.boolean().optional(),
});
export type ConfirmRequest = z.infer<typeof confirmRequestSchema>;

/** `POST /api/tasks/:id/reject`; the note is the feedback shown to the agent. */
export const rejectRequestSchema = z.strictObject({
  note: z.string().trim().min(1).max(2000),
});
export type RejectRequest = z.infer<typeof rejectRequestSchema>;

export const reviewTaskResultSchema = z.strictObject({
  id: z.string().min(1),
  status: taskStatusSchema,
});
export type ReviewTaskResult = z.infer<typeof reviewTaskResultSchema>;
