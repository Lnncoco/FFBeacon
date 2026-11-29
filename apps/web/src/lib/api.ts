import {
  API_DOCTOR_PATH,
  API_FFMPEG_INSTALL_PATH,
  API_FS_PATH,
  API_INFO_PATH,
  API_MEDIA_FILE_PATH,
  API_MEDIA_THUMBNAIL_PATH,
  API_PRESET_PATH,
  API_PRESETS_PATH,
  API_PROBE_PATH,
  API_RENDER_PATH,
  API_SETTINGS_PATH,
  API_SUGGEST_PATH,
  API_TASK_CONFIRM_PATH,
  API_TASK_FILE_PATH,
  API_TASK_PIN_PATH,
  API_TASK_REJECT_PATH,
  API_TASK_THUMBNAIL_PATH,
  API_TASK_VERIFY_PATH,
  API_TASKS_PATH,
  API_TMP_CLEANUP_PATH,
  API_TMP_PATH,
  API_TRIAL_PATH,
  API_TRIAL_PREVIEW_PATH,
  type CancelData,
  type ConfirmRequest,
  cancelDataSchema,
  DEFAULT_TASK_LIMIT,
  type DoctorData,
  doctorDataSchema,
  type FfmpegInstallState,
  type FsData,
  ffmpegInstallStateSchema,
  fsDataSchema,
  genericEnvelopeSchema,
  type PresetCreate,
  type PresetDeleteData,
  type PresetSummary,
  type PresetUpdate,
  type ProbeData,
  type PublicInfoData,
  presetDeleteDataSchema,
  presetListDataSchema,
  presetSummarySchema,
  probeDataSchema,
  publicInfoSchema,
  type RejectRequest,
  type RenderRequestInput,
  type RenderResponse,
  type ReviewTaskResult,
  renderResponseSchema,
  reviewTaskResultSchema,
  type SettingsPatch,
  type SettingsUpdateData,
  type SettingsView,
  type SuggestData,
  type SuggestRequestInput,
  settingsUpdateDataSchema,
  settingsViewSchema,
  suggestDataSchema,
  type TaskDetail,
  type TaskListData,
  type TaskLogData,
  type TmpCleanupData,
  type TmpCleanupMode,
  type TmpUsageData,
  type TrialPreviewData,
  type TrialRequestInput,
  type TrialResponse,
  taskDetailSchema,
  taskListDataSchema,
  taskLogDataSchema,
  tmpCleanupDataSchema,
  tmpUsageDataSchema,
  trialPreviewDataSchema,
  trialResponseSchema,
  type VerifyData,
  verifyDataSchema,
  type Warning,
} from '@ffbeacon/contract';

export class ApiError extends Error {
  readonly code: string;
  readonly hint: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, hint: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.hint = hint;
    this.details = details;
  }
}

export interface InfoResult {
  info: PublicInfoData;
  warnings: Warning[];
}

interface SchemaLike<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /**
   * `/api/info` answers without a credential, so its success says nothing
   * about whether the reload flag from a stale cookie may be cleared.
   */
  public?: boolean;
}

/** Session flag that keeps a stale cookie from reloading the page forever. */
const RELOAD_FLAG = 'ffbeacon:auth-reloaded';

/**
 * The UI only talks to the local REST surface; it never imports server code.
 * Every response is validated against the shared contract so a stale bundle
 * fails with a readable message instead of rendering half-filled panels.
 */
async function request<T>(
  path: string,
  schema: SchemaLike<T>,
  options: RequestOptions = {},
): Promise<{ data: T; warnings: Warning[] }> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiError(
      'server_unreachable',
      '无法连接本地服务。',
      '确认服务仍在运行，或重新启动 ffbeacon serve。',
    );
  }

  // interface.md §4.3: a cookie from a previous run is refreshed once by
  // reloading, because `GET /` re-issues it for the current token.
  if (response.status === 401) {
    reloadForFreshSession();
    throw new ApiError(
      'unauthorized',
      '本地会话已失效。',
      '页面会刷新一次以获取新的会话；若仍然失败，请用 ffbeacon info 重新获取地址。',
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('unknown', '服务返回了无法解析的响应。', '查看服务端控制台，确认版本一致。');
  }

  const envelope = genericEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    throw new ApiError('unknown', '服务响应不符合契约。', '确认界面资源与服务来自同一次构建。');
  }

  if (!envelope.data.ok) {
    const error = envelope.data.error;
    throw new ApiError(
      error?.code ?? 'unknown',
      error?.message ?? '服务返回了未知错误。',
      error?.hint ?? '查看服务端控制台。',
      error?.details ?? {},
    );
  }

  const parsed = schema.safeParse(envelope.data.data);
  if (!parsed.success) {
    throw new ApiError('unknown', '服务数据不符合契约。', '确认界面资源与服务来自同一次构建。');
  }

  // Only an authenticated success proves the fresh cookie works; clearing it
  // after the public `/api/info` would let a stale cookie reload forever.
  if (options.public !== true) {
    clearReloadFlag();
  }
  return { data: parsed.data, warnings: envelope.data.warnings };
}

