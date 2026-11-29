import { z } from 'zod';
import { warningSchema } from './envelope';
import { errorCodeSchema, errorInfoSchema } from './error';
import { mediaFactsSchema } from './media';

/**
 * Task model (interface.md §2, §3, §4.7). `probe` is not a task, so
 * `trial | render` are the only kinds.
 */
export const taskKindSchema = z.enum(['trial', 'render']);
export type TaskKind = z.infer<typeof taskKindSchema>;

export const taskStatusSchema = z.enum([
  'draft',
  'rejected',
  'queued',
  'running',
  'done',
  'failed',
  'canceled',
]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const taskPhaseSchema = z.enum([
  'probing',
  'encoding',
  'measuring',
  'muxing',
  'verifying',
  'finalizing',
]);
export type TaskPhase = z.infer<typeof taskPhaseSchema>;

/** What an agent should do next, derived from `status` and returned explicitly. */
export const taskNextActionSchema = z.enum(['confirm', 'wait']);
export type TaskNextAction = z.infer<typeof taskNextActionSchema>;

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'rejected',
  'done',
  'failed',
  'canceled',
]);

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/**
 * `confirm` while a draft waits for review, `wait` while the runner owns it,
 * `null` once the task can no longer change (interface.md §4.7).
 */
export function nextActionForTaskStatus(status: TaskStatus): TaskNextAction | null {
  switch (status) {
    case 'draft':
      return 'confirm';
    case 'queued':
    case 'running':
      return 'wait';
    default:
      return null;
  }
}

/**
 * Build identity attached to a task. `version` + `commit` identify the binary,
 * `boot_id` the process; all three are diagnostic evidence, never credentials.
 */
export const taskBuildSchema = z.strictObject({
  version: z.string().min(1),
  commit: z.string().nullable(),
  boot_id: z.string().nullable(),
});
export type TaskBuild = z.infer<typeof taskBuildSchema>;

/** One spelling of build identity for CLI, UI and logs. */
export function formatTaskBuild(build: TaskBuild): string {
  const commit = build.commit ? `+${build.commit.slice(0, 7)}` : '';
  const boot = build.boot_id ? ` · boot ${build.boot_id.slice(0, 8)}` : '';
  return `${build.version}${commit}${boot}`;
}

/** True when the compiler and the runner came from different builds. */
export function taskBuildsDiffer(created: TaskBuild | null, runner: TaskBuild | null): boolean {
  return (
    created !== null &&
    runner !== null &&
    (created.version !== runner.version || created.commit !== runner.commit)
  );
}

export interface TaskDerivedState {
  terminal: boolean;
  next_action: TaskNextAction | null;
}

/** The two derived fields are computed in one place so no adapter can drift. */
export function deriveTaskState(status: TaskStatus): TaskDerivedState {
  return {
    terminal: isTerminalTaskStatus(status),
    next_action: nextActionForTaskStatus(status),
  };
}

/**
 * `TaskSummary` (interface.md §4.7): list, SSE, `status` and `wait`. It never
 * carries paths, parameters or log lines.
 */
export const taskSummarySchema = z
  .strictObject({
    id: z.string().min(1),
    seq: z.number().int().nonnegative(),
    kind: taskKindSchema,
    status: taskStatusSchema,
    terminal: z.boolean(),
    next_action: taskNextActionSchema.nullable(),
    group_id: z.string().nullable(),
    source_name: z.string().nullable(),
    output_name: z.string().nullable(),
    /** Server-derived phrase (docs/spec.md §3.11), e.g. `H.264 · CRF 23`. */
    params_label: z.string().nullable(),
    progress: z.number().nullable(),
    phase: taskPhaseSchema.nullable(),
    speed: z.number().nullable(),
    eta_seconds: z.number().int().nullable(),
    output_bytes: z.number().int().nullable(),
    ssim: z.number().nullable(),
    error_code: errorCodeSchema.nullable(),
    created_by: z.string().min(1),
    created_at: z.string().min(1),
    finished_at: z.string().nullable(),
    /** docs/spec.md §6.5: manual pin or an unfinished render draft reference. */
    pinned: z.boolean(),
  })
  .superRefine((value, ctx) => {
    // The two derived fields must agree with `status`; adapters read them
    // directly instead of re-deriving the state table.
    const derived = deriveTaskState(value.status);
    if (value.terminal !== derived.terminal) {
      ctx.addIssue({
        code: 'custom',
        message: 'terminal does not match status',
        path: ['terminal'],
      });
    }
    if (value.next_action !== derived.next_action) {
      ctx.addIssue({
        code: 'custom',
        message: 'next_action does not match status',
        path: ['next_action'],
      });
    }
  });
