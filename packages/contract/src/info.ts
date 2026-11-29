import { z } from 'zod';
import { documentLinksSchema } from './config';
import { ENVELOPE_SCHEMA_VERSION } from './constants';
import { warningSchema } from './envelope';

export const ffmpegInfoSchema = z.object({
  path: z.string().nullable(),
  version: z.string().nullable(),
  ffprobe: z.string().nullable(),
});
export type FfmpegInfo = z.infer<typeof ffmpegInfoSchema>;

export const taskCountsSchema = z.object({
  drafts: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
});
export type TaskCounts = z.infer<typeof taskCountsSchema>;

export const serverInfoSchema = z.object({
  url: z.string().min(1),
  port: z.number().int().min(0).max(65535),
  pid: z.number().int().positive(),
  boot_id: z.string().min(1),
  uptime: z.number().nonnegative(),
});
export type ServerInfo = z.infer<typeof serverInfoSchema>;

/**
 * Public `GET /api/info` payload (no credentials). Deliberately free of local
 * paths: it is reachable from the loopback interface without a token, and
 * single-instance probing plus the unauthenticated landing page only need the
 * identity of the running process.
 */
export const publicInfoSchema = z.object({
  version: z.string().min(1),
  /** Git commit of the running build; null for packaged builds without one. */
  commit: z.string().nullable().default(null),
  schema: z.literal(ENVELOPE_SCHEMA_VERSION),
  params_contract: z.number().int(),
  /** False when this build/runtime shipped no web UI; `/` serves a placeholder. */
  web_assets: z.boolean(),
  server: serverInfoSchema,
  counts: taskCountsSchema,
  ffmpeg: z.object({
    present: z.boolean(),
    version: z.string().nullable(),
  }),
  config: z.object({
    warnings: z.array(warningSchema),
    documents: documentLinksSchema,
  }),
});
export type PublicInfoData = z.infer<typeof publicInfoSchema>;

/**
 * `GET /api/info?full=1` payload (Bearer token or UI cookie). This is what
 * `ffbeacon info` needs: local paths included, so it is never public.
 */
export const infoDataSchema = z.object({
  version: z.string().min(1),
  /** Git commit of the running build; null for packaged builds without one. */
  commit: z.string().nullable().default(null),
  schema: z.literal(ENVELOPE_SCHEMA_VERSION),
  params_contract: z.number().int(),
  seq: z.number().int().nonnegative(),
  web_assets: z.boolean(),
  server: serverInfoSchema,
  ffmpeg: ffmpegInfoSchema,
  counts: taskCountsSchema,
  config: z.object({
    path: z.string().min(1),
    warnings: z.array(warningSchema),
    documents: documentLinksSchema,
  }),
  data_dir: z.string().min(1),
});
export type InfoData = z.infer<typeof infoDataSchema>;
