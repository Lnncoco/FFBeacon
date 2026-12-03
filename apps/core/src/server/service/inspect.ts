import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FfmpegInfo, InspectData, InspectRequest, InspectSection } from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';
import { type ProbeRunResult, runFfprobeInspect } from '../../infra/ffprobe-run';

export interface InspectIo {
  statFile?: (path: string) => { isFile: boolean } | null;
  runProbe?: (ffprobePath: string, filePath: string) => Promise<ProbeRunResult>;
}

const DEFAULT_SECTIONS: readonly InspectSection[] = ['streams', 'format', 'chapters', 'hdr'];
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

/**
 * `inspect` (docs/spec.md §5.2): a read-only deep ffprobe view. Nothing is
 * normalized and the `media` table is never written; every call runs ffprobe
 * live, so `refresh` needs no cache lookup to override.
 */
export async function inspectFile(
  request: InspectRequest,
  ffmpeg: FfmpegInfo,
  io: InspectIo = {},
): Promise<InspectData> {
  const absolutePath = resolve(request.path);
  const stat = io.statFile ?? defaultStat;
  if (!stat(absolutePath)?.isFile) {
    throw new AppError(
      'input_unreadable',
      'The file could not be read.',
      'Check that the path exists and is a readable file, then retry.',
      { reason: 'stat_failed' },
    );
  }
  if (ffmpeg.ffprobe === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffprobe was not found, so the file cannot be inspected.',
      'Install ffmpeg/ffprobe, put them under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }

  const run = await (io.runProbe ?? runFfprobeInspect)(ffmpeg.ffprobe, absolutePath);
  if (!run.ok || !isRecord(run.json)) {
    throw new AppError(
      'input_unreadable',
      'ffprobe could not inspect the file.',
      'Check the file with `ffprobe` directly; the container may be damaged.',
      {
        reason: run.timedOut ? 'probe_timeout' : 'probe_failed',
        stderr: run.stderrTail.slice(-400),
      },
    );
  }

  const root = run.json;
  const video = firstVideoStream(root.streams);
  const sections: InspectData['sections'] = {};
  const wanted = request.section.length > 0 ? request.section : DEFAULT_SECTIONS;
  for (const section of wanted) {
    const payload = sectionPayload(section, root, video);
    if (payload !== null) {
      sections[section] = payload;
    }
  }
  return { path: absolutePath, sections };
}

function defaultStat(path: string): { isFile: boolean } | null {
  try {
    const stats = statSync(path);
    return { isFile: stats.isFile() };
  } catch {
    return null;
  }
}

/** A requested section ffprobe cannot answer is simply missing, never an error. */
function sectionPayload(
  section: InspectSection,
  root: Record<string, unknown>,
  video: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (section === 'streams') {
    const streams = root.streams;
    if (!Array.isArray(streams)) {
      return null;
    }
    return { count: streams.length, streams };
  }
  if (section === 'format') {
    return isRecord(root.format) ? root.format : null;
  }
  if (section === 'chapters') {
    if (!Array.isArray(root.chapters)) {
      return null;
    }
    return { count: root.chapters.length, chapters: root.chapters };
  }
  return video === null ? null : hdrSummary(video);
}

/** The color/side-data fields that decide tonemapping, in ffprobe's own names. */
function hdrSummary(video: Record<string, unknown>): Record<string, unknown> {
  const sideData = Array.isArray(video.side_data_list) ? video.side_data_list : [];
  const color = pick(video, [
    'color_space',
    'color_transfer',
    'color_primaries',
    'color_range',
    'pix_fmt',
  ]);
  const transfer = typeof color.color_transfer === 'string' ? color.color_transfer : '';
  const hasSideData = (needle: string) =>
    sideData.some((item) => sideDataTypeOf(item).includes(needle));
  return {
    hdr:
      HDR_TRANSFERS.has(transfer) ||
      hasSideData('mastering display') ||
      hasSideData('content light level'),
    color,
    side_data_list: sideData,
  };
}

function sideDataTypeOf(item: unknown): string {
  const record = asRecord(item);
  return typeof record?.side_data_type === 'string' ? record.side_data_type.toLowerCase() : '';
}

function firstVideoStream(streams: unknown): Record<string, unknown> | null {
  if (!Array.isArray(streams)) {
    return null;
  }
  for (const stream of streams) {
    const record = asRecord(stream);
    if (record && record.codec_type === 'video' && record.codec_name !== 'mjpeg') {
      return record;
    }
  }
  return streams.length > 0 ? (asRecord(streams[0]) ?? null) : null;
}

function pick(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    picked[key] = source[key] ?? null;
  }
  return picked;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