export type TaskSummary = z.infer<typeof taskSummarySchema>;

/** `show.compiled` (interface.md §4.7). Stable shape, nullable values. */
export const taskCompiledSchema = z.strictObject({
  encoder: z.string().nullable(),
  quality_option: z.string().nullable(),
  quality_value: z.number().nullable(),
  speed_option: z.string().nullable(),
  speed_value: z.string().nullable(),
  /** Filter chain handed to `-vf` (scale/fps/…), empty when none is needed. */
  filters: z.array(z.string()).default([]),
  derived_flags: z.array(z.string()),
  advanced_flags: z.array(z.string()),
  compiler_version: z.number().int().nullable(),
  ffmpeg_path: z.string().nullable(),
  ffmpeg_version: z.string().nullable(),
  capability_digest: z.string().nullable(),
});
export type TaskCompiled = z.infer<typeof taskCompiledSchema>;

export const taskMetricsSchema = z.strictObject({
  output_bytes: z.number().int().nullable(),
  bitrate_kbps: z.number().nullable(),
  ssim: z.number().nullable(),
  psnr: z.number().nullable(),
  reference: z.record(z.string(), z.unknown()),
  /** Only set when the params carry `target_size_mb` (docs/spec.md §4.5). */
  target_hit: z.boolean().nullable(),
  measured_at: z.string().nullable(),
});
export type TaskMetrics = z.infer<typeof taskMetricsSchema>;

export const taskReviewSchema = z.strictObject({
  note: z.string().nullable(),
  reviewed_at: z.string().nullable(),
  confirmed_at: z.string().nullable(),
});
export type TaskReview = z.infer<typeof taskReviewSchema>;

/**
 * `TaskDetail` (`show`, interface.md §4.7). Phase 1A has no writer, so a row
 * may hold empty values; the fields themselves never disappear.
 */
export const taskDetailSchema = z.strictObject({
  summary: taskSummarySchema,
  media: z
    .strictObject({
      media_id: z.string().min(1),
      path: z.string().min(1),
      fingerprint_sha256: z.string().nullable(),
      facts: mediaFactsSchema,
    })
    .nullable(),
  /** Output facts recorded after `done`; null while unprobed or missing. */
  output_media: z
    .strictObject({
      media_id: z.string().min(1),
      path: z.string().min(1),
      facts: mediaFactsSchema,
    })
    .nullable(),
  params: z.record(z.string(), z.unknown()).nullable(),
  params_hash: z.string().nullable(),
  params_contract: z.number().int().nullable(),
  /** A render derived from a trial stores that trial's hash here (spec §3.6). */
  derived_params_hash: z.string().nullable(),
  /** The build that compiled the plan, and the build that last ran it. */
  build: z.strictObject({
    created: taskBuildSchema.nullable(),
    runner: taskBuildSchema.nullable(),
  }),
  compiled: taskCompiledSchema.nullable(),
  argv: z.array(z.string()),
  metrics: taskMetricsSchema.nullable(),
  warnings: z.array(warningSchema),
  error: errorInfoSchema.nullable(),
  review: taskReviewSchema,
  log_tail: z.array(z.string()),
  log_path: z.string().nullable(),
  source_path: z.string().nullable(),
  output_path: z.string().nullable(),
  overwrite: z.boolean(),
  derived_from_task_id: z.string().nullable(),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

/** `status` payload (interface.md §5.3). `next_seq` is the next `--since`. */
export const taskListDataSchema = z.strictObject({
  next_seq: z.number().int().nonnegative(),
  has_more: z.boolean(),
  tasks: z.array(taskSummarySchema),
});
export type TaskListData = z.infer<typeof taskListDataSchema>;

/**
 * `POST /api/tasks/:id/pin` (docs/spec.md §6.5): the manual pin toggle. A
 * pinned artifact is never swept by retention; unpin restores normal rules.
 */
export const pinRequestSchema = z.strictObject({
  pinned: z.boolean(),
});
export type PinRequest = z.infer<typeof pinRequestSchema>;
