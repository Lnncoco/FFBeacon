import type { Database } from 'bun:sqlite';
import { accessSync, constants, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import {
  CONTAINER_EXTENSION,
  type ConfirmRequest,
  type ExpandedParams,
  type FfmpegInfo,
  type MediaFacts,
  PARAMS_CONTRACT,
  type ParamsInput,
  type RenderRequest,
  type RenderResponse,
  type ReviewTaskResult,
  type TaskBuild,
} from '@ffbeacon/contract';
import { type CapabilitySnapshot, compileTrial } from '@ffbeacon/ffmpeg';
import { currentBuild } from '../../infra/build';
import { AppError } from '../../infra/errors';
import { dataPaths } from '../../infra/paths';
import { withWriteTx } from '../db';
import { getMediaById, type MediaRow, mediaFactsOf } from '../repo/media';
import {
  confirmDraftTask,
  getTaskById,
  insertRenderTask,
  rejectDraftTask,
  type TaskRow,
} from '../repo/tasks';
import type { EventBus } from '../sse';
import { expandOrThrow, paramsHashFor } from './params';
import type { ProbeIo } from './probe';
import { resolveMedia } from './resolve-media';
import { publishTask } from './task-events';
import { resolvePreset } from './trial';

export interface RenderRuntime {
  dataDir: string;
  ffmpeg: FfmpegInfo;
  /** `output.default_dir`; when set, a draft without `output` lands here. */
  outputDir?: string | null;
  probeIo?: ProbeIo;
  events?: EventBus;
  /** Wakes the render queue after a confirmed draft was committed. */
  notify?: () => void;
  now?: () => number;
  /** Verified ffmpeg snapshot; null when doctor has not run for this build. */
  capabilities?: CapabilitySnapshot | null;
  /** The build compiling this draft; stored with the plan for postmortems. */
  build?: TaskBuild;
}

const MAX_OUTPUT_ATTEMPTS = 100;

/**
 * Creates a render `draft` (interface.md §5.3): paths and parameters are
 * validated and the command is compiled now, but nothing is queued until a
 * human confirms the draft.
 */
export async function createRenderDraft(
  db: Database,
  request: RenderRequest,
  runtime: RenderRuntime,
): Promise<RenderResponse> {
  const now = runtime.now ?? Date.now;
  const trial = request.from_trial ? loadTrialForRender(db, request.from_trial) : null;
  const media = trial
    ? requireMediaForTask(db, trial.row.media_id)
    : await resolveMedia(db, request, runtime);
  const facts = requireFacts(media);
  const params = trial
    ? expandTrialParams(trial.row, facts)
    : expandRequestParams(db, request, facts);
  const paramsHash = paramsHashFor(params);
  const sourcePath = media.path;
  const taskId = `t_${randomId(14)}`;

  const output = request.output
    ? resolveRequestedOutput(request.output)
    : defaultOutputPath(sourcePath, params.container, runtime.outputDir ?? null);
  assertOutputUsable(output, media, request.overwrite);

  const compiled = compileRender(media, facts, params, output, runtime, taskId);
  const groupId = request.group ?? trial?.row.group_id ?? `g_${randomId(12)}`;
  const createdAt = new Date(now()).toISOString();
  mkdirSync(dataPaths(runtime.dataDir).logsDir, { recursive: true });
  mkdirSync(dataPaths(runtime.dataDir).tmpDir, { recursive: true });

  const row = withWriteTx(db, (seq) =>
    insertRenderTask(db, seq, {
      id: taskId,
      group_id: groupId,
      media_id: media.id,
      source_path_snapshot: sourcePath,
      output_path: output,
      overwrite: request.overwrite,
      params_json: JSON.stringify(params),
      params_hash: paramsHash,
      params_contract: PARAMS_CONTRACT,
      compile_meta_json: compiled.metaJson,
      argv_json: JSON.stringify(compiled.argv),
      warnings_json: JSON.stringify(compiled.warnings),
      derived_from_task_id: trial?.row.id ?? null,
      derived_params_hash: trial?.row.params_hash ?? null,
      log_path: join(dataPaths(runtime.dataDir).logsDir, `${taskId}.log`),
      created_by: request.created_by,
      created_at: createdAt,
    }),
  );
  publishTask(runtime.events, row);

  return {
    id: taskId,
    status: 'draft',
    media_id: media.id,
    group_id: groupId,
    params_hash: paramsHash,
    params_contract: PARAMS_CONTRACT,
    output,
    derived_from: trial?.row.id ?? null,
    derived_params_hash: trial?.row.params_hash ?? null,
  };
}

/**
 * `draft -> queued` (interface.md §5.4). The reviewer echoes the hash and
 * contract; output and overwrite may be changed, and are revalidated against
 * the filesystem before the CAS.
 */
export function confirmRenderDraft(
  db: Database,
  id: string,
  request: ConfirmRequest,
  runtime: RenderRuntime,
): ReviewTaskResult {
  const now = runtime.now ?? Date.now;
  const row = getTaskById(db, id);
  if (!row) {
    throw notFound();
  }
  if (row.kind !== 'render') {
    throw stateConflict('Only a render draft can be confirmed.');
  }
  if (row.status !== 'draft') {
    throw stateConflict('The draft was already reviewed or canceled.');
  }
  if (row.params_hash !== request.params_hash || row.params_contract !== request.params_contract) {
    throw new AppError(
      'params_changed',
      'The parameters shown at review time no longer match the draft.',
      'Read the task again, review the current parameters, then confirm with the new hash.',
      {
        expected_hash: row.params_hash,
        expected_contract: row.params_contract,
      },
    );
  }

  const media = requireMediaForTask(db, row.media_id);
  const facts = requireFacts(media);
  const params = expandStoredParams(row, facts);
  if (paramsHashFor(params) !== row.params_hash) {
    throw new AppError(
      'params_changed',
      'The draft parameters no longer reproduce the hash they were created with.',
      'Create the render draft again with current parameters.',
      { expected_hash: row.params_hash },
    );
  }

  const output = request.output ? resolveRequestedOutput(request.output) : requireStoredOutput(row);
  const overwrite = request.overwrite ?? row.overwrite === 1;
  assertOutputUsable(output, media, overwrite);
  const compiled = compileRender(media, facts, params, output, runtime, id);

  const confirmed = confirmDraftTask(db, id, {
    params_hash: request.params_hash,
    params_contract: request.params_contract,
    output_path: output,
    overwrite,
    argv_json: JSON.stringify(compiled.argv),
    compile_meta_json: compiled.metaJson,
    nowIso: new Date(now()).toISOString(),
  });
  if (!confirmed) {
    const latest = getTaskById(db, id);
    if (!latest) {
      throw notFound();
    }
    throw stateConflict('The draft was reviewed or canceled by another request.');
  }
  publishTask(runtime.events, confirmed);
  runtime.notify?.();
  return { id: confirmed.id, status: 'queued' };
}

/** `draft -> rejected`; the note is the feedback the agent reads via `show`. */
export function rejectRenderDraft(
  db: Database,
  id: string,
  note: string,
  runtime: RenderRuntime,
): ReviewTaskResult {
  const now = runtime.now ?? Date.now;
  const row = getTaskById(db, id);
  if (!row) {
    throw notFound();
  }
  if (row.kind !== 'render' || row.status !== 'draft') {
    throw stateConflict('Only a pending render draft can be rejected.');
  }
  const rejected = rejectDraftTask(db, id, {
    note,
    nowIso: new Date(now()).toISOString(),
  });
  if (!rejected) {
    throw stateConflict('The draft was reviewed or canceled by another request.');
  }
  publishTask(runtime.events, rejected);
  return { id: rejected.id, status: 'rejected' };
}

function loadTrialForRender(db: Database, trialId: string): { row: TaskRow } {
  const row = getTaskById(db, trialId);
  if (!row) {
    throw new AppError(
      'not_found',
      'The requested trial does not exist.',
      'List tasks with `ffbeacon status --kind trial`, then derive the render again.',
      { reason: 'trial_not_found' },
    );
  }
  if (row.kind !== 'trial') {
    throw new AppError(
      'state_conflict',
      'Only a trial can seed a render draft.',
      'Pass the id of a done trial, or create the draft from media or source.',
      { reason: 'not_a_trial' },
    );
  }
  if (row.status !== 'done') {
    throw new AppError(
      'state_conflict',
      'The trial is not done yet.',
      'Wait for the trial to finish, or create the render draft from media or source.',
      { reason: 'trial_not_done', status: row.status },
    );
  }
  return { row };
}

function requireMediaForTask(db: Database, mediaId: string | null): MediaRow {
  const media = mediaId ? getMediaById(db, mediaId) : null;
  if (!media) {
    throw new AppError(
      'state_conflict',
      'The media this task was built from is no longer stored.',
      'Probe the source again, then create the task again.',
      { reason: 'media_missing' },
    );
  }
  return media;
}

function requireFacts(media: MediaRow): MediaFacts {
  const facts = mediaFactsOf(media);
  if (!facts) {
    throw new AppError(
      'input_unreadable',
      'The media row has no usable facts.',
      'Probe the source again, then create the render draft.',
      { reason: 'media_facts_missing' },
    );
  }
  return facts;
}

function expandRequestParams(
  db: Database,
  request: RenderRequest,
  facts: MediaFacts,
): ExpandedParams {
  let input: unknown;
  if (request.preset !== undefined) {
    input = resolvePreset(db, request.preset).params;
  } else {
    input = request.params as ParamsInput;
  }
  return expandOrThrow(input, { duration_ms: facts.duration_ms, facts });
}

function expandTrialParams(row: TaskRow, facts: MediaFacts): ExpandedParams {
  const stored = parseObject(row.params_json);
  if (!stored) {
    throw new AppError(
      'state_conflict',
      'The trial does not carry readable parameters.',
      'Create the render draft from media or source instead.',
      { reason: 'trial_params_missing' },
    );
  }
  return expandOrThrow(stored, { duration_ms: facts.duration_ms, facts });
}

function expandStoredParams(row: TaskRow, facts: MediaFacts): ExpandedParams {
  const stored = parseObject(row.params_json);
  if (!stored) {
    throw new AppError(
      'state_conflict',
      'The draft does not carry readable parameters.',
      'Create the render draft again.',
      { reason: 'draft_params_missing' },
    );
  }
  return expandOrThrow(stored, { duration_ms: facts.duration_ms, facts });
}

function parseObject(text: string | null): Record<string, unknown> | null {
  if (!text) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function compileRender(
  media: MediaRow,
  facts: MediaFacts,
  params: ExpandedParams,
  outputPath: string,
  runtime: RenderRuntime,
  taskId: string,
): { argv: string[]; metaJson: string; warnings: unknown[] } {
  const ffmpegPath = runtime.ffmpeg.path;
  if (ffmpegPath === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffmpeg was not found, so the render cannot be compiled.',
      'Install ffmpeg, put it under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }
  const compiled = compileTrial({
    facts,
    params,
    sourcePath: media.path,
    outputPath,
    ffmpegPath,
    ffmpegVersion: runtime.ffmpeg.version,
    capabilities: runtime.capabilities ?? null,
    passlogBase: join(dataPaths(runtime.dataDir).tmpDir, taskId),
  });
  if (!compiled.ok) {
    throw new AppError(
      compiled.error.code,
      compiled.error.message,
      compiled.error.hint,
      compiled.error.details,
    );
  }
  return {
    argv: compiled.argv,
    metaJson: JSON.stringify({
      compiled: compiled.compiled,
      compiler_version: compiled.compiled.compiler_version,
      ffmpeg_path: compiled.compiled.ffmpeg_path,
      ffmpeg_version: compiled.compiled.ffmpeg_version,
      capability_digest: compiled.compiled.capability_digest,
      duration_ms: compiled.duration_ms,
      warnings: compiled.warnings,
      build: runtime.build ?? currentBuild(),
    }),
    warnings: compiled.warnings,
  };
}

function resolveRequestedOutput(raw: string): string {
  if (!isAbsolute(raw)) {
    throw new AppError(
      'parameter_invalid',
      'The output path must be absolute.',
      'Pass an absolute path such as D:\\videos\\a-web.mp4; the CLI resolves relative paths before sending.',
      { fields: [{ field: 'output', reason: 'not_absolute' }] },
    );
  }
  return resolve(raw);
}

function requireStoredOutput(row: TaskRow): string {
  if (!row.output_path) {
    throw new AppError(
      'state_conflict',
      'The draft does not carry an output path.',
      'Create the render draft again.',
      { reason: 'draft_output_missing' },
    );
  }
  return row.output_path;
}

function defaultOutputPath(
  sourcePath: string,
  container: string,
  outputDir: string | null,
): string {
  const parsed = parse(sourcePath);
  const extension =
    CONTAINER_EXTENSION[container as keyof typeof CONTAINER_EXTENSION] ??
    (parsed.ext.replace(/^\./, '') || 'mp4');
  const stem = parsed.name === '' ? 'output' : parsed.name;
  const dir = outputDir ?? parsed.dir;
  let candidate = join(dir, `${stem}.ffbeacon.${extension}`);
  for (let attempt = 2; existsSync(candidate); attempt += 1) {
    if (attempt > MAX_OUTPUT_ATTEMPTS) {
      throw new AppError(
        'output_exists',
        'No unused output name could be found in the output directory.',
        'Pass an explicit --output path, or remove old deliverables.',
        { reason: 'name_exhausted' },
      );
    }
    candidate = join(dir, `${stem}.ffbeacon-${attempt}.${extension}`);
  }
  return candidate;
}

/**
 * interface.md §5.3: the output may never be a source path; an existing file
 * is only replaced with `overwrite`; the parent directory must be writable.
 */
function assertOutputUsable(output: string, media: MediaRow, overwrite: boolean): void {
  if (samePath(output, media.path) || samePath(output, media.real_path)) {
    throw new AppError(
      'output_is_input',
      'The output path is the source file.',
      'Choose another output name; FFBeacon refuses to encode a file onto itself.',
      { reason: 'output_equals_source' },
    );
  }

  let exists = false;
  try {
    const stats = statSync(output);
    if (stats.isDirectory()) {
      throw new AppError(
        'output_not_writable',
        'The output path is a directory.',
        'Pass a file path, not a directory.',
        { reason: 'output_is_directory' },
      );
    }
    exists = true;
    if (!overwrite) {
      throw new AppError(
        'output_exists',
        'The output file already exists.',
        'Pass --overwrite to replace it, or use the suggested path.',
        {
          suggested_output: availableSibling(output),
        },
      );
    }
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw new AppError(
        'output_not_writable',
        'The output path could not be inspected.',
        'Check the path and its permissions, then retry.',
        { reason: 'output_stat_failed' },
      );
    }
  }

  const dir = dirname(output);
  try {
    const stats = statSync(dir);
    if (!stats.isDirectory()) {
      throw new AppError(
        'output_not_writable',
        'The output directory is not a directory.',
        'Choose a writable directory.',
        { reason: 'parent_not_directory' },
      );
    }
    accessSync(dir, constants.W_OK);
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError(
      'output_not_writable',
      'The output directory does not exist or is not writable.',
      'Create the directory first, or choose one you can write to.',
      { reason: 'parent_not_writable' },
    );
  }

  if (exists) {
    try {
      accessSync(output, constants.W_OK);
    } catch {
      throw new AppError(
        'output_not_writable',
        'The existing output file is not writable.',
        'Remove the read-only flag, or choose another output path.',
        { reason: 'output_read_only' },
      );
    }
  }
}

function availableSibling(output: string): string | null {
  const parsed = parse(output);
  for (let attempt = 2; attempt <= MAX_OUTPUT_ATTEMPTS; attempt += 1) {
    const candidate = join(parsed.dir, `${parsed.name}-${attempt}${parsed.ext}`);
    if (!existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function samePath(left: string, right: string): boolean {
  return canonicalPath(left) === canonicalPath(right);
}

function canonicalPath(path: string): string {
  let value = resolve(path);
  try {
    value = realpathSync(value);
  } catch {
    // The output normally does not exist yet; its resolved form is enough.
  }
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function notFound(): AppError {
  return new AppError(
    'not_found',
    'The requested task does not exist.',
    'Run `ffbeacon status` to list task ids.',
    { reason: 'task_not_found' },
  );
}

function stateConflict(message: string): AppError {
  return new AppError(
    'state_conflict',
    message,
    'Read the task with `ffbeacon show <id>` to see its current state.',
    { reason: 'state_conflict' },
  );
}

function randomId(length: number): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, length);
}
