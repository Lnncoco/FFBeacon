import type { Database } from 'bun:sqlite';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import {
  type FfmpegInfo,
  type VerifyCheck,
  type VerifyData,
  verifyDataSchema,
} from '@ffbeacon/contract';
import { parseProbeJson } from '@ffbeacon/ffmpeg';
import { AppError } from '../errors';
import { type ProbeRunResult, runFfprobe } from '../ffprobe-run';
import { getMediaById } from '../repo/media';
import { getTaskById, toTaskDetail } from '../repo/tasks';

export interface VerifyIo {
  statFile?: (path: string) => { size: number; isFile: boolean } | null;
  runProbe?: (ffprobePath: string, filePath: string) => Promise<ProbeRunResult>;
  moovBeforeMdat?: (path: string) => boolean | null;
}

const DURATION_TOLERANCE_MS = 1500;
const DURATION_TOLERANCE_RATIO = 0.02;
/** docs/spec.md §4.5: the same ±5% band the runner uses for `target_hit`. */
const TARGET_TOLERANCE_RATIO = 0.05;

interface ParamsView {
  video?: { mode?: string; codec?: string; pixel_format?: string };
  container?: string;
  faststart?: boolean;
  trim?: { start_ms?: number; end_ms?: number | null };
  target_size_mb?: number | null;
}

/**
 * `verify` (interface.md §5.3): re-probes a done task's output and compares it
 * with the compiled plan and source facts. Read-only: no media/task rows are
 * written. Checks that cannot be applied return `ok: null`, never a pass.
 */
