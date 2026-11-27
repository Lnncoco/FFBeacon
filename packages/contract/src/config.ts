import { z } from 'zod';

export const DEFAULT_FFMPEG_DOWNLOAD_URL = 'https://ffmpeg.org/download.html';

/** External links shown by the UI; null disables the corresponding action. */
export const documentLinksSchema = z.object({
  ffmpeg_download: z.url({ protocol: /^https?$/ }).nullable(),
});
export type DocumentLinks = z.infer<typeof documentLinksSchema>;

/**
 * `config.json` shape (interface.md §4.6). Unknown keys are tolerated and
 * preserved by writers; Phase 0 only creates the file with defaults.
 */
export const configSchema = z.object({
  schema: z.literal(1),
  ffmpeg: z.object({
    path: z.string().nullable(),
    ffprobe_path: z.string().nullable(),
  }),
  server: z.object({
    port: z.number().int().min(0).max(65535),
    open_browser: z.boolean(),
  }),
  execution: z.object({
    trial_concurrency: z.number().int().positive(),
    render_concurrency: z.number().int().positive(),
    trial_timeout_seconds: z.number().int().positive(),
    render_timeout_seconds: z.number().int().positive(),
    max_temp_bytes: z.number().int().positive(),
  }),
  output: z.object({
    default_dir: z.string().nullable(),
  }),
  documents: documentLinksSchema.default({
    ffmpeg_download: DEFAULT_FFMPEG_DOWNLOAD_URL,
  }),
});
export type Config = z.infer<typeof configSchema>;

export const DEFAULT_CONFIG: Config = {
  schema: 1,
  ffmpeg: { path: null, ffprobe_path: null },
  server: { port: 7701, open_browser: true },
  execution: {
    trial_concurrency: 2,
    render_concurrency: 1,
    trial_timeout_seconds: 900,
    render_timeout_seconds: 7200,
    max_temp_bytes: 5368709120,
  },
  output: { default_dir: null },
  documents: { ffmpeg_download: DEFAULT_FFMPEG_DOWNLOAD_URL },
};

/**
 * `server.json` written next to the data directory's lock file. The token only
 * ever lives here; it is regenerated on every boot.
 */
export const serverFileSchema = z.object({
  schema: z.literal(1),
  port: z.number().int().min(0).max(65535),
  token: z.string().min(1),
  pid: z.number().int().positive(),
  boot_id: z.string().min(1),
  started_at: z.string().min(1),
  version: z.string().min(1),
  params_contract: z.number().int(),
});
export type ServerFile = z.infer<typeof serverFileSchema>;

export const lockFileSchema = z.object({
  pid: z.number().int().positive(),
  boot_id: z.string().min(1),
  created_at: z.string().min(1),
});
export type LockFile = z.infer<typeof lockFileSchema>;
