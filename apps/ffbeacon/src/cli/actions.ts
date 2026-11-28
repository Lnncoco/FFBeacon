import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  API_DOCTOR_PATH,
  API_INFO_PATH,
  API_INSPECT_PATH,
  API_PRESETS_PATH,
  API_RAW_PATH,
  API_SETTINGS_PATH,
  API_SUGGEST_PATH,
  buildSchemaData,
  type CancelData,
  cancelDataSchema,
  type DoctorData,
  doctorDataSchema,
  type ErrorInfo,
  genericEnvelopeSchema,
  type InfoData,
  type InspectData,
  infoDataSchema,
  inspectDataSchema,
  makeError,
  type PresetListData,
  type ProbeData,
  presetListDataSchema,
  probeDataSchema,
  type RawData,
  type RenderResponse,
  rawDataSchema,
  renderResponseSchema,
  type SettingsView,
  type SuggestData,
  settingsViewSchema,
  suggestDataSchema,
  type TaskBuild,
  type TaskDetail,
  type TaskListData,
  type TaskSummary,
  type TrialResponse,
  taskDetailSchema,
  taskListDataSchema,
  taskLogDataSchema,
  trialResponseSchema,
  type VerifyData,
  verifyDataSchema,
  type WaitData,
  type Warning,
} from '@ffbeacon/contract';
import { AppError } from '../server/errors';
import { dataPaths, resolveDataDir, resolveExecutableDir } from '../server/paths';
import { runServe } from '../server/serve';
import {
  exitCodeForError,
  formatUptime,
  isJsonOutput,
  logError,
  writeJsonEnvelope,
  writeJsonError,
  writeLine,
} from '../stdio';
import { resolveServer, type ServerLocation, type ServerResolution } from './client';
import { callServer } from './request';
import { waitForTasks } from './wait';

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

/** `doctor [--refresh]` — verified encoder/filter capabilities for this ffmpeg. */
export async function doctorAction(input: CommandInvocation): Promise<number> {
  const refresh = input.options.refresh === true;
  const path = refresh ? `${API_DOCTOR_PATH}?refresh=1` : API_DOCTOR_PATH;
  const result = await callServer(path, {}, 300_000);
  const parsed = doctorDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned doctor data that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printDoctor(parsed.data);
  }
  return 0;
}

const GUIDE_SECTIONS = [
  'codecs',
  'quality',
  'speed',
  'containers',
  'hdr',
  'audio',
  'subtitles',
  'troubleshooting',
] as const;

/**
 * `guide [--section <name>...]` — embedded ffmpeg mechanics, generated from
 * docs/ffmpeg.md by scripts/generate-guide.ts (plan.md M3 #4: same source).
 */
export async function guideAction(input: CommandInvocation): Promise<number> {
  const raw = input.options.section;
  const requested = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map((item) =>
    typeof item === 'string' ? item : '',
  );
  const unknown = requested.filter((item) => !GUIDE_SECTIONS.includes(item as never));
  if (unknown.length > 0) {
    return fail(
      makeError(
        'parameter_invalid',
        'The requested guide section does not exist.',
        `Available sections: ${GUIDE_SECTIONS.join(', ')}.`,
        { fields: unknown.map((item) => ({ field: 'section', reason: item })) },
      ),
      isJsonOutput(input.json),
    );
  }
  const chosen = requested.length > 0 ? requested : [...GUIDE_SECTIONS];
  const contents: Record<string, string> = {};
  for (const section of chosen) {
    contents[section] = readGuideSection(section);
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope({ sections: contents });
  } else {
    for (const section of chosen) {
      writeLine(contents[section]!.trimEnd());
      if (section !== chosen[chosen.length - 1]) {
        writeLine('');
      }
    }
  }
  return 0;
}

