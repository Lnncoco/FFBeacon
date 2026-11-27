import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  API_INFO_PATH,
  API_PRESETS_PATH,
  buildSchemaData,
  type CancelData,
  cancelDataSchema,
  type ErrorInfo,
  genericEnvelopeSchema,
  type InfoData,
  infoDataSchema,
  makeError,
  type PresetListData,
  type ProbeData,
  presetListDataSchema,
  probeDataSchema,
  type RenderResponse,
  renderResponseSchema,
  type TaskDetail,
  type TaskListData,
  type TaskSummary,
  type TrialResponse,
  taskDetailSchema,
  taskListDataSchema,
  taskLogDataSchema,
  trialResponseSchema,
  type Warning,
} from '@ffbeacon/contract';
import {
  exitCodeForError,
  formatUptime,
  isJsonOutput,
  logError,
  writeJsonEnvelope,
  writeJsonError,
  writeLine,
} from '../output';
import { AppError } from '../server/errors';
import { runServe } from '../server/serve';
import { resolveServer, type ServerLocation, type ServerResolution } from './client';
import { callServer } from './http';

export interface CommandInvocation {
  options: Record<string, unknown>;
  args: unknown[];
  json: boolean;
}

export type CommandAction = (input: CommandInvocation) => Promise<number> | number;

export async function serveAction(input: CommandInvocation): Promise<number> {
  const rawPort = input.options.port;
  const port = typeof rawPort === 'number' ? rawPort : undefined;
  return runServe({
    port,
    open: input.options.open !== false,
    portable: input.options.portable === true,
    json: input.json,
  });
}

export async function infoAction(input: CommandInvocation): Promise<number> {
  const json = isJsonOutput(input.json);
  const resolution = await resolveServer();

  if (resolution.status === 'unreachable') {
    return fail(unreachableError(resolution), json);
  }
  if (resolution.status === 'unauthorized') {
    return fail(unauthorizedError(resolution), json);
  }

  const location = resolution.server;

  let payload: unknown;
  try {
    payload = await fetchInfo(location);
  } catch (error) {
    return fail(
      makeError(
        'server_unreachable',
        'The FFBeacon service stopped answering after it passed the liveness probe.',
        'Start it with `ffbeacon serve`, or point FFBEACON_SERVER at a running instance.',
        { url: location.url, reason: describe(error) },
      ),
      json,
    );
  }

  const envelope = genericEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    return fail(
      makeError(
        'unknown',
        'The service returned a response that does not match the envelope contract.',
        'Upgrade FFBeacon or check the server console.',
        { url: location.url },
      ),
      json,
    );
  }

  if (!envelope.data.ok) {
    return fail(
      envelope.data.error ??
        makeError(
          'unknown',
          'The service returned an error without details.',
          'Check the server console.',
          {
            url: location.url,
          },
        ),
      json,
    );
  }

  const info = infoDataSchema.safeParse(envelope.data.data);
  if (!info.success) {
    return fail(
      makeError(
        'unknown',
        'The service info payload does not match the contract.',
        'Check that the CLI and service come from the same build.',
        { url: location.url },
      ),
      json,
    );
  }

  if (json) {
    writeJsonEnvelope(info.data, envelope.data.warnings);
  } else {
    printInfoTable(info.data);
    for (const warning of envelope.data.warnings) {
      logError(`warning: ${warning.message}`);
    }
    for (const warning of info.data.config.warnings) {
      logError(`config warning: ${warning.message}`);
    }
  }
  return 0;
}

export function schemaAction(input: CommandInvocation): number {
  const command = typeof input.options.command === 'string' ? input.options.command : undefined;
  const data = buildSchemaData(command);
  if (!data) {
    return fail(
      makeError(
        'parameter_invalid',
        'The requested command is not part of the schema.',
        'Run `ffbeacon schema` to list the available command names.',
        { fields: [{ field: 'command', reason: 'unknown command' }] },
      ),
      isJsonOutput(input.json),
    );
  }
  // Schema is machine data in every mode; there is no table form.
  writeJsonEnvelope(data);
  return 0;
}

