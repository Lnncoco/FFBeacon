import { z } from 'zod';
import { errorInfoSchema } from './error';

/**
 * One-click ffmpeg fetch (docs/spec.md §5.8). POST starts the install; GET
 * reports the single in-process state, which the settings card polls at 500ms.
 */
export const ffmpegInstallStageSchema = z.enum([
  'idle',
  'downloading',
  'verifying',
  'extracting',
  'done',
  'error',
]);
export type FfmpegInstallStage = z.infer<typeof ffmpegInstallStageSchema>;

export const ffmpegInstallStateSchema = z.strictObject({
  stage: ffmpegInstallStageSchema,
  /** 0–100 while downloading; null in other stages. */
  percent: z.number().min(0).max(100).nullable(),
  /** The installed build's version once `done`. */
  version: z.string().nullable(),
  error: errorInfoSchema.nullable(),
  updated_at: z.string().min(1),
});
export type FfmpegInstallState = z.infer<typeof ffmpegInstallStateSchema>;
