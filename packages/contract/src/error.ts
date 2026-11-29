import { z } from 'zod';

/**
 * The one error shape shared by CLI, REST, SSE and logs (interface.md §4.1, §6).
 * `message` must not echo caller-supplied values; `hint` points at a typed
 * recovery action; `details` carries structured extras only.
 */
export const ERROR_CODES = [
  'ffmpeg_missing',
  'ffmpeg_unsupported',
  'ffmpeg_install_failed',
  'input_unreadable',
  'input_incomplete',
  'encoder_missing',
  'filter_missing',
  'container_incompatible',
  'hdr_unsupported',
  'parameter_invalid',
  'params_file_unreadable',
  'params_file_invalid',
  'not_found',
  'config_invalid',
  'output_exists',
  'output_is_input',
  'output_not_writable',
  'media_changed',
  'state_conflict',
  'params_changed',
  'human_only',
  'unauthorized',
  'port_in_use',
  'fs_path_invalid',
  'fs_not_directory',
  'thumbnail_failed',
  'disk_full',
  'resource_exhausted',
  /** The encoder process exited non-zero; details carry exit code and stderr tail. */
  'ffmpeg_failed',
  'timeout',
  'interrupted',
  'server_unreachable',
  'unknown',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const errorInfoSchema = z.object({
  code: errorCodeSchema,
  message: z.string().min(1),
  hint: z.string(),
  details: z.record(z.string(), z.unknown()),
});
export type ErrorInfo = z.infer<typeof errorInfoSchema>;

export function makeError(
  code: ErrorCode,
  message: string,
  hint: string,
  details: Record<string, unknown> = {},
): ErrorInfo {
  return { code, message, hint, details };
}
