import { z } from 'zod';

/**
 * Probe facts (interface.md §5.3). Every field is always present; ffprobe
 * cannot answer a field it is `null`, never a guessed default.
 */
export const mediaColorSchema = z.strictObject({
  primaries: z.string().nullable(),
  transfer: z.string().nullable(),
  /** ffprobe calls matrix coefficients `color_space` (e.g. bt709). */
  matrix: z.string().nullable(),
  range: z.string().nullable(),
});
export type MediaColor = z.infer<typeof mediaColorSchema>;

export const mediaAudioTrackSchema = z.strictObject({
  codec: z.string().nullable(),
  channels: z.number().int().nullable(),
  sample_rate: z.number().int().nullable(),
  /** Track bitrate in bps; null when ffprobe does not report one. */
  bitrate: z.number().int().nullable(),
  language: z.string().nullable(),
});
export type MediaAudioTrack = z.infer<typeof mediaAudioTrackSchema>;

export const mediaRotationSchema = z.union([
  z.literal(0),
  z.literal(90),
  z.literal(180),
  z.literal(270),
]);
export type MediaRotation = z.infer<typeof mediaRotationSchema>;

export const mediaFactsSchema = z.strictObject({
  duration_ms: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  /** Width/height after rotation; the compiler scales against these. */
  display_width: z.number().int().nullable(),
  display_height: z.number().int().nullable(),
  rotation: mediaRotationSchema.nullable(),
  sar: z.string().nullable(),
  dar: z.string().nullable(),
  fps: z.number().nullable(),
  avg_fps: z.number().nullable(),
  vfr: z.boolean(),
  pix_fmt: z.string().nullable(),
  bit_depth: z.number().int().nullable(),
  hdr: z.boolean(),
  color: mediaColorSchema,
  /** Compact mastering-display side-data summary, e.g. `bt2020, 1000 nits`. */
  mastering_display: z.string().nullable(),
  /** `MaxCLL` from the content-light-level side data, in nits. */
  max_cll: z.number().int().nullable(),
  video_codec: z.string().nullable(),
  audio: z.array(mediaAudioTrackSchema),
  subtitle_count: z.number().int().nonnegative(),
  container: z.string().nullable(),
  bitrate: z.number().int().nullable(),
  size: z.number().int().nullable(),
});
export type MediaFacts = z.infer<typeof mediaFactsSchema>;

/** `POST /api/probe` request body. */
export const probeRequestSchema = z.strictObject({
  path: z.string().min(1),
  refresh: z.boolean().default(false),
});
export type ProbeRequest = z.infer<typeof probeRequestSchema>;

export const probeDataSchema = z.strictObject({
  media_id: z.string().min(1),
  cached: z.boolean(),
  facts: mediaFactsSchema,
});
export type ProbeData = z.infer<typeof probeDataSchema>;

/** A media row as embedded inside `TaskDetail` (full facts, not a summary). */
export const taskMediaSchema = z.strictObject({
  media_id: z.string().min(1),
  path: z.string().min(1),
  fingerprint_sha256: z.string().nullable(),
  facts: mediaFactsSchema,
});
export type TaskMedia = z.infer<typeof taskMediaSchema>;

/**
 * Filesystem browser surface (interface.md §5.5). `parent` is null at a drive
 * root; `roots` only carries Windows drive letters and is empty elsewhere.
 */
export const fsModeSchema = z.enum(['files', 'dirs']);
export type FsMode = z.infer<typeof fsModeSchema>;

export const fsRootSchema = z.strictObject({
  name: z.string().min(1),
  path: z.string().min(1),
});
export type FsRoot = z.infer<typeof fsRootSchema>;

export const fsEntrySchema = z.strictObject({
  name: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(['file', 'dir']),
  size: z.number().int().nonnegative().nullable(),
  mtime_ms: z.number().int().nonnegative(),
  ext: z.string().nullable(),
});
export type FsEntry = z.infer<typeof fsEntrySchema>;

export const fsDataSchema = z.strictObject({
  path: z.string().min(1),
  parent: z.string().min(1).nullable(),
  roots: z.array(fsRootSchema),
  entries: z.array(fsEntrySchema),
  /** True when the directory has more entries than `FS_ENTRY_LIMIT`. */
  truncated: z.boolean(),
});
export type FsData = z.infer<typeof fsDataSchema>;
