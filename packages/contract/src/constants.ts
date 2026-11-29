/**
 * Versions that are written into every machine-facing payload.
 *
 * `ENVELOPE_SCHEMA_VERSION` only changes when the envelope shape breaks.
 * `PARAMS_CONTRACT` tracks the meaning of encoding parameters and is
 * independent from the envelope version.
 * `DB_SCHEMA_VERSION` tracks the local SQLite schema.
 */
export const ENVELOPE_SCHEMA_VERSION = 1 as const;
/** v2: `video.tonemap` and `target_size_mb`; v3: `video.mode`; v4: audio channels/sample_rate/track. */
export const PARAMS_CONTRACT = 4 as const;
/**
 * Local SQLite schema. v2 added media/tasks, v3 the presets table, v4 run
 * identity, v5 pinned / output_media_id / derived_params_hash and media.kind
 * (docs/spec.md §3).
 */
export const DB_SCHEMA_VERSION = 5 as const;

export const APP_VERSION = '0.2.0';
export const DEFAULT_PORT = 7701;
/** The one REST path both the server and the CLI agree on. */
export const API_INFO_PATH = '/api/info';
export const API_DOCTOR_PATH = '/api/doctor';
export const API_PROBE_PATH = '/api/probe';
export const API_TASKS_PATH = '/api/tasks';
export const API_TASK_PATH = '/api/tasks/:id';
export const API_FS_PATH = '/api/fs';
export const API_MEDIA_FILE_PATH = '/api/media/:id/file';
export const API_MEDIA_THUMBNAIL_PATH = '/api/media/:id/thumbnail';
export const API_TRIAL_PATH = '/api/trial';
export const API_TRIAL_PREVIEW_PATH = '/api/trial/preview';
export const API_SUGGEST_PATH = '/api/suggest';
export const API_INSPECT_PATH = '/api/inspect';
export const API_RENDER_PATH = '/api/render';
export const API_TASK_CONFIRM_PATH = '/api/tasks/:id/confirm';
export const API_TASK_REJECT_PATH = '/api/tasks/:id/reject';
export const API_TASK_CANCEL_PATH = '/api/tasks/:id/cancel';
export const API_TASK_PIN_PATH = '/api/tasks/:id/pin';
export const API_TASK_LOG_PATH = '/api/tasks/:id/log';
export const API_TASK_FILE_PATH = '/api/tasks/:id/file';
export const API_TASK_THUMBNAIL_PATH = '/api/tasks/:id/thumbnail';
export const API_EVENTS_PATH = '/api/events';
export const API_TMP_CLEANUP_PATH = '/api/tmp/cleanup';
export const API_TMP_PATH = '/api/tmp';
export const API_PRESETS_PATH = '/api/presets';
export const API_PRESET_PATH = '/api/presets/:id';
export const API_RAW_PATH = '/api/raw';
export const API_TASK_VERIFY_PATH = '/api/tasks/:id/verify';
export const API_SETTINGS_PATH = '/api/settings';
export const API_FFMPEG_INSTALL_PATH = '/api/ffmpeg/install';
/** Streamable HTTP MCP endpoint (docs/plan.md M5). */
export const API_MCP_PATH = '/mcp';

/** `status` default page size (interface.md §4.4). */
export const DEFAULT_TASK_LIMIT = 200;
/** Hard ceiling for one `status` page; keeps a single response bounded. */
export const MAX_TASK_LIMIT = 1000;
/** One directory listing stops here; `FsData.truncated` tells the UI. */
export const FS_ENTRY_LIMIT = 1000;