export function fail(error: ErrorInfo, json: boolean): number {
  if (json) {
    writeJsonError(error);
  } else {
    logError(`error: ${error.message}`);
    if (error.hint) {
      logError(`hint:  ${error.hint}`);
    }
  }
  return exitCodeForError(error.code);
}

/** `probe <path> [--refresh]` — media facts, never a task. */
export async function probeAction(input: CommandInvocation): Promise<number> {
  const rawPath = input.args[0];
  const supplied = typeof rawPath === 'string' ? rawPath : '';
  // Resolve against the CLI's cwd; the service cwd is unrelated.
  const path = supplied.trim() === '' ? '' : resolve(supplied);
  const result = await callServer('/api/probe', {
    method: 'POST',
    body: JSON.stringify({ path, refresh: input.options.refresh === true }),
  });

  const parsed = probeDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned probe facts that do not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printProbeTable(parsed.data);
    for (const warning of result.warnings) {
      logError(`warning: ${warning.message}`);
    }
  }
  return 0;
}

/** `status [--group] [--ids] [--kind] [--since] [--limit]`. */
export async function statusAction(input: CommandInvocation): Promise<number> {
  const search = new URLSearchParams();
  for (const name of ['group', 'ids', 'kind', 'since', 'limit'] as const) {
    const value = input.options[name];
    if (typeof value === 'string' && value.trim() !== '') {
      search.set(name, value.trim());
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      search.set(name, String(value));
    }
  }
  const query = search.toString();
  const result = await callServer(query === '' ? '/api/tasks' : `/api/tasks?${query}`);
  const parsed = taskListDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a task list that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printStatusTable(parsed.data);
  }
  return 0;
}

/** `show <id>` — the one full task shape. */
export async function showAction(input: CommandInvocation): Promise<number> {
  const rawId = input.args[0];
  const id = typeof rawId === 'string' ? rawId : '';
  const result = await callServer(`/api/tasks/${encodeURIComponent(id)}`);
  const parsed = taskDetailSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a task detail that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printTaskDetail(parsed.data);
  }
  return 0;
}

/** `presets` — saved parameter presets, seed rows included. */
export async function presetsAction(input: CommandInvocation): Promise<number> {
  const result = await callServer(API_PRESETS_PATH);
  const parsed = presetListDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned presets that do not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printPresetsTable(parsed.data);
  }
  return 0;
}

const PARAMS_FILE_LIMIT = 1024 * 1024;

/**
 * `trial` — one of `--media`/`--source` and exactly one of
 * `--params`/`--params-file`/`--preset`. The service owns expansion, hashing and
 * queueing; the CLI only resolves paths against its own cwd.
 */
export async function trialAction(input: CommandInvocation): Promise<number> {
  const options = input.options;
  const media = text(options.media);
  const source = text(options.source);
  const preset = text(options.preset);
  const paramsFile = text(options.paramsFile);
  const hasInline = options.params !== undefined;

  const fields: Array<{ field: string; reason: string }> = [];
  if ((media === null) === (source === null)) {
    fields.push({ field: 'media', reason: 'exactly one of media or source is required' });
  }
  const paramSources = [hasInline, paramsFile !== null, preset !== null].filter(Boolean).length;
  if (paramSources !== 1) {
    fields.push({
      field: 'params',
      reason: 'exactly one of params, params_file or preset is required',
    });
  }
  if (fields.length > 0) {
    throw new AppError(
      'parameter_invalid',
      'The trial arguments are not valid.',
      'Pass --media <id> or --source <path>, and exactly one of --params, --params-file, --preset.',
      { fields },
    );
  }

  const request: Record<string, unknown> = {
    dedupe: options.dedupe !== false,
  };
  if (media !== null) {
    request.media_id = media;
  } else if (source !== null) {
    // Resolve against the CLI's cwd; the service always receives an absolute path.
    request.source = resolve(source);
  }
  if (hasInline) {
    request.params = options.params;
  } else if (paramsFile !== null) {
    request.params = readParamsFile(paramsFile);
  } else if (preset !== null) {
    request.preset = preset;
  }
  const group = text(options.group);
  if (group !== null) {
    request.group = group;
  }
  const as = text(options.as);
  if (as !== null) {
    request.created_by = as;
  }

  const result = await callServer(
    '/api/trial',
    {
      method: 'POST',
      body: JSON.stringify(request),
      // A first-time `--source` probes synchronously (hash + ffprobe).
    },
    60_000,
  );
  const parsed = trialResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a trial response that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printTrialResult(parsed.data);
  }
  return 0;
}

