import { TARGET_SIZE_TOLERANCE_RATIO, targetSizeDeviation } from '@ffbeacon/contract';

/**
 * Quality measurement for a finished trial (interface.md §3). The reference is
 * decoded source passed through the same scale/fps/pixel-format chain as the
 * trial, never a re-encode; both sides go through the chain so the two frames
 * are aligned before SSIM/PSNR compare them.
 */

/** Bump when the filter graph or the context shape changes: old rows stop matching. */
export const MEASURE_VERSION = 1;
export const MEASURE_TIMEOUT_MS = 300_000;

export interface MeasureContext {
  version: number;
  sample_ranges: Array<{ start_ms: number; end_ms: number | null }>;
  reference_chain: string;
}

export function measureContextOf(
  params: {
    video: { pixel_format: string };
    trim: { start_ms: number; end_ms: number | null };
  },
  filters: readonly string[],
): MeasureContext {
  return {
    version: MEASURE_VERSION,
    sample_ranges: [{ start_ms: params.trim.start_ms, end_ms: params.trim.end_ms }],
    reference_chain: [...filters, `format=${params.video.pixel_format}`].join(','),
  };
}

/**
 * Builds the metric pass argv (without the ffmpeg executable). `-ss` precedes
 * only the source input, so the reference starts at the trim window while the
 * output starts at zero; `-t` caps both at the trimmed length.
 */
export function buildMeasureArgv(input: {
  sourcePath: string;
  outputPath: string;
  context: MeasureContext;
}): string[] {
  const range = input.context.sample_ranges[0] ?? { start_ms: 0, end_ms: null };
  const chain = input.context.reference_chain;
  const graph =
    `[0:v]${chain},split=2[ref_s][ref_p];` +
    `[1:v]${chain},split=2[out_s][out_p];` +
    '[ref_s][out_s]ssim[ssim];' +
    '[ref_p][out_p]psnr[psnr]';

  const argv = ['-hide_banner', '-nostdin', '-nostats'];
  if (range.start_ms > 0) {
    argv.push('-ss', seconds(range.start_ms));
  }
  argv.push('-i', input.sourcePath, '-i', input.outputPath);
  if (range.end_ms !== null) {
    argv.push('-t', seconds(Math.max(0, range.end_ms - range.start_ms)));
  }
  argv.push('-filter_complex', graph, '-map', '[ssim]', '-map', '[psnr]', '-f', 'null', '-');
  return argv;
}

export interface MeasurementResult {
  ssim: number | null;
  psnr: number | null;
}

/** Reads `SSIM … All:` and `PSNR … average:` from the filter log lines. */
export function parseMeasurement(stderr: string): MeasurementResult {
  const ssim = /SSIM[^\n]*\bAll:([0-9.]+)/.exec(stderr);
  const psnr = /\bPSNR[^\n]*\baverage:([0-9.]+|inf)\b/i.exec(stderr);
  return {
    ssim: ssim ? finiteOrNull(Number(ssim[1])) : null,
    psnr: psnr && psnr[1]?.toLowerCase() !== 'inf' ? finiteOrNull(Number(psnr[1])) : null,
  };
}

export function targetSizeMbOf(paramsJson: string | null): number | null {
  const params = objectOf(parseJson(paramsJson));
  const target = params?.target_size_mb;
  return typeof target === 'number' && target > 0 ? target : null;
}

/** docs/spec.md §4.5: hit means |output − target| / target ≤ 5%. */
export function targetHitOf(outputBytes: number, targetMb: number | null): boolean | null {
  if (targetMb === null || outputBytes <= 0) {
    return null;
  }
  return targetSizeDeviation(outputBytes, targetMb) <= TARGET_SIZE_TOLERANCE_RATIO;
}

/** The always-written shape (docs/spec.md §3.9): size and bitrate, no measurement. */
export function baseMetricsJson(input: {
  outputBytes: number;
  durationMs: number | null;
  targetHit: boolean | null;
}): string {
  return JSON.stringify({
    output_bytes: input.outputBytes,
    bitrate_kbps: bitrateKbps(input.outputBytes, input.durationMs),
    ssim: null,
    psnr: null,
    reference: {},
    target_hit: input.targetHit,
    measured_at: null,
  });
}

export function metricsJsonOf(input: {
  outputBytes: number;
  durationMs: number | null;
  ssim: number | null;
  psnr: number | null;
  targetHit: boolean | null;
  context: MeasureContext;
  measuredAt: string | null;
  reason?: string;
}): string {
  const reference: Record<string, unknown> = { measure_ctx: input.context };
  if (input.reason !== undefined) {
    reference.reason = input.reason;
  }
  return JSON.stringify({
    output_bytes: input.outputBytes,
    bitrate_kbps: bitrateKbps(input.outputBytes, input.durationMs),
    ssim: input.ssim,
    psnr: input.psnr,
    reference,
    target_hit: input.targetHit,
    measured_at: input.measuredAt,
  });
}

/**
 * Rebuilds the context a stored trial was measured with; null when the row
 * cannot prove its comparison chain (older rows, hand-written fixtures).
 */
export function measureContextFromStored(
  paramsJson: string | null,
  compileMetaJson: string | null,
): MeasureContext | null {
  const params = objectOf(parseJson(paramsJson));
  const video = objectOf(params?.video);
  const trim = objectOf(params?.trim);
  const pixelFormat = video?.pixel_format;
  const startMs = trim?.start_ms;
  const endMs = trim?.end_ms;
  if (typeof pixelFormat !== 'string' || typeof startMs !== 'number') {
    return null;
  }
  if (endMs !== null && endMs !== undefined && typeof endMs !== 'number') {
    return null;
  }
  const meta = objectOf(parseJson(compileMetaJson));
  const compiled = objectOf(meta?.compiled);
  const filters = compiled?.filters;
  if (!Array.isArray(filters) || !filters.every((item) => typeof item === 'string')) {
    return null;
  }
  return measureContextOf(
    {
      video: { pixel_format: pixelFormat },
      trim: { start_ms: startMs, end_ms: typeof endMs === 'number' ? endMs : null },
    },
    filters,
  );
}

export function durationMsFromStored(compileMetaJson: string | null): number | null {
  const meta = objectOf(parseJson(compileMetaJson));
  return finiteOrNull(meta?.duration_ms);
}

function bitrateKbps(bytes: number, durationMs: number | null): number | null {
  if (durationMs === null || durationMs <= 0) {
    return null;
  }
  return Math.round((bytes * 8) / durationMs);
}

function seconds(ms: number): string {
  return String(Number((ms / 1000).toFixed(3)));
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseJson(text: string | null): unknown {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
