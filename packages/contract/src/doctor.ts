import { z } from 'zod';
import {
  paramsContainerSchema,
  videoCodecSchema,
  videoHwaccelSchema,
  videoSpeedSchema,
} from './params';

/**
 * `GET /api/doctor` (interface.md §5.3). One row per encoder candidate the
 * matrix knows about, whether or not this ffmpeg build ships it. `verified`
 * only becomes true after a real single-frame encode succeeded, so callers may
 * gate `video.hwaccel` on it instead of trusting `-encoders` alone.
 */
export const doctorQualityRangeSchema = z.strictObject({
  min: z.number().int(),
  max: z.number().int(),
});

export const doctorEncoderSchema = z.strictObject({
  name: z.string().min(1),
  codec: videoCodecSchema,
  hwaccel: videoHwaccelSchema,
  present: z.boolean(),
  verified: z.boolean(),
  quality_option: z.string().min(1),
  quality_range: doctorQualityRangeSchema,
  speed_map: z.record(videoSpeedSchema, z.string()),
  containers: z.array(paramsContainerSchema),
  /** Null when verified; a short stderr tail or absence reason otherwise. */
  error: z.string().nullable(),
});
export type DoctorEncoder = z.infer<typeof doctorEncoderSchema>;

export const doctorFilterSchema = z.strictObject({
  name: z.string().min(1),
  present: z.boolean(),
});
export type DoctorFilter = z.infer<typeof doctorFilterSchema>;

export const doctorDataSchema = z.strictObject({
  ffmpeg: z.strictObject({
    path: z.string().min(1),
    version: z.string().nullable(),
  }),
  os: z.string().min(1),
  capability_digest: z.string().regex(/^[a-f0-9]{64}$/),
  verified_at: z.string().min(1),
  expires_at: z.string().min(1),
  /** True when this answer came from the on-disk cache. */
  cached: z.boolean(),
  /** Names printed by `ffmpeg -hwaccels`, for diagnosing missing accelerators. */
  hwaccels: z.array(z.string()),
  encoders: z.array(doctorEncoderSchema),
  filters: z.array(doctorFilterSchema),
});
export type DoctorData = z.infer<typeof doctorDataSchema>;
