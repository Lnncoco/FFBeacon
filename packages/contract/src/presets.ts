import { z } from 'zod';
import { type ParamsInput, paramsInputSchema } from './params';

/**
 * Seed presets (interface.md §5.3 `presets`). Only the fields that differ from
 * defaults are stored; the server expands them with the same rules as inline
 * `--params` before hashing, so `--preset x` and the expanded `--params` produce
 * one `params_hash`.
 */
export interface BuiltinPreset {
  id: string;
  name: string;
  description: string;
  params: ParamsInput;
}

/** One row of `ffbeacon presets` and `GET /api/presets`. */
export const presetSummarySchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  builtin: z.boolean(),
  params: paramsInputSchema,
});
export type PresetSummary = z.infer<typeof presetSummarySchema>;

export const presetListDataSchema = z.strictObject({
  presets: z.array(presetSummarySchema),
});
export type PresetListData = z.infer<typeof presetListDataSchema>;

const presetNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\r\n]+$/, 'one line');

/** `POST /api/presets` — cookie-only; the service expands the params to validate. */
export const presetCreateSchema = z.strictObject({
  name: presetNameSchema,
  description: z.string().trim().max(200).default(''),
  params: paramsInputSchema,
});
export type PresetCreate = z.infer<typeof presetCreateSchema>;

/** `PATCH /api/presets/:id` — cookie-only; built-in rows are read-only. */
export const presetUpdateSchema = z.strictObject({
  name: presetNameSchema.optional(),
  description: z.string().trim().max(200).optional(),
  params: paramsInputSchema.optional(),
});
export type PresetUpdate = z.infer<typeof presetUpdateSchema>;

export const presetDeleteDataSchema = z.strictObject({
  deleted: z.string().min(1),
});
export type PresetDeleteData = z.infer<typeof presetDeleteDataSchema>;

export const BUILTIN_PRESETS: readonly BuiltinPreset[] = [
  {
    id: 'p_web-1080p',
    name: 'web-1080p',
    description: 'H.264 1080p at a web-friendly size with AAC stereo.',
    params: paramsInputSchema.parse({
      video: { codec: 'h264', quality: 23, speed: 'medium', resolution: '1080p' },
      audio: { mode: 'encode', codec: 'aac', bitrate: 128000 },
      container: 'mp4',
      faststart: true,
      subtitles: 'none',
    }),
  },
  {
    id: 'p_small-720p',
    name: 'small-720p',
    description: 'Small H.264 720p file for quick sharing.',
    params: paramsInputSchema.parse({
      video: { codec: 'h264', quality: 30, speed: 'fast', resolution: '720p' },
      audio: { mode: 'encode', codec: 'aac', bitrate: 96000 },
      container: 'mp4',
      faststart: true,
      subtitles: 'none',
    }),
  },
  {
    id: 'p_high-quality-1080p',
    name: 'high-quality-1080p',
    description: 'HEVC 1080p near-visually-lossless encode for archiving.',
    params: paramsInputSchema.parse({
      video: { codec: 'hevc', quality: 20, speed: 'slow', resolution: '1080p' },
      audio: { mode: 'encode', codec: 'aac', bitrate: 160000 },
      container: 'mp4',
      faststart: true,
      subtitles: 'none',
    }),
  },
];

export function findBuiltinPreset(name: string): BuiltinPreset | undefined {
  return BUILTIN_PRESETS.find((preset) => preset.name === name);
}
