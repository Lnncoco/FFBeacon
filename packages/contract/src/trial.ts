import { z } from 'zod';
import { warningSchema } from './envelope';
import { expandedParamsSchema, paramsInputSchema } from './params';
import { taskCompiledSchema, taskStatusSchema, taskSummarySchema } from './tasks';

/**
 * Trial creation (docs/spec.md §3.2, §5.3 `trial`, §8 `POST /api/trial`).
 *
 * `params` accepts one object or a non-empty array (batch). A batch shares one
 * `group_id` and the response lists every created or reused task. `metrics`
 * opts the run into SSIM/PSNR measurement (§3.9); without it only output size
 * and bitrate are recorded, and dedupe matches rows with the same metric shape.
 */
export const createdBySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(user|cli|mcp:[A-Za-z0-9._-]{1,40})$/, 'created_by must be user, cli or mcp:<client>');

export const trialRequestSchema = z
  .strictObject({
    media_id: z.string().min(1).max(64).optional(),
    source: z.string().min(1).max(4096).optional(),
    params: z.union([paramsInputSchema, z.array(paramsInputSchema).min(1).max(20)]).optional(),
    preset: z.string().min(1).max(128).optional(),
    /** Let `suggest` pick the candidates (docs/spec.md §5.2 `trial --auto`). */
    auto: z.boolean().default(false),
    group: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'group ids are letters, digits, underscore and dash')
      .optional(),
    dedupe: z.boolean().default(true),
    metrics: z.boolean().default(false),
    created_by: createdBySchema.default('cli'),
  })
  .superRefine((value, ctx) => {
    if ((value.media_id === undefined) === (value.source === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of media_id or source is required',
        path: ['media_id'],
      });
    }
    if (value.auto) {
      if (value.params !== undefined || value.preset !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'params and preset are not allowed with auto',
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
export type TrialRequest = z.infer<typeof trialRequestSchema>;
/** What a caller may send; `dedupe`, `metrics` and `created_by` have defaults. */
export type TrialRequestInput = z.input<typeof trialRequestSchema>;

export const trialTaskResultSchema = z.strictObject({
  id: z.string().min(1),
  status: taskStatusSchema,
  /**
   * Set when an earlier `done` row with metrics was reused; the id is then the
   * reused task's id rather than a new row.
   */
  reused_from: z.string().nullable(),
});
export type TrialTaskResult = z.infer<typeof trialTaskResultSchema>;

export const trialResponseSchema = z.strictObject({
  media_id: z.string().min(1),
  group_id: z.string().min(1),
  tasks: z.array(trialTaskResultSchema),
});
export type TrialResponse = z.infer<typeof trialResponseSchema>;

/**
 * `POST /api/trial/preview` answer (interface.md §5.3). Compiles the same plan
 * the enqueue would run, per params item, without writing a task row. `argv`
 * ends in a placeholder output path because the real id is minted at enqueue.
 */
export const trialPreviewItemSchema = z.strictObject({
  params: expandedParamsSchema,
  params_hash: z.string().regex(/^[0-9a-f]{64}$/),
  argv: z.array(z.string()),
  compiled: taskCompiledSchema,
  warnings: z.array(warningSchema),
  duration_ms: z.number().nullable(),
});
export type TrialPreviewItem = z.infer<typeof trialPreviewItemSchema>;

export const trialPreviewDataSchema = z.strictObject({
  media_id: z.string().min(1),
  items: z.array(trialPreviewItemSchema),
});
export type TrialPreviewData = z.infer<typeof trialPreviewDataSchema>;

/** `POST /api/tasks/:id/cancel` answer (interface.md §5.3 `cancel`). */
export const cancelDataSchema = z.strictObject({
  tasks: z.array(
    z.strictObject({
      id: z.string().min(1),
      status: taskStatusSchema,
    }),
  ),
});
export type CancelData = z.infer<typeof cancelDataSchema>;

/** `GET /api/tasks/:id/log` answer (interface.md §5.3 `log`). */
export const taskLogDataSchema = z.strictObject({
  lines: z.array(z.string()),
  cursor: z.string(),
  eof: z.boolean(),
});
export type TaskLogData = z.infer<typeof taskLogDataSchema>;

/**
 * `POST /api/tmp/cleanup` (interface.md §5.5). `retention` applies the boot
 * policy; `all` also drops the artifacts retention would keep, except the ones
 * pinned by a live render draft.
 */
export const tmpCleanupModeSchema = z.enum(['retention', 'all']);
export type TmpCleanupMode = z.infer<typeof tmpCleanupModeSchema>;

export const tmpCleanupRequestSchema = z.strictObject({
  mode: tmpCleanupModeSchema.default('retention'),
});
export type TmpCleanupRequest = z.infer<typeof tmpCleanupRequestSchema>;

export const tmpCleanupDataSchema = z.strictObject({
  mode: tmpCleanupModeSchema,
  removed_files: z.number().int().nonnegative(),
  freed_bytes: z.number().int().nonnegative(),
  kept_files: z.number().int().nonnegative(),
  used_bytes: z.number().int().nonnegative(),
  limit_bytes: z.number().int().nonnegative(),
});
export type TmpCleanupData = z.infer<typeof tmpCleanupDataSchema>;

/** `GET /api/tmp`: current temp footprint, so the UI can preview a cleanup. */
export const tmpUsageDataSchema = z.strictObject({
  used_bytes: z.number().int().nonnegative(),
  limit_bytes: z.number().int().nonnegative(),
});
export type TmpUsageData = z.infer<typeof tmpUsageDataSchema>;

/** SSE `event: task` payload; `id` is the same `seq`. */
export const taskEventDataSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  task: taskSummarySchema,
});
export type TaskEventData = z.infer<typeof taskEventDataSchema>;

/** SSE `event: snapshot` payload sent when replay would leave a gap. */
export const snapshotEventDataSchema = z.strictObject({
  tasks: z.array(taskSummarySchema),
  next_seq: z.number().int().nonnegative(),
});
export type SnapshotEventData = z.infer<typeof snapshotEventDataSchema>;