/**
 * `render` — creates a draft only. Exactly one source and, unless the source is
 * a trial, exactly one of the three parameter inputs (interface.md §5.3).
 */
export async function renderAction(input: CommandInvocation): Promise<number> {
  const options = input.options;
  const media = text(options.media);
  const source = text(options.source);
  const fromTrial = text(options.fromTrial);
  const preset = text(options.preset);
  const paramsFile = text(options.paramsFile);
  const hasInline = options.params !== undefined;

  const fields: Array<{ field: string; reason: string }> = [];
  const sources = [media, source, fromTrial].filter((item) => item !== null).length;
  if (sources !== 1) {
    fields.push({
      field: 'media',
      reason: 'exactly one of media, source or from_trial is required',
    });
  }
  const paramSources = [hasInline, paramsFile !== null, preset !== null].filter(Boolean).length;
  if (fromTrial !== null) {
    if (paramSources > 0) {
      fields.push({
        field: 'params',
        reason: 'params, params_file and preset are not allowed with from_trial',
      });
    }
  } else if (paramSources !== 1) {
    fields.push({
      field: 'params',
      reason: 'exactly one of params, params_file or preset is required',
    });
  }
  if (fields.length > 0) {
    throw new AppError(
      'parameter_invalid',
      'The render arguments are not valid.',
      'Pass exactly one of --media, --source or --from-trial, and (unless deriving from a trial) exactly one of --params, --params-file, --preset.',
      { fields },
    );
  }

  const request: Record<string, unknown> = { overwrite: options.overwrite === true };
  if (media !== null) {
    request.media_id = media;
  } else if (source !== null) {
    request.source = resolve(source);
  } else if (fromTrial !== null) {
    request.from_trial = fromTrial;
  }
  if (hasInline) {
    request.params = options.params;
  } else if (paramsFile !== null) {
    request.params = readParamsFile(paramsFile);
  } else if (preset !== null) {
    request.preset = preset;
  }
  const output = text(options.output);
  if (output !== null) {
    // Resolve against the CLI's cwd; the service always receives an absolute path.
    request.output = resolve(output);
  }
  const group = text(options.group);
  if (group !== null) {
    request.group = group;
  }
  const as = text(options.as);
  if (as !== null) {
    request.created_by = as;
  }

  const result = await callServer(
    '/api/render',
    {
      method: 'POST',
      body: JSON.stringify(request),
      // `--source` probes synchronously before the draft is compiled.
    },
    60_000,
  );
  const parsed = renderResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a render response that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printRenderResult(parsed.data);
  }
  return 0;
}

/** `cancel <id>...` — one request per id, one merged answer. */
export async function cancelAction(input: CommandInvocation): Promise<number> {
  // A rest argument arrives as one array; keep accepting plain strings too.
  const ids = input.args
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value) => value !== '');
  if (ids.length === 0) {
    throw new AppError(
      'parameter_invalid',
      'At least one task id is required.',
      'Run `ffbeacon status` to list task ids, then `ffbeacon cancel <id>`.',
      { fields: [{ field: 'id', reason: 'required' }] },
    );
  }

  const tasks: CancelData['tasks'] = [];
  let warnings: Warning[] = [];
  for (const id of ids) {
    const result = await callServer(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
    const parsed = cancelDataSchema.safeParse(result.data);
    if (!parsed.success) {
      throw new AppError(
        'unknown',
        'The service returned a cancel response that does not match the contract.',
        'Check that the CLI and service come from the same build.',
        {},
      );
    }
    tasks.push(...parsed.data.tasks);
    warnings = [...warnings, ...result.warnings];
  }

  const data: CancelData = { tasks };
  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(data, warnings);
  } else {
    for (const task of data.tasks) {
      writeLine(`${task.id}  ${task.status}`);
    }
  }
  return 0;
}