export async function fetchInfo(signal?: AbortSignal): Promise<InfoResult> {
  const { data, warnings } = await request(API_INFO_PATH, publicInfoSchema, {
    signal,
    public: true,
  });
  return { info: data, warnings };
}

export async function fetchFs(path?: string, mode: 'files' | 'dirs' = 'files'): Promise<FsData> {
  const query = new URLSearchParams({ mode });
  if (path) {
    query.set('path', path);
  }
  return (await request(`${API_FS_PATH}?${query.toString()}`, fsDataSchema)).data;
}

export async function probeSource(path: string, refresh = false): Promise<ProbeData> {
  return (
    await request(API_PROBE_PATH, probeDataSchema, {
      method: 'POST',
      body: { path, refresh },
    })
  ).data;
}

export async function listTasks(limit: number = DEFAULT_TASK_LIMIT): Promise<TaskListData> {
  return (await request(`${API_TASKS_PATH}?limit=${limit}`, taskListDataSchema)).data;
}

/** Human-editable settings; safe fields only, read with either credential. */
export async function fetchSettings(): Promise<SettingsView> {
  return (await request(API_SETTINGS_PATH, settingsViewSchema)).data;
}

/** Capability snapshot; `refresh` re-probes instead of trusting the cache. */
export async function fetchDoctor(refresh: boolean): Promise<DoctorData> {
  const path = refresh ? `${API_DOCTOR_PATH}?refresh=1` : API_DOCTOR_PATH;
  return (await request(path, doctorDataSchema)).data;
}

/** Single-process install state; the settings card polls this at 500ms. */
export async function fetchFfmpegInstall(): Promise<FfmpegInstallState> {
  return (await request(API_FFMPEG_INSTALL_PATH, ffmpegInstallStateSchema)).data;
}

/** Cookie-only: one-click fetch is a human action (docs/spec.md §5.8). */
export async function startFfmpegInstall(): Promise<FfmpegInstallState> {
  return (
    await request(API_FFMPEG_INSTALL_PATH, ffmpegInstallStateSchema, {
      method: 'POST',
      body: {},
    })
  ).data;
}

/** Cookie-only; answers `restart_required` when the ffmpeg paths changed. */
export async function updateSettings(patch: SettingsPatch): Promise<SettingsUpdateData> {
  return (
    await request(API_SETTINGS_PATH, settingsUpdateDataSchema, { method: 'PATCH', body: patch })
  ).data;
}

/** Saved presets, seed rows included; reads are open, writes are human-only. */
export async function fetchPresets(): Promise<PresetSummary[]> {
  return (await request(API_PRESETS_PATH, presetListDataSchema)).data.presets;
}

export async function createPreset(body: PresetCreate): Promise<PresetSummary> {
  return (await request(API_PRESETS_PATH, presetSummarySchema, { method: 'POST', body })).data;
}

export async function updatePreset(id: string, body: PresetUpdate): Promise<PresetSummary> {
  return (
    await request(API_PRESET_PATH.replace(':id', encodeURIComponent(id)), presetSummarySchema, {
      method: 'PATCH',
      body,
    })
  ).data;
}

export async function deletePreset(id: string): Promise<PresetDeleteData> {
  return (
    await request(API_PRESET_PATH.replace(':id', encodeURIComponent(id)), presetDeleteDataSchema, {
      method: 'DELETE',
    })
  ).data;
}

/** Same group, oldest first (the REST page order), for trial comparison. */
export async function listTasksByGroup(group: string): Promise<TaskListData> {
  const query = new URLSearchParams({ group, limit: '50' });
  return (await request(`${API_TASKS_PATH}?${query.toString()}`, taskListDataSchema)).data;
}

export async function fetchTask(id: string): Promise<TaskDetail> {
  return (await request(`${API_TASKS_PATH}/${encodeURIComponent(id)}`, taskDetailSchema)).data;
}

export async function fetchTaskLog(
  id: string,
  options: { tail?: number; cursor?: string } = {},
): Promise<TaskLogData> {
  const query = new URLSearchParams();
  if (options.cursor !== undefined) {
    query.set('cursor', options.cursor);
  } else if (options.tail !== undefined) {
    query.set('tail', String(options.tail));
  }
  const suffix = query.toString() === '' ? '' : `?${query.toString()}`;
  return (
    await request(`${API_TASKS_PATH}/${encodeURIComponent(id)}/log${suffix}`, taskLogDataSchema)
  ).data;
}

