import type { ErrorCode, ErrorInfo } from '@ffbeacon/contract';

/**
 * HTTP status per documented error code (interface.md §6). Every code that can
 * reach the REST surface has an explicit row, so nothing falls through to 500
 * by accident; the 500 rows are listed on purpose.
 */
const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  unauthorized: 401,
  not_found: 404,
  parameter_invalid: 400,
  params_file_invalid: 400,
  params_file_unreadable: 400,
  config_invalid: 409,
  input_unreadable: 400,
  input_incomplete: 400,
  fs_path_invalid: 400,
  fs_not_directory: 400,
  output_is_input: 400,
  container_incompatible: 400,
  hdr_unsupported: 400,
  output_exists: 409,
  output_not_writable: 400,
  ffmpeg_missing: 409,
  state_conflict: 409,
  params_changed: 409,
  media_changed: 409,
  encoder_missing: 409,
  filter_missing: 409,
  ffmpeg_unsupported: 409,
  interrupted: 409,
  human_only: 403,
  port_in_use: 409,
  resource_exhausted: 503,
  server_unreachable: 503,
  disk_full: 507,
  timeout: 504,
  ffmpeg_failed: 500,
  ffmpeg_install_failed: 502,
  thumbnail_failed: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    hint: string,
    details: Record<string, unknown> = {},
    status?: number,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.hint = hint;
    this.details = details;
    this.status = status ?? STATUS_BY_CODE[code] ?? 500;
  }

  toErrorInfo(): ErrorInfo {
    return {
      code: this.code,
      message: this.message,
      hint: this.hint,
      details: this.details,
    };
  }
}