/** `log <id> [--tail] [--cursor]` — merged ffmpeg log by byte cursor. */
export async function logAction(input: CommandInvocation): Promise<number> {
  const rawId = input.args[0];
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (id === '') {
    throw new AppError(
      'parameter_invalid',
      'A task id is required.',
      'Run `ffbeacon status` to list task ids, then `ffbeacon log <id>`.',
      { fields: [{ field: 'id', reason: 'required' }] },
    );
  }

  const search = new URLSearchParams();
  const tail = input.options.tail;
  if (typeof tail === 'number' && Number.isFinite(tail)) {
    search.set('tail', String(tail));
  }
  const cursor = text(input.options.cursor);
  if (cursor !== null) {
    search.set('cursor', cursor);
  }
  const query = search.toString();
  const path = `/api/tasks/${encodeURIComponent(id)}/log${query === '' ? '' : `?${query}`}`;
  const result = await callServer(path);
  const parsed = taskLogDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a log response that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    for (const line of parsed.data.lines) {
      writeLine(line);
    }
    writeLine(`cursor ${parsed.data.cursor}  eof ${parsed.data.eof ? 'yes' : 'no'}`);
  }
  return 0;
}

function readParamsFile(file: string): unknown {
  const path = resolve(file);
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(path);
  } catch {
    throw new AppError(
      'params_file_unreadable',
      'The params file could not be read.',
      'Check the path and that the file is readable, then retry.',
      { fields: [{ field: 'params_file', reason: 'unreadable' }] },
    );
  }
  if (!stats.isFile() || stats.size > PARAMS_FILE_LIMIT) {
    throw new AppError(
      'params_file_unreadable',
      'The params file is not a readable file of at most 1 MiB.',
      'Point --params-file at a JSON file smaller than 1 MiB.',
      { fields: [{ field: 'params_file', reason: 'invalid_file' }] },
    );
  }
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new AppError(
      'params_file_unreadable',
      'The params file could not be read.',
      'Check the path and that the file is readable, then retry.',
      { fields: [{ field: 'params_file', reason: 'unreadable' }] },
    );
  }
  // BOMs are common from Windows editors; the JSON parser rejects them.
  const normalized = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    return JSON.parse(normalized);
  } catch {
    throw new AppError(
      'params_file_invalid',
      'The params file does not contain valid JSON.',
      'Fix the JSON syntax, or validate it with `ffbeacon schema --command trial`.',
      { fields: [{ field: 'params_file', reason: 'invalid_json' }] },
    );
  }
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function printRenderResult(data: RenderResponse): void {
  writeLine(`id         ${data.id}`);
  writeLine(`status     ${data.status} (review it in the UI, then confirm or reject)`);
  writeLine(`media      ${data.media_id}`);
  writeLine(`group      ${data.group_id}`);
  writeLine(`params     ${data.params_hash} contract ${data.params_contract}`);
  writeLine(`output     ${data.output}`);
  writeLine(`derived    ${valueOrDash(data.derived_from)}`);
}

function printTrialResult(data: TrialResponse): void {
  writeLine(`media      ${data.media_id}`);
  writeLine(`group      ${data.group_id}`);
  for (const task of data.tasks) {
    const reuse = task.reused_from === null ? '' : `  reused from ${task.reused_from}`;
    writeLine(`${task.id}  ${task.status}${reuse}`);
  }
}

/** Public `/api/info?full=1` needs the token from the matching server.json. */
async function fetchInfo(location: ServerLocation): Promise<unknown> {
  const response = await fetch(`${location.url}${API_INFO_PATH}?full=1`, {
    headers: { Authorization: `Bearer ${location.token}` },
    signal: AbortSignal.timeout(3000),
  });
  return response.json();
}