export async function verifyTask(
  db: Database,
  taskId: string,
  ffmpeg: FfmpegInfo,
  io: VerifyIo = {},
): Promise<VerifyData> {
  const row = getTaskById(db, taskId);
  if (!row) {
    throw new AppError(
      'not_found',
      'The requested task does not exist.',
      'Check the id, or run `ffbeacon status` to list current tasks.',
      { reason: 'task_not_found' },
    );
  }
  if (row.status !== 'done') {
    throw new AppError(
      'state_conflict',
      'Only a done task has a final output to verify.',
      'Wait for the task to finish, then verify it again.',
      { reason: 'not_done', status: row.status },
    );
  }
  const outputPath = row.output_path;
  if (!outputPath) {
    throw new AppError(
      'not_found',
      'This task has no recorded output path.',
      'The row may predate artifact recording; inspect it with `show`.',
      { reason: 'output_missing' },
    );
  }

  const statFile = io.statFile ?? defaultStat;
  const stats = statFile(outputPath);
  if (!stats?.isFile) {
    throw new AppError(
      'not_found',
      'The task output file is no longer on disk.',
      'Run the task again, or check whether the output was moved.',
      { reason: 'output_missing', path: outputPath },
    );
  }
  const ffprobePath = ffmpeg.ffprobe;
  if (ffprobePath === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffprobe was not found, so the output cannot be verified.',
      'Install ffmpeg/ffprobe, put them under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }

  const detail = toTaskDetail(row, row.media_id ? getMediaById(db, row.media_id) : null);
  const probe = await (io.runProbe ?? runFfprobe)(ffprobePath, outputPath);
  if (!probe.ok || probe.json === null) {
    throw new AppError(
      'input_unreadable',
      'The task output could not be read by ffprobe.',
      'Check the file with `ffbeacon raw --tool ffprobe -- -v error -show_format -show_streams -i <path>`.',
      { reason: probe.timedOut ? 'probe_timeout' : 'probe_failed', exit_code: probe.exitCode },
    );
  }
  const parsed = parseProbeJson(probe.json);
  if (!parsed.ok) {
    throw new AppError(
      'input_unreadable',
      'ffprobe returned metadata that could not be understood.',
      'Check the file directly with ffprobe; the container may be damaged.',
      { reason: 'probe_output_invalid', field: parsed.error.details.field ?? null },
    );
  }

  const facts = parsed.facts;
  const params = (detail.params ?? null) as ParamsView | null;
  const sourceFacts = detail.media?.facts ?? null;
  const checks: VerifyCheck[] = [];

  const videoCopy = params?.video?.mode === 'copy';
  checks.push({
    name: 'encoder',
    severity:
      params?.video?.codec === undefined
        ? 'not_applicable'
        : (videoCopy ? sourceFacts?.video_codec : params.video.codec) === facts.video_codec
          ? 'pass'
          : 'fail',
    expected: videoCopy ? (sourceFacts?.video_codec ?? null) : (params?.video?.codec ?? null),
    actual: facts.video_codec,
  });
  checks.push({
    name: 'pixel_format',
    severity:
      videoCopy || params?.video?.pixel_format === undefined
        ? 'not_applicable'
        : params.video.pixel_format === facts.pix_fmt
          ? 'pass'
          : 'fail',
    expected: videoCopy ? null : (params?.video?.pixel_format ?? null),
    actual: facts.pix_fmt,
  });
  const actualContainer = normalizeContainer(facts.container, outputPath);
  checks.push({
    name: 'container',
    severity:
      params?.container === undefined
        ? 'not_applicable'
        : params.container === actualContainer
          ? 'pass'
          : 'fail',
    expected: params?.container ?? null,
    actual: actualContainer,
  });

  if (params?.container === 'mp4' && params.faststart === true) {
    const actual = (io.moovBeforeMdat ?? readMoovBeforeMdat)(outputPath);
    checks.push({
      name: 'faststart',
      severity: actual === null ? 'not_applicable' : actual ? 'pass' : 'fail',
      expected: 'moov before mdat',
      actual: actual === null ? null : actual ? 'moov before mdat' : 'mdat before moov',
    });
  }

  const expectedDuration = expectedDurationMs(sourceFacts?.duration_ms ?? null, params?.trim);
  if (expectedDuration !== null && facts.duration_ms !== null) {
    const tolerance = Math.max(DURATION_TOLERANCE_MS, expectedDuration * DURATION_TOLERANCE_RATIO);
    checks.push({
      name: 'duration',
      severity: Math.abs(facts.duration_ms - expectedDuration) <= tolerance ? 'pass' : 'fail',
      expected: `${expectedDuration} ms`,
      actual: `${facts.duration_ms} ms`,
    });
  } else {
    checks.push({
      name: 'duration',
      severity: 'not_applicable',
      expected: expectedDuration === null ? null : `${expectedDuration} ms`,
      actual: facts.duration_ms === null ? null : `${facts.duration_ms} ms`,
    });
  }

  const recordedBytes = row.output_bytes;
  checks.push({
    name: 'bytes',
    severity:
      recordedBytes === null ? 'not_applicable' : recordedBytes === stats.size ? 'pass' : 'fail',
    expected: recordedBytes === null ? null : `${recordedBytes} B`,
    actual: `${stats.size} B`,
  });

  const sourceBytes = detail.media?.facts.size ?? null;
  const sizeRatio = sourceBytes !== null && sourceBytes > 0 ? stats.size / sourceBytes : null;
  checks.push({
    name: 'size_ratio',
    // The output exists, so this always has evidence; a trial that grew the
    // file is worth surfacing, but it is not a broken encode.
    severity: sizeRatio === null ? 'not_applicable' : sizeRatio > 1 ? 'warn' : 'pass',
    expected: sourceBytes === null ? null : `${sourceBytes} B`,
    actual: sizeRatio === null ? `${stats.size} B` : `${stats.size} B (${formatRatio(sizeRatio)})`,
  });

  const targetMb = params?.target_size_mb ?? null;
  if (targetMb !== null && targetMb > 0 && stats.size > 0) {
    const targetBytes = targetMb * 1024 * 1024;
    const deviation = Math.abs(stats.size - targetBytes) / targetBytes;
    checks.push({
      name: 'target_size',
      severity: deviation <= TARGET_TOLERANCE_RATIO ? 'pass' : 'warn',
      expected: `${targetMb} MB (±5%)`,
      actual: `${stats.size} B (${(deviation * 100).toFixed(1)}% off)`,
    });
  }

  return verifyDataSchema.parse({
    task_id: taskId,
    output_path: outputPath,
    file_bytes: stats.size,
    source_bytes: sourceBytes,
    size_ratio: sizeRatio,
    passed:
      checks.every((check) => check.severity !== 'fail') &&
      checks.some((check) => check.severity === 'pass'),
    checks,
  });
}

function expectedDurationMs(sourceMs: number | null, trim: ParamsView['trim']): number | null {
  if (sourceMs === null) {
    return null;
  }
  const start = trim?.start_ms ?? 0;
  const end = trim?.end_ms ?? sourceMs;
  return Math.max(0, end - start);
}

function normalizeContainer(format: string | null, outputPath: string): string | null {
  if (format === null) {
    return null;
  }
  const tokens = format.split(',');
  if (tokens.some((token) => token.startsWith('mp4') || token === 'mov' || token === 'm4a')) {
    return 'mp4';
  }
  // ffprobe reports `matroska,webm` for both mkv and webm; only the output
  // extension separates them. A non-matroska extension loses to the content.
  if (tokens.includes('matroska') || tokens.includes('webm')) {
    return extname(outputPath).toLowerCase() === '.webm' ? 'webm' : 'mkv';
  }
  return tokens[0] ?? null;
}

function formatRatio(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function defaultStat(path: string): { size: number; isFile: boolean } | null {
  try {
    const stats = statSync(path);
    return { size: stats.size, isFile: stats.isFile() };
  } catch {
    return null;
  }
}

/** True when the first top-level box between ftyp and mdat is moov. */
function readMoovBeforeMdat(path: string): boolean | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = statSync(path).size;
    let offset = 0;
    for (let guard = 0; guard < 64 && offset + 8 <= size; guard += 1) {
      const header = Buffer.alloc(16);
      const read = readSync(fd, header, 0, 16, offset);
      if (read < 8) {
        return null;
      }
      let boxSize = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      let headerSize = 8;
      if (boxSize === 1) {
        if (read < 16) {
          return null;
        }
        const large = header.readBigUInt64BE(8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) {
          return null;
        }
        boxSize = Number(large);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = size - offset;
      }
      if (boxSize < headerSize) {
        return null;
      }
      if (type === 'moov') {
        return true;
      }
      if (type === 'mdat') {
        return false;
      }
      offset += boxSize;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Already closed.
      }
    }
  }
}
