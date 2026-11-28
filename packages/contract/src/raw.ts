import { z } from 'zod';

export const rawToolSchema = z.enum(['ffmpeg', 'ffprobe']);
export type RawTool = z.infer<typeof rawToolSchema>;

/**
 * `raw` request (interface.md §5.3). Tokens are never split or shell-quoted on
 * the way in and the service executes the array exactly as received. Only the
 * explicit `--ffmpeg` binary is resolved by the CLI; file tokens must already
 * be absolute (or relative to the service's working directory).
 */
export const rawRequestSchema = z
  .strictObject({
    argv: z.array(z.string()).min(1).optional(),
    tool: rawToolSchema.optional(),
    from_task: z.string().min(1).optional(),
    dry_run: z.boolean().default(false),
    ffmpeg: z.string().min(1).optional(),
    timeout: z.number().int().min(1).max(3600).default(600),
  })
  .superRefine((value, ctx) => {
    const sources = [value.argv !== undefined, value.from_task !== undefined].filter(
      Boolean,
    ).length;
    if (sources !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['argv'],
        message: 'exactly one of argv or from_task is required',
      });
    }
    if (value.from_task !== undefined && value.tool === 'ffprobe') {
      ctx.addIssue({
        code: 'custom',
        path: ['tool'],
        message: 'from_task only reproduces ffmpeg commands',
      });
    }
    if (value.ffmpeg !== undefined && value.tool === 'ffprobe') {
      ctx.addIssue({
        code: 'custom',
        path: ['ffmpeg'],
        message: 'ffmpeg cannot override the ffprobe tool',
      });
    }
  });
export type RawRequest = z.infer<typeof rawRequestSchema>;

/** A non-zero tool exit is data (`ok: true`), not an error envelope. */
export const rawDataSchema = z.strictObject({
  raw_id: z.string().min(1),
  tool: rawToolSchema,
  argv: z.array(z.string()),
  dry_run: z.boolean(),
  exit_code: z.number().int().nullable(),
  duration_ms: z.number().int().nonnegative().nullable(),
  timed_out: z.boolean(),
  log_path: z.string().nullable(),
  from_task: z.string().nullable(),
  stderr_tail: z.string(),
});
export type RawData = z.infer<typeof rawDataSchema>;
