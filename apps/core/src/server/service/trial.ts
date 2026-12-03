import type { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONTAINER_EXTENSION,
  type Config,
  type ExpandedParams,
  type FfmpegInfo,
  PARAMS_CONTRACT,
  type ParamsInput,
  SUGGEST_VERSION,
  type TaskBuild,
  type TrialPreviewData,
  type TrialPreviewItem,
  type TrialRequest,
  type TrialResponse,
  type TrialTaskResult,
  taskStatusSchema,
} from '@ffbeacon/contract';
import { type CapabilitySnapshot, compileTrial } from '@ffbeacon/ffmpeg';
import { currentBuild } from '../../infra/build';
import { AppError } from '../../infra/errors';
import { dataPaths } from '../../infra/paths';
import { bumpSeq, withWriteTx } from '../db';
import { mediaFactsOf } from '../repo/media';
import { getPresetByName } from '../repo/presets';
import {
  findReusableTrial,
  insertTrialTask,
  queuedTrialReserveBytes,
  type TaskRow,
} from '../repo/tasks';
import type { EventBus } from '../sse';
import { measureContextOf } from './metrics';
import { expandOrThrow, paramsHashFor } from './params';
import type { ProbeIo } from './probe';
import { resolveMedia } from './resolve-media';
import { suggestTiers } from './suggest';
import { publishTask } from './task-events';
import { trialTempUsage } from './tmp';

export interface TrialRuntime {
  dataDir: string;
  ffmpeg: FfmpegInfo;
  execution: Config['execution'];
  probeIo?: ProbeIo;
  events?: EventBus;
  /** Wakes the scheduler after a queued row was committed. */
  notify?: () => void;
  now?: () => number;
  /** Test seam: overrides the free-space probe. */
  freeBytes?: number;
  /** Verified ffmpeg snapshot; null when doctor has not run for this build. */
  capabilities?: CapabilitySnapshot | null;
  /** The build compiling this task; stored with the plan for postmortems. */
  build?: TaskBuild;
}

export function trialOutputPath(dataDir: string, taskId: string, container: string): string {
  const extension = CONTAINER_EXTENSION[container as keyof typeof CONTAINER_EXTENSION] ?? 'mp4';
  return join(dataPaths(dataDir).tmpDir, 'trials', `${taskId}.${extension}`);
}

export function trialLogPath(dataDir: string, taskId: string): string {
  return join(dataPaths(dataDir).logsDir, `${taskId}.log`);
}

export function ensureTrialDirs(dataDir: string): void {
  mkdirSync(join(dataPaths(dataDir).tmpDir, 'trials'), { recursive: true });
  mkdirSync(dataPaths(dataDir).logsDir, { recursive: true });
}

/**
 * Temporary-space guard (interface.md §4.4): the next trial may use at most
 * `min(execution.max_temp_bytes, 10% of free space)` on top of what is already
 * in `data/tmp` plus what queued trials will still write. The estimate is the
 * source size, which is a conservative upper bound for a compression-oriented
 * trial.
 */
export function ensureTrialCapacity(
  dataDir: string,
  estimateBytes: number,
  reservedBytes: number,
  maxTempBytes: number,
  freeBytesOverride?: number,
): void {
  const { used_bytes: used, limit_bytes: limit } = trialTempUsage(
    dataDir,
    maxTempBytes,
    freeBytesOverride,
  );
  if (used + reservedBytes + estimateBytes > limit) {
    throw new AppError(
      'disk_full',
      'Not enough temporary space for another trial.',
      'Use the cleanup action in the queue, remove old trials, or raise execution.max_temp_bytes in config.json.',
      {
        used_bytes: used,
        reserved_bytes: reservedBytes,
        estimated_bytes: estimateBytes,
        limit_bytes: limit,
      },
    );
  }
}

interface TrialPlan {
  taskId: string;
  resultIndex: number;
  params: ExpandedParams;
  paramsHash: string;
  argv: string[];
  compiledJson: string;
  warningsJson: string;
  outputPath: string;
  logPath: string;
}

/**
 * Creates one or more trial rows for one media. Validation, dedupe and
 * compilation all happen before the first insert, so a bad item in a batch
 * cannot leave half a group behind.
 */