function readGuideSection(section: string): string {
  // Same candidate pattern as the web root: the compiled exe serves assets
  // from `<virtual-root>/embed`, dev reads `apps/ffbeacon/embed` next to src.
  const candidates = [
    join(import.meta.dir, 'embed', 'guide'),
    join(import.meta.dir, '..', '..', 'embed', 'guide'),
  ];
  for (const root of candidates) {
    const file = join(root, `${section}.md`);
    if (existsSync(file)) {
      return readFileSync(file, 'utf8');
    }
  }
  throw new AppError(
    'not_found',
    'The embedded guide is missing from this build.',
    'Run `bun run build:web` (dev) or rebuild the executable to embed the guide files.',
    { reason: 'guide_missing' },
  );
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

/** `config [path|get]` — where config.json lives, or the safe settings view. */
export async function configAction(input: CommandInvocation): Promise<number> {
  const action = text(input.args[0]) ?? 'get';
  if (action === 'path') {
    writeLine(localConfigPath());
    return 0;
  }

  const result = await callServer(API_SETTINGS_PATH);
  const parsed = settingsViewSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned settings that do not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printSettingsTable(parsed.data);
    for (const warning of result.warnings) {
      logError(`warning: ${warning.message}`);
    }
    for (const warning of parsed.data.warnings) {
      logError(`config warning: ${warning.message}`);
    }
  }
  return 0;
}

/** Same data-dir resolution as `serve`; `path` works without a running service. */
function localConfigPath(): string {
  const appModuleDir = join(import.meta.dir, '..', '..');
  const execDir = resolveExecutableDir(process.execPath, appModuleDir);
  const dataDir = resolveDataDir({
    portable: false,
    platform: process.platform,
    env: process.env,
    home: homedir(),
    execDir,
  });
  return dataPaths(dataDir).configFile;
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

/** `inspect <path> [--section <name>...] [--refresh]` — raw ffprobe view; no database writes. */
export async function inspectAction(input: CommandInvocation): Promise<number> {
  const rawPath = input.args[0];
  const supplied = typeof rawPath === 'string' ? rawPath : '';
  const path = supplied.trim() === '' ? '' : resolve(supplied);
  const rawSections = input.options.section;
  const sections = Array.isArray(rawSections)
    ? rawSections.filter((item): item is string => typeof item === 'string')
    : typeof rawSections === 'string'
      ? [rawSections]
      : [];

  const query = new URLSearchParams({ path });
  for (const section of sections) {
    query.append('section', section);
  }
  if (input.options.refresh === true) {
    query.set('refresh', '1');
  }
  const result = await callServer(`${API_INSPECT_PATH}?${query.toString()}`, {}, 60_000);
  const parsed = inspectDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned inspect data that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printInspect(parsed.data);
  }
  return 0;
}

function printInspect(data: InspectData): void {
  writeLine(`inspect    ${data.path}`);
  for (const [section, payload] of Object.entries(data.sections)) {
    writeLine('');
    writeLine(`== ${section} ==`);
    writeLine(JSON.stringify(payload, null, 2));
  }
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

/** `suggest (--media <id> | --source <path>) [--target-size-mb <n>] [--preset <name>]` — read-only candidates. */
export async function suggestAction(input: CommandInvocation): Promise<number> {
  const options = input.options;
  const media = text(options.media);
  const source = text(options.source);
  const fields: Array<{ field: string; reason: string }> = [];
  if ((media === null) === (source === null)) {
    fields.push({ field: 'media', reason: 'exactly one of media or source is required' });
  }
  if (fields.length > 0) {
    throw new AppError(
      'parameter_invalid',
      'The suggest arguments are not valid.',
      'Pass --media <id> or --source <path>; see `schema --command suggest`.',
      { fields },
    );
  }

  const request: Record<string, unknown> = {};
  if (media !== null) {
    request.media_id = media;
  } else {
    // Resolve against the CLI's cwd; the service always receives an absolute path.
    request.source = resolve(source as string);
  }
  if (typeof options.targetSizeMb === 'number' && Number.isFinite(options.targetSizeMb)) {
    request.target_size_mb = options.targetSizeMb;
  }
  const preset = text(options.preset);
  if (preset !== null) {
    request.preset = preset;
  }

  // `--source` probes synchronously like trial, so give it the same budget.
  const result = await callServer(
    API_SUGGEST_PATH,
    { method: 'POST', body: JSON.stringify(request) },
    60_000,
  );
  const parsed = suggestDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned suggest data that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printSuggest(parsed.data);
  }
  return 0;
}