function unauthorizedError(
  resolution: Extract<ServerResolution, { status: 'unauthorized' }>,
): ErrorInfo {
  const hint =
    resolution.source === 'env'
      ? 'FFBEACON_SERVER reached a live service, but no discovered server.json matches its boot_id and pid. Start that instance with `ffbeacon serve`, or point FFBEACON_SERVER at an instance whose server.json is discoverable.'
      : 'A service answered, but no discovered server.json matches its boot_id and pid, so the file is stale or belongs to another instance. Restart it with `ffbeacon serve` so server.json is rewritten.';
  return makeError('unauthorized', 'No FFBeacon token matches the running service.', hint, {
    url: resolution.url,
    source: resolution.source,
    data_dirs: resolution.dataDirs,
  });
}

function unreachableError(
  resolution: Extract<ServerResolution, { status: 'unreachable' }>,
  reason?: string,
): ErrorInfo {
  return makeError(
    'server_unreachable',
    'The FFBeacon service is not reachable.',
    'Start it with `ffbeacon serve`, or point FFBEACON_SERVER at a running instance.',
    {
      ...(resolution.url === null ? {} : { url: resolution.url }),
      candidates: resolution.candidates,
      ...(reason === undefined ? {} : { reason }),
    },
  );
}

function printInfoTable(info: InfoData): void {
  writeLine(`FFBeacon ${info.version}`);
  writeLine(
    `server    ${info.server.url}  pid ${info.server.pid}  up ${formatUptime(info.server.uptime)}`,
  );
  writeLine(
    `sqlite    seq ${info.seq}  drafts ${info.counts.drafts}  queued ${info.counts.queued}  running ${info.counts.running}  (WAL)`,
  );
  if (info.ffmpeg.path) {
    writeLine(`ffmpeg    ${info.ffmpeg.version ?? 'unknown version'}  ${info.ffmpeg.path}`);
    writeLine(`ffprobe   ${info.ffmpeg.ffprobe ?? 'missing'}`);
  } else {
    writeLine('ffmpeg    missing');
  }
  writeLine(`config    ${info.config.path}`);
  writeLine(`data      ${info.data_dir}`);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printProbeTable(data: ProbeData): void {
  const facts = data.facts;
  writeLine(`probe     ${data.media_id} (${data.cached ? 'cached' : 'fresh'})`);
  writeLine(`container ${valueOrDash(facts.container)}`);
  writeLine(`duration  ${formatDuration(facts.duration_ms)}`);
  writeLine(
    `video     ${valueOrDash(facts.video_codec)} ${dimensions(facts.width, facts.height)} ` +
      `display ${dimensions(facts.display_width, facts.display_height)} ` +
      `rot ${valueOrDash(facts.rotation)} ${valueOrDash(facts.pix_fmt)} ` +
      `${facts.bit_depth === null ? '-' : `${facts.bit_depth}-bit`}`,
  );
  writeLine(
    `motion    ${valueOrDash(facts.fps)} fps avg ${valueOrDash(facts.avg_fps)} ` +
      `VFR ${facts.vfr ? 'yes' : 'no'}  SAR ${valueOrDash(facts.sar)} DAR ${valueOrDash(facts.dar)}`,
  );
  const color = [facts.color.primaries, facts.color.transfer, facts.color.matrix, facts.color.range]
    .filter((part): part is string => part !== null)
    .join('/');
  writeLine(`hdr       ${facts.hdr ? 'yes' : 'no'}${color === '' ? '' : `  ${color}`}`);
  if (facts.audio.length === 0) {
    writeLine('audio     none');
  } else {
    const tracks = facts.audio
      .map((track, index) => {
        const channels = track.channels === null ? '?' : `${track.channels}ch`;
        const rate = track.sample_rate === null ? '?' : String(track.sample_rate);
        const language = track.language === null ? '' : ` ${track.language}`;
        return `${index + 1}: ${valueOrDash(track.codec)} ${channels} ${rate}${language}`;
      })
      .join('  ');
    writeLine(`audio     ${tracks}`);
  }
  writeLine(`subs      ${facts.subtitle_count}`);
  writeLine(`size      ${formatBytes(facts.size)}  bitrate ${formatBitrate(facts.bitrate)}`);
}

function printPresetsTable(data: PresetListData): void {
  if (data.presets.length === 0) {
    writeLine('no presets');
    return;
  }
  for (const preset of data.presets) {
    const kind = preset.builtin ? 'builtin' : 'custom ';
    writeLine(`${preset.name.padEnd(24)} ${kind} ${preset.description}`);
  }
}

function printStatusTable(data: TaskListData): void {
  writeLine(
    [
      'ID'.padEnd(24),
      'SEQ'.padStart(5),
      'KIND'.padEnd(6),
      'STATUS'.padEnd(9),
      'PROGRESS'.padStart(8),
      'SIZE'.padStart(9),
      'GROUP',
    ].join(' '),
  );
  for (const task of data.tasks) {
    writeLine(
      [
        task.id.padEnd(24),
        String(task.seq).padStart(5),
        task.kind.padEnd(6),
        task.status.padEnd(9),
        formatProgress(task).padStart(8),
        formatBytes(task.output_bytes).padStart(9),
        task.group_id ?? '-',
      ].join(' '),
    );
  }
  writeLine(
    `next_seq ${data.next_seq}  has_more ${data.has_more ? 'yes' : 'no'}  rows ${data.tasks.length}`,
  );
}

function printTaskDetail(detail: TaskDetail): void {
  const task: TaskSummary = detail.summary;
  writeLine(`id          ${task.id}`);
  writeLine(
    `task        ${task.kind} ${task.status} seq ${task.seq} ` +
      `terminal ${task.terminal ? 'yes' : 'no'} next ${valueOrDash(task.next_action)}`,
  );
  writeLine(`group       ${valueOrDash(task.group_id)}`);
  writeLine(`source      ${valueOrDash(detail.source_path)}`);
  writeLine(`output      ${valueOrDash(detail.output_path)}`);
  if (detail.media) {
    writeLine(`media       ${detail.media.media_id} ${detail.media.path}`);
  }
  writeLine(`created     ${task.created_at} by ${task.created_by}`);
  writeLine(
    `params      ${valueOrDash(detail.params_hash)} contract ${valueOrDash(detail.params_contract)}`,
  );
  if (detail.compiled) {
    writeLine(
      `compiled    ${valueOrDash(detail.compiled.encoder)} ` +
        `${valueOrDash(detail.compiled.quality_option)}=${valueOrDash(detail.compiled.quality_value)}`,
    );
  }
  if (detail.argv.length > 0) {
    writeLine('argv');
    for (const arg of detail.argv) {
      writeLine(`  ${arg}`);
    }
  }
  if (detail.metrics) {
    writeLine(
      `metrics     size ${formatBytes(detail.metrics.output_bytes)} ` +
        `ssim ${valueOrDash(detail.metrics.ssim)} psnr ${valueOrDash(detail.metrics.psnr)}`,
    );
  }
  for (const warning of detail.warnings) {
    logError(`warning: ${warning.code} ${warning.message}`);
  }
  if (detail.error) {
    logError(`error: ${detail.error.code} ${detail.error.message}`);
    if (detail.error.hint) {
      logError(`hint:  ${detail.error.hint}`);
    }
  }
}

function dimensions(width: number | null, height: number | null): string {
  if (width === null || height === null) {
    return '-';
  }
  return `${width}x${height}`;
}

function formatProgress(task: TaskSummary): string {
  if (task.status === 'done') {
    return '100%';
  }
  if (task.progress === null) {
    return '-';
  }
  return `${Math.round(Math.max(0, Math.min(1, task.progress)) * 100)}%`;
}

function formatDuration(ms: number | null): string {
  if (ms === null) {
    return '-';
  }
  return `${(ms / 1000).toFixed(3)}s`;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) {
    return '-';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unit]}`;
}

function formatBitrate(bits: number | null): string {
  if (bits === null) {
    return '-';
  }
  return `${Math.round(bits / 1000)} kbps`;
}

function valueOrDash(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === '' ? '-' : String(value);
}