export async function createTrials(
  db: Database,
  request: TrialRequest,
  runtime: TrialRuntime,
): Promise<TrialResponse> {
  const now = runtime.now ?? Date.now;
  const media = await resolveMedia(db, request, runtime);
  const facts = mediaFactsOf(media);
  if (!facts) {
    throw new AppError(
      'input_unreadable',
      'The media row has no usable facts.',
      'Probe the source again, then create the trial.',
      { reason: 'media_facts_missing' },
    );
  }

  const ffmpegPath = runtime.ffmpeg.path;
  if (ffmpegPath === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffmpeg was not found, so the trial cannot run.',
      'Install ffmpeg, put it under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }

  const preset = request.preset !== undefined ? resolvePreset(db, request.preset) : null;
  // `--auto` (docs/spec.md §3.4): the suggest tiers become one trial each.
  // The tier params are already expanded, and the suggestion version joins the
  // dedupe key (plan.md M3 #2) so an algorithm change cannot silently reuse
  // rows suggested by an older generation.
  let autoVersion: number | null = null;
  let expandedParams: ExpandedParams[];
  if (request.auto) {
    const suggestions = await suggestTiers(
      db,
      { media_id: media.id },
      { ffmpeg: runtime.ffmpeg, capabilities: runtime.capabilities ?? null },
    );
    autoVersion = SUGGEST_VERSION;
    expandedParams = suggestions.tiers.map((tier) => tier.params);
  } else {
    const paramsInputs: unknown[] = preset
      ? [preset.params]
      : Array.isArray(request.params)
        ? request.params
        : [request.params];
    expandedParams = paramsInputs.map((input) =>
      expandOrThrow(input, { duration_ms: facts.duration_ms, facts }),
    );
  }

  const groupId = request.group ?? `g_${randomId(12)}`;
  const createdAt = new Date(now()).toISOString();
  ensureTrialDirs(runtime.dataDir);

  const results: TrialTaskResult[] = [];
  const plans: TrialPlan[] = [];
  // Queued rows already claim space on the next run; earlier items in this
  // batch join them as soon as they are planned.
  let reservedBytes = queuedTrialReserveBytes(db);

  for (const params of expandedParams) {
    const paramsHash = paramsHashFor(params);
    const taskId = `t_${randomId(14)}`;
    const outputPath = trialOutputPath(runtime.dataDir, taskId, params.container);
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

    // The comparison chain comes from the compiler, so dedupe can only reuse a
    // trial measured against the same reference geometry. `measure_ctx` only
    // participates when metrics were requested (docs/spec.md §3.8), and the
    // metric shape of the old row must match the request.
    if (request.dedupe && media.fingerprint_sha256 !== null) {
      const measure = request.metrics ? measureContextOf(params, compiled.compiled.filters) : null;
      const reused = findReusableTrial(db, {
        fingerprint: media.fingerprint_sha256,
        params_hash: paramsHash,
        params_contract: PARAMS_CONTRACT,
        ffmpeg_version: runtime.ffmpeg.version,
        capability_digest: compiled.compiled.capability_digest,
        metrics: request.metrics,
        measure_ctx: measure ?? { version: 0, sample_ranges: [], reference_chain: '' },
        auto_version: autoVersion,
      });
      if (reused) {
        results.push({
          id: reused.id,
          status: taskStatusSchema.parse(reused.status),
          reused_from: reused.id,
        });
        continue;
      }
    }

    // Capacity is checked before each enqueue so a later item in a batch also
    // respects the same ceiling.
    ensureTrialCapacity(
      runtime.dataDir,
      facts.size ?? 0,
      reservedBytes,
      runtime.execution.max_temp_bytes,
      runtime.freeBytes,
    );

    plans.push({
      taskId,
      resultIndex: results.length,
      params,
      paramsHash,
      argv: compiled.argv,
      compiledJson: JSON.stringify({
        compiled: compiled.compiled,
        compiler_version: compiled.compiled.compiler_version,
        ffmpeg_path: compiled.compiled.ffmpeg_path,
        ffmpeg_version: compiled.compiled.ffmpeg_version,
        capability_digest: compiled.compiled.capability_digest,
        suggest_version: autoVersion,
        duration_ms: compiled.duration_ms,
        warnings: compiled.warnings,
        // docs/spec.md §3.9: the runner measures only when asked.
        metrics: request.metrics,
        pass1_argv: compiled.pass1?.argv ?? null,
        build: runtime.build ?? currentBuild(),
      }),
      warningsJson: JSON.stringify(compiled.warnings),
      outputPath,
      logPath: trialLogPath(runtime.dataDir, taskId),
    });
    results.push({ id: taskId, status: 'queued', reused_from: null });
    reservedBytes += facts.size ?? 0;
  }

  // Second pass: one transaction for the whole batch, so a mid-batch failure
  // cannot leave earlier rows queued while the request answers with an error.
  // Each row still gets its own seq, exactly as the per-row helper did.
  const rows: TaskRow[] = [];
  if (plans.length > 0) {
    withWriteTx(db, (seq) => {
      let rowSeq = seq;
      for (const [index, plan] of plans.entries()) {
        if (results[plan.resultIndex]?.id !== plan.taskId) {
          throw new Error('trial plan/result ordering drifted');
        }
        if (index > 0) {
          rowSeq = bumpSeq(db);
        }
        rows.push(
          insertTrialTask(db, rowSeq, {
            id: plan.taskId,
            group_id: groupId,
            media_id: media.id,
            preset_id: preset?.id ?? null,
            preset_name: preset?.name ?? null,
            source_path_snapshot: media.path,
            output_path: plan.outputPath,
            params_json: JSON.stringify(plan.params),
            params_hash: plan.paramsHash,
            params_contract: PARAMS_CONTRACT,
            compile_meta_json: plan.compiledJson,
            argv_json: JSON.stringify(plan.argv),
            warnings_json: plan.warningsJson,
            log_path: plan.logPath,
            created_by: request.created_by,
            created_at: createdAt,
          }),
        );
      }
    });
  }

  for (const row of rows) {
    publishTask(runtime.events, row);
  }
  runtime.notify?.();

  return { media_id: media.id, group_id: groupId, tasks: results };
}

/**
 * Compiles the plan without enqueueing it. Same validation, defaults and
 * compiler as `createTrials`, so a confirmed preview is exactly what runs.
 */
export async function previewTrials(
  db: Database,
  request: TrialRequest,
  runtime: TrialRuntime,
): Promise<TrialPreviewData> {
  const media = await resolveMedia(db, request, runtime);
  const facts = mediaFactsOf(media);
  if (!facts) {
    throw new AppError(
      'input_unreadable',
      'The media row has no usable facts.',
      'Probe the source again, then preview the trial.',
      { reason: 'media_facts_missing' },
    );
  }
  const ffmpegPath = runtime.ffmpeg.path;
  if (ffmpegPath === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffmpeg was not found, so the trial cannot run.',
      'Install ffmpeg, put it under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }

  const preset = request.preset !== undefined ? resolvePreset(db, request.preset) : null;
  // Same candidate set as `createTrials`, so an `--auto` preview shows exactly
  // the tiers that an enqueue would create.
  let expandedParams: ExpandedParams[];
  if (request.auto) {
    const suggestions = await suggestTiers(
      db,
      { media_id: media.id },
      { ffmpeg: runtime.ffmpeg, capabilities: runtime.capabilities ?? null },
    );
    expandedParams = suggestions.tiers.map((tier) => tier.params);
  } else {
    const paramsInputs: unknown[] = preset
      ? [preset.params]
      : Array.isArray(request.params)
        ? request.params
        : [request.params];
    expandedParams = paramsInputs.map((input) =>
      expandOrThrow(input, { duration_ms: facts.duration_ms, facts }),
    );
  }

  const items: TrialPreviewItem[] = [];
  for (const params of expandedParams) {
    // The real id is minted at enqueue; the placeholder keeps the compiled
    // command and warning set identical apart from the last argument.
    const outputPath = trialOutputPath(runtime.dataDir, 'preview', params.container);
    const compiled = compileTrial({
      facts,
      params,
      sourcePath: media.path,
      outputPath,
      ffmpegPath,
      ffmpegVersion: runtime.ffmpeg.version,
      capabilities: runtime.capabilities ?? null,
      passlogBase: join(dataPaths(runtime.dataDir).tmpDir, 'preview'),
    });
    if (!compiled.ok) {
      throw new AppError(
        compiled.error.code,
        compiled.error.message,
        compiled.error.hint,
        compiled.error.details,
      );
    }
    items.push({
      params,
      params_hash: paramsHashFor(params),
      argv: compiled.argv,
      compiled: compiled.compiled,
      warnings: compiled.warnings,
      duration_ms: compiled.duration_ms,
    });
  }

  return { media_id: media.id, items };
}

export function resolvePreset(
  db: Database,
  name: string,
): { id: string; name: string; params: ParamsInput } {
  const row = getPresetByName(db, name);
  if (!row) {
    throw new AppError(
      'not_found',
      'The requested preset does not exist.',
      'Check the preset name, or pass --params with the full object.',
      { reason: 'preset_not_found' },
    );
  }
  let params: unknown;
  try {
    params = JSON.parse(row.params_json);
  } catch {
    throw new AppError(
      'parameter_invalid',
      'The stored preset could not be read as JSON.',
      'Recreate the preset, or pass --params instead.',
      { reason: 'preset_unreadable' },
    );
  }
  return { id: row.id, name: row.name, params: params as ParamsInput };
}

function randomId(length: number): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, length);
}