function printSuggest(data: SuggestData): void {
  writeLine(`suggest    ${data.media_id}  estimates only (v${data.suggest_version})`);
  if (data.target_size_mb !== null) {
    writeLine(`target     ${data.target_size_mb} MB (two-pass)`);
  }
  for (const tier of data.tiers) {
    const video = tier.params.video;
    const quality = video.quality === null ? '-' : String(video.quality);
    const bitrate = video.bitrate === null ? '-' : formatBitrate(video.bitrate);
    writeLine('');
    writeLine(
      `${tier.tier.padEnd(9)} quality ${quality.padEnd(4)} bitrate ${bitrate.padEnd(9)} speed ${video.speed}`,
    );
    writeLine(
      `  size ${tier.estimated_output_mb === null ? '-' : `${tier.estimated_output_mb} MB`}  time ${
        tier.estimated_seconds === null ? '-' : `${tier.estimated_seconds}s`
      }  (estimates)`,
    );
    writeLine(`  ${tier.reason}`);
  }
}

const PARAMS_FILE_LIMIT = 1024 * 1024;

/**
 * `trial` — one of `--media`/`--source` and exactly one parameter source:
 * `--params`/`--params-file`/`--preset`, or `--auto` (suggest tiers). The
 * service owns expansion, hashing and queueing; the CLI only resolves paths
 * against its own cwd.
 */
export async function trialAction(input: CommandInvocation): Promise<number> {
  const options = input.options;
  const media = text(options.media);
  const source = text(options.source);
  const preset = text(options.preset);
  const paramsFile = text(options.paramsFile);
  const hasInline = options.params !== undefined;
  const auto = options.auto === true;

  const fields: Array<{ field: string; reason: string }> = [];
  if ((media === null) === (source === null)) {
    fields.push({ field: 'media', reason: 'exactly one of media or source is required' });
  }
  const paramSources = [hasInline, paramsFile !== null, preset !== null].filter(Boolean).length;
  if (auto) {
    if (paramSources > 0) {
      fields.push({
        field: 'auto',
        reason: 'auto cannot be combined with params, params_file or preset',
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
      'The trial arguments are not valid.',
      'Pass --media <id> or --source <path>, and exactly one of --params, --params-file, --preset, --auto.',
      { fields },
    );
  }

  const request: Record<string, unknown> = {
    dedupe: options.dedupe !== false,
    metrics: options.metrics === true,
  };
  if (media !== null) {
    request.media_id = media;
  } else if (source !== null) {
    // Resolve against the CLI's cwd; the service always receives an absolute path.
    request.source = resolve(source);
  }
  if (auto) {
    request.auto = true;
  } else if (hasInline) {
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

/** `wait <id>... [--timeout] [--interval]` — poll until terminal, draft or timeout. */
export async function waitAction(input: CommandInvocation): Promise<number> {
  const ids = [
    ...new Set(
      input.args
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .filter((value) => value !== ''),
    ),
  ];
  if (ids.length === 0) {
    throw new AppError(
      'parameter_invalid',
      'At least one task id is required.',
      'Run `ffbeacon status` to list task ids, then `ffbeacon wait <id>`.',
      { fields: [{ field: 'id', reason: 'required' }] },
    );
  }
  const timeoutSeconds = integerOption(input.options.timeout, 300, 0);
  const intervalSeconds = integerOption(input.options.interval, 1, 1);

  const data = await waitForTasks(
    ids,
    { timeoutMs: timeoutSeconds * 1000, intervalMs: intervalSeconds * 1000 },
    { fetchTask: fetchTaskSummary },
  );

  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(data);
  } else {
    printWait(data);
  }
  return data.timed_out ? 4 : 0;
}

/** `verify <id>` — read-only output checks; exit 1 when a check fails. */
export async function verifyAction(input: CommandInvocation): Promise<number> {
  const rawId = input.args[0];
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (id === '') {
    throw new AppError(
      'parameter_invalid',
      'A task id is required.',
      'Run `ffbeacon status` to list task ids, then `ffbeacon verify <id>`.',
      { fields: [{ field: 'id', reason: 'required' }] },
    );
  }
  const result = await callServer(`/api/tasks/${encodeURIComponent(id)}/verify`);
  const parsed = verifyDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a verify response that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }
  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printVerify(parsed.data);
  }
  return parsed.data.passed ? 0 : 1;
}

/** `raw -- ...` / `raw --argv '[...]'` / `raw --from-task <id>` — diagnostic passthrough. */
export async function rawAction(input: CommandInvocation): Promise<number> {
  const tokens = input.args
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter((value): value is string => typeof value === 'string');
  const fromTask = text(input.options.fromTask);
  const argvJson = input.options.argv;
  const hasTokens = tokens.length > 0;
  const hasArgvJson = argvJson !== undefined;

  if ([hasTokens, hasArgvJson, fromTask !== null].filter(Boolean).length !== 1) {
    throw new AppError(
      'parameter_invalid',
      'Pass exactly one of `-- <tokens>`, --argv or --from-task.',
      'Example: `ffbeacon raw --from-task t_1a2b --dry-run`.',
      { fields: [{ field: 'argv', reason: 'exactly_one_source' }] },
    );
  }

  let argv: string[] | undefined;
  if (hasArgvJson) {
    const parsed = parseArgvJson(argvJson);
    if (parsed === null) {
      throw new AppError(
        'parameter_invalid',
        '--argv must be a JSON array of strings.',
        'Pass the same tokens you would put after `--`, as a JSON array.',
        { fields: [{ field: 'argv', reason: 'invalid_json_array' }] },
      );
    }
    argv = parsed;
  } else if (hasTokens) {
    argv = tokens;
  }

  const ffmpeg = text(input.options.ffmpeg);
  const timeout = integerOption(input.options.timeout, 600, 1);
  const tool = text(input.options.tool);

  const body: Record<string, unknown> = {
    dry_run: input.options.dryRun === true,
    timeout,
  };
  if (argv !== undefined) {
    body.argv = argv;
  }
  if (fromTask !== null) {
    body.from_task = fromTask;
  }
  if (tool !== null) {
    body.tool = tool;
  }
  if (ffmpeg !== null) {
    body.ffmpeg = resolve(ffmpeg);
  }

  const result = await callServer(
    API_RAW_PATH,
    { method: 'POST', body: JSON.stringify(body) },
    Math.max(30_000, (timeout + 30) * 1000),
  );
  const parsed = rawDataSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new AppError(
      'unknown',
      'The service returned a raw response that does not match the contract.',
      'Check that the CLI and service come from the same build.',
      {},
    );
  }
  if (isJsonOutput(input.json)) {
    writeJsonEnvelope(parsed.data, result.warnings);
  } else {
    printRaw(parsed.data);
  }
  // A non-zero tool exit is data; the command itself succeeded.
  return 0;
}