export async function createTrial(requestBody: TrialRequestInput): Promise<TrialResponse> {
  return (await request(API_TRIAL_PATH, trialResponseSchema, { method: 'POST', body: requestBody }))
    .data;
}

/** Creates a render draft from a trial, media or source; nothing runs yet. */
export async function createRender(requestBody: RenderRequestInput): Promise<RenderResponse> {
  return (
    await request(API_RENDER_PATH, renderResponseSchema, { method: 'POST', body: requestBody })
  ).data;
}

/** Human-only review action: queues the draft exactly as it was reviewed. */
export async function confirmTask(id: string, body: ConfirmRequest): Promise<ReviewTaskResult> {
  return (
    await request(
      API_TASK_CONFIRM_PATH.replace(':id', encodeURIComponent(id)),
      reviewTaskResultSchema,
      {
        method: 'POST',
        body,
      },
    )
  ).data;
}

export async function rejectTask(id: string, body: RejectRequest): Promise<ReviewTaskResult> {
  return (
    await request(
      API_TASK_REJECT_PATH.replace(':id', encodeURIComponent(id)),
      reviewTaskResultSchema,
      {
        method: 'POST',
        body,
      },
    )
  ).data;
}

/** Compiles one plan per params item without enqueueing anything. */
export async function previewTrial(requestBody: TrialRequestInput): Promise<TrialPreviewData> {
  return (
    await request(API_TRIAL_PREVIEW_PATH, trialPreviewDataSchema, {
      method: 'POST',
      body: requestBody,
    })
  ).data;
}

export async function fetchTmpUsage(): Promise<TmpUsageData> {
  return (await request(API_TMP_PATH, tmpUsageDataSchema)).data;
}

/** What the manual sweep removed; also refreshes the current footprint. */
export async function cleanupTmp(mode: TmpCleanupMode): Promise<TmpCleanupData> {
  return (
    await request(API_TMP_CLEANUP_PATH, tmpCleanupDataSchema, {
      method: 'POST',
      body: { mode },
    })
  ).data;
}

export async function cancelTask(id: string): Promise<CancelData> {
  return (
    await request(`${API_TASKS_PATH}/${encodeURIComponent(id)}/cancel`, cancelDataSchema, {
      method: 'POST',
      body: {},
    })
  ).data;
}

/** Read-only re-probe of a done task's output; nothing is written. */
export async function verifyTask(id: string): Promise<VerifyData> {
  return (
    await request(API_TASK_VERIFY_PATH.replace(':id', encodeURIComponent(id)), verifyDataSchema)
  ).data;
}

/** Manual pin toggle (spec §6.5); a pinned artifact survives retention sweeps. */
export async function pinTask(id: string, pinned: boolean): Promise<TaskDetail> {
  return (
    await request(API_TASK_PIN_PATH.replace(':id', encodeURIComponent(id)), taskDetailSchema, {
      method: 'POST',
      body: { pinned },
    })
  ).data;
}

/** Read-only candidate tiers with honest estimates (spec §5.2 `suggest`). */
export async function fetchSuggest(body: SuggestRequestInput): Promise<SuggestData> {
  return (await request(API_SUGGEST_PATH, suggestDataSchema, { method: 'POST', body })).data;
}

export function mediaFileUrl(mediaId: string): string {
  return API_MEDIA_FILE_PATH.replace(':id', encodeURIComponent(mediaId));
}

export function mediaThumbnailUrl(mediaId: string): string {
  return API_MEDIA_THUMBNAIL_PATH.replace(':id', encodeURIComponent(mediaId));
}

export function taskFileUrl(taskId: string): string {
  return API_TASK_FILE_PATH.replace(':id', encodeURIComponent(taskId));
}

export function taskThumbnailUrl(taskId: string): string {
  return API_TASK_THUMBNAIL_PATH.replace(':id', encodeURIComponent(taskId));
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  return new ApiError(
    'unknown',
    error instanceof Error ? error.message : String(error),
    '重试一次；若仍失败，查看服务端控制台。',
  );
}

/** `details.fields` shape from a parameter_invalid error, when present. */
export function apiFieldIssues(details: Record<string, unknown>): {
  field: string;
  reason: string;
}[] {
  const raw = details.fields;
  if (!Array.isArray(raw)) {
    return [];
  }
  const issues: { field: string; reason: string }[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.field === 'string' && typeof record.reason === 'string') {
      issues.push({ field: record.field, reason: record.reason });
    }
  }
  return issues;
}

function reloadForFreshSession(): void {
  try {
    if (sessionStorage.getItem(RELOAD_FLAG) === '1') {
      return;
    }
    sessionStorage.setItem(RELOAD_FLAG, '1');
    window.location.reload();
  } catch {
    // Storage or navigation can be unavailable; the caller still gets the 401.
  }
}

function clearReloadFlag(): void {
  try {
    sessionStorage.removeItem(RELOAD_FLAG);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
