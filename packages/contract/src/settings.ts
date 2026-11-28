import { z } from 'zod';
import { warningSchema } from './envelope';

/**
 * `GET/PATCH /api/settings` (interface.md §8): only the fields a human may
 * change from the UI. The raw `config.json` keeps other keys (port, documents,
 * open_browser) that need a restart and are not exposed here.
 */
export const settingsExecutionSchema = z.strictObject({
  trial_concurrency: z.number().int().min(1).max(64),
  render_concurrency: z.number().int().min(1).max(64),
  max_temp_bytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type SettingsExecution = z.infer<typeof settingsExecutionSchema>;

const pathValue = z.string().trim().min(1).nullable();

export const settingsPatchSchema = z.strictObject({
  ffmpeg: z
    .strictObject({
      path: pathValue.optional(),
      ffprobe_path: pathValue.optional(),
    })
    .optional(),
  execution: z
    .strictObject({
      trial_concurrency: z.number().int().min(1).max(64).optional(),
      render_concurrency: z.number().int().min(1).max(64).optional(),
      max_temp_bytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    })
    .optional(),
  output: z
    .strictObject({
      default_dir: pathValue.optional(),
    })
    .optional(),
});
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const settingsViewSchema = z.strictObject({
  path: z.string().min(1),
  schema: z.literal(1),
  ffmpeg: z.strictObject({
    path: z.string().nullable(),
    ffprobe_path: z.string().nullable(),
  }),
  execution: settingsExecutionSchema,
  output: z.strictObject({
    default_dir: z.string().nullable(),
  }),
  warnings: z.array(warningSchema),
});
export type SettingsView = z.infer<typeof settingsViewSchema>;

export const settingsUpdateDataSchema = settingsViewSchema.extend({
  /** True when ffmpeg paths changed; the running process keeps the old build. */
  restart_required: z.boolean(),
});
export type SettingsUpdateData = z.infer<typeof settingsUpdateDataSchema>;