async function fetchTaskSummary(id: string): Promise<TaskSummary> {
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
  return parsed.data.summary;
}

function integerOption(value: unknown, fallback: number, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.trunc(value));
}

function parseArgvJson(value: unknown): string[] | null {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return null;
  }
  return parsed.every((item): item is string => typeof item === 'string') ? parsed : null;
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
  writeLine(`FFBeacon ${info.version}${info.commit ? ` (${info.commit.slice(0, 7)})` : ''}`);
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

function printSettingsTable(data: SettingsView): void {
  writeLine(`config    ${data.path}`);
  writeLine(`ffmpeg    ${valueOrDash(data.ffmpeg.path)}`);
  writeLine(`ffprobe   ${valueOrDash(data.ffmpeg.ffprobe_path)}`);
  writeLine(
    `queue     trial ${data.execution.trial_concurrency}  render ${data.execution.render_concurrency}`,
  );
  writeLine(`temp      max ${formatBytes(data.execution.max_temp_bytes)}`);
  writeLine(`output    ${valueOrDash(data.output.default_dir)}`);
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

function printDoctor(data: DoctorData): void {
  writeLine(`ffmpeg    ${data.ffmpeg.path}`);
  writeLine(`version   ${valueOrDash(data.ffmpeg.version)}  os ${data.os}`);
  writeLine(`digest    ${data.capability_digest}`);
  writeLine(
    `verified  ${data.verified_at}${data.cached ? ' (cached)' : ''}  expires ${data.expires_at}`,
  );
  writeLine(`hwaccels  ${data.hwaccels.length === 0 ? '-' : data.hwaccels.join(', ')}`);
  writeLine(
    [
      'ENCODER'.padEnd(16),
      'CODEC'.padEnd(5),
      'HW'.padEnd(12),
      'STATUS'.padEnd(10),
      'QUALITY'.padEnd(20),
      'DETAIL',
    ].join(' '),
  );
  for (const row of data.encoders) {
    const status = row.verified ? 'ok' : row.present ? 'failed' : 'absent';
    const quality = `${row.quality_option} ${row.quality_range.min}-${row.quality_range.max}`;
    writeLine(
      [
        row.name.padEnd(16),
        row.codec.padEnd(5),
        row.hwaccel.padEnd(12),
        status.padEnd(10),
        quality.padEnd(20),
        row.error ?? '',
      ].join(' '),
    );
  }
  writeLine(
    `filters   ${data.filters.map((row) => `${row.name} ${row.present ? 'ok' : 'missing'}`).join(', ')}`,
  );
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

function printWait(data: WaitData): void {
  for (const task of data.tasks) {
    const where =
      task.terminal || task.phase === null
        ? ''
        : ` ${task.phase}${task.progress === null ? '' : ` ${task.progress.toFixed(1)}%`}`;
    writeLine(`${task.id}  ${task.status}${where}`);
  }
  if (data.pending_review) {
    logError('draft needs review; confirm or reject it in the FFBeacon UI.');
  } else if (data.timed_out) {
    logError(`timed out after ${data.waited_ms} ms; tasks are still active.`);
  }
}

function printVerify(data: VerifyData): void {
  writeLine(`task       ${data.task_id}`);
  writeLine(`output     ${data.output_path}`);
  writeLine(`size       ${formatBytes(data.file_bytes)}  source ${formatBytes(data.source_bytes)}`);
  for (const check of data.checks) {
    const mark =
      check.severity === 'pass'
        ? 'ok'
        : check.severity === 'warn'
          ? 'WARN'
          : check.severity === 'fail'
            ? 'FAIL'
            : '-';
    writeLine(
      `${mark.padEnd(5)} ${check.name.padEnd(13)} expected ${valueOrDash(check.expected)}  actual ${valueOrDash(check.actual)}`,
    );
  }
  writeLine(data.passed ? 'passed     yes' : 'passed     no');
}

function printRaw(data: RawData): void {
  writeLine(`raw_id     ${data.raw_id}`);
  writeLine(`tool       ${data.tool}${data.from_task === null ? '' : `  from ${data.from_task}`}`);
  if (data.dry_run) {
    writeLine('dry_run    yes');
  } else {
    writeLine(
      `exit       ${valueOrDash(data.exit_code)}${data.timed_out ? ' (timed out)' : ''}  ${data.duration_ms ?? 0} ms`,
    );
    writeLine(`log        ${valueOrDash(data.log_path)}`);
  }
  writeLine(`argv       ${JSON.stringify(data.argv)}`);
  if (data.stderr_tail !== '') {
    logError(data.stderr_tail);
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
  if (detail.build.created || detail.build.runner) {
    writeLine(
      `build       created ${describeBuild(detail.build.created)}  ran ${describeBuild(detail.build.runner)}`,
    );
    if (createdAndRanDiffer(detail.build.created, detail.build.runner)) {
      logError(
        'warning: this task was compiled by a different build than the one that ran it; compare both before trusting the error.',
      );
    }
  }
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

function describeBuild(build: TaskBuild | null): string {
  if (!build) {
    return '-';
  }
  const commit = build.commit ? `+${build.commit.slice(0, 7)}` : '';
  const boot = build.boot_id ? ` boot ${build.boot_id.slice(0, 8)}` : '';
  return `${build.version}${commit}${boot}`;
}

function createdAndRanDiffer(created: TaskBuild | null, runner: TaskBuild | null): boolean {
  return (
    created !== null &&
    runner !== null &&
    (created.version !== runner.version || created.commit !== runner.commit)
  );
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
