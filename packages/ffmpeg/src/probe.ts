/**
 * ffprobe JSON -> media facts. Pure: no process, no file system access.
 *
 * The output mirrors `mediaFactsSchema` in @ffbeacon/contract. The duplicate
 * structural type keeps this package dependency-free; the service validates
 * the value against the contract schema before it is written or returned.
 */

export interface MediaColorFacts {
  primaries: string | null;
  transfer: string | null;
  matrix: string | null;
  range: string | null;
}

export interface MediaAudioFacts {
  codec: string | null;
  channels: number | null;
  sample_rate: number | null;
  bitrate: number | null;
  language: string | null;
}

export interface MediaFacts {
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  display_width: number | null;
  display_height: number | null;
  rotation: 0 | 90 | 180 | 270 | null;
  sar: string | null;
  dar: string | null;
  fps: number | null;
  avg_fps: number | null;
  vfr: boolean;
  pix_fmt: string | null;
  bit_depth: number | null;
  hdr: boolean;
  color: MediaColorFacts;
  mastering_display: string | null;
  max_cll: number | null;
  video_codec: string | null;
  audio: MediaAudioFacts[];
  subtitle_count: number;
  container: string | null;
  bitrate: number | null;
  size: number | null;
}

export interface ProbeParseError {
  code: 'input_unreadable';
  message: string;
  details: Record<string, unknown>;
}

export type ProbeParseResult =
  | { ok: true; facts: MediaFacts }
  | { ok: false; error: ProbeParseError };

/** `r_frame_rate` and `avg_frame_rate` count as different beyond this ratio. */
export const VFR_RELATIVE_TOLERANCE = 0.01;

const PQ_TRANSFER = 'smpte2084';
const HLG_TRANSFER = 'arib-std-b67';

export function parseProbeJson(input: unknown): ProbeParseResult {
  const root = asRecord(input);
  if (!root) {
    return fail('ffprobe output is not a JSON object.', { field: 'root' });
  }
  const streamList = Array.isArray(root.streams) ? root.streams : null;
  if (!streamList) {
    return fail('ffprobe output has no stream list.', { field: 'streams' });
  }

  const streams = streamList
    .map(asRecord)
    .filter((stream): stream is Record<string, unknown> => stream !== null);
  const format = asRecord(root.format) ?? {};
  const video = pickVideoStream(streams);
  const audioStreams = streams.filter((stream) => text(stream.codec_type) === 'audio');

  const rawWidth = positiveInt(video?.width);
  const rawHeight = positiveInt(video?.height);
  const rotation = video ? extractRotation(video) : null;
  const rotateSwaps = rotation === 90 || rotation === 270;

  const fps = parseRate(video?.r_frame_rate);
  const avgFps = parseRate(video?.avg_frame_rate);
  const pixFmt = text(video?.pix_fmt);
  const bitDepth = inferBitDepth(pixFmt);
  const color = colorFacts(video);
  const hdrSideData = hdrSideFacts(video);
  const durationMs = formatDurationMs(format, video);

  const facts: MediaFacts = {
    duration_ms: durationMs,
    width: rawWidth,
    height: rawHeight,
    display_width: rawWidth === null ? null : rotateSwaps ? rawHeight : rawWidth,
    display_height: rawHeight === null ? null : rotateSwaps ? rawWidth : rawHeight,
    rotation,
    sar: parseRatio(video?.sample_aspect_ratio),
    dar: parseRatio(video?.display_aspect_ratio),
    fps,
    avg_fps: avgFps,
    vfr: detectVfr(fps, avgFps),
    pix_fmt: pixFmt,
    bit_depth: bitDepth,
    hdr: detectHdr(color, bitDepth),
    color,
    mastering_display: hdrSideData.mastering,
    max_cll: hdrSideData.max_cll,
    video_codec: video ? text(video.codec_name) : null,
    audio: audioStreams.map((stream) => ({
      codec: text(stream.codec_name),
      channels: positiveInt(stream.channels),
      sample_rate: positiveInt(stream.sample_rate),
      bitrate: nonNegativeInt(stream.bit_rate),
      language: text(tagsOf(stream).language),
    })),
    subtitle_count: streams.filter((stream) => text(stream.codec_type) === 'subtitle').length,
    container: text(format.format_name),
    bitrate: nonNegativeInt(format.bit_rate),
    size: nonNegativeInt(format.size),
  };

  // An ffprobe payload with no streams at all is not a media file we can reason
  // about; anything else (audio-only, cover-art streams) is reported as facts
  // with the fields ffprobe could not answer set to null.
  if (streams.length === 0) {
    return fail('ffprobe reported no streams.', { field: 'streams' });
  }

  return { ok: true, facts };
}

/** Tags first (clockwise, the legacy convention), then Display Matrix. */
export function extractRotation(stream: Record<string, unknown>): 0 | 90 | 180 | 270 | null {
  const tagRotation = number(tagsOf(stream).rotate);
  let degrees = tagRotation;
  if (degrees === null) {
    const sideData = Array.isArray(stream.side_data_list) ? stream.side_data_list : [];
    for (const item of sideData) {
      const rotation = number(asRecord(item)?.rotation);
      if (rotation !== null) {
        // Display Matrix rotation is counter-clockwise; facts are clockwise.
        degrees = -rotation;
        break;
      }
    }
  }
  if (degrees === null || !Number.isFinite(degrees)) {
    return null;
  }
  const rounded = Math.round(degrees / 90) * 90;
  const normalized = ((rounded % 360) + 360) % 360;
  return normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
}

export function detectVfr(fps: number | null, avgFps: number | null): boolean {
  if (fps === null || avgFps === null) {
    return false;
  }
  const largest = Math.max(Math.abs(fps), Math.abs(avgFps));
  if (largest === 0) {
    return false;
  }
  return Math.abs(fps - avgFps) / largest > VFR_RELATIVE_TOLERANCE;
}

/** 10-bit / 12-bit / 16-bit pix_fmts are the ones the compiler must notice. */
export function inferBitDepth(pixFmt: string | null): number | null {
  if (pixFmt === null) {
    return null;
  }
  const lower = pixFmt.toLowerCase();
  if (/rgb48|rgba64|gbrp16/.test(lower)) {
    return 16;
  }
  const match = lower.match(/(9|10|12|14|16)(?:le|be)?$/);
  return match ? Number(match[1]) : 8;
}

/**
 * `30000/1001` -> 29.97. A zero denominator, `N/A` or a non-fraction string
 * yields null rather than a guessed frame rate.
 */
export function parseRate(value: unknown): number | null {
  const raw = text(value);
  if (raw === null) {
    return null;
  }
  const match = raw.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!match) {
    return null;
  }
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return null;
  }
  return round(numerator / denominator, 3);
}

/** "1:1" / "4:3"; `0:1` and garbage are null. */
export function parseRatio(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) {
    return null;
  }
  const match = raw.match(/^(\d+)\s*:\s*(\d+)$/);
  if (!match) {
    return null;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) {
    return null;
  }
  return `${width}:${height}`;
}

function pickVideoStream(
  streams: Array<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const videos = streams.filter((stream) => text(stream.codec_type) === 'video');
  return (
    videos.find((stream) => {
      const disposition = asRecord(stream.disposition);
      return disposition?.attached_pic !== 1;
    }) ?? videos[0]
  );
}

function colorFacts(video: Record<string, unknown> | undefined): MediaColorFacts {
  return {
    primaries: text(video?.color_primaries),
    transfer: text(video?.color_transfer),
    // ffprobe exposes matrix coefficients as `color_space`, not `color_matrix`.
    matrix: text(video?.color_space),
    range: text(video?.color_range),
  };
}

function detectHdr(color: MediaColorFacts, bitDepth: number | null): boolean {
  const transfer = color.transfer?.toLowerCase() ?? '';
  if (transfer === PQ_TRANSFER || transfer === HLG_TRANSFER) {
    return true;
  }
  // docs/spec.md §4.3: BT.2020 counts as HDR only at 10-bit or deeper.
  const colorTokens = [color.primaries, color.matrix];
  return (
    bitDepth !== null &&
    bitDepth >= 10 &&
    colorTokens.some((token) => token?.toLowerCase().includes('bt2020'))
  );
}

interface HdrSideFacts {
  present: boolean;
  /** Compact mastering summary, e.g. `bt2020 (L:1000,0.0001)`. */
  mastering: string | null;
  /** `MaxCLL` in nits from the content-light-level side data. */
  max_cll: number | null;
}

function hdrSideFacts(video: Record<string, unknown> | undefined): HdrSideFacts {
  const sideData = video && Array.isArray(video.side_data_list) ? video.side_data_list : [];
  let mastering: string | null = null;
  let maxCll: number | null = null;
  for (const item of sideData) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const type = text(record.side_data_type)?.toLowerCase() ?? '';
    if (type.includes('mastering display') && mastering === null) {
      mastering = summarizeMastering(record);
    }
    if (type.includes('content light level') && maxCll === null) {
      maxCll = nonNegativeInt(record.max_content);
    }
  }
  return { present: mastering !== null || maxCll !== null, mastering, max_cll: maxCll };
}

/**
 * Reduces the mastering-display side data to one readable string: the
 * primaries family implied by the RGB/white-point coordinates plus the peak
 * luminance. The facts only need a stable summary for humans.
 */
function summarizeMastering(record: Record<string, unknown>): string | null {
  const maxLuminance = text(record.max_luminance);
  const parts: string[] = [];
  const primaries = primariesFamily(record);
  if (primaries !== null) {
    parts.push(primaries);
  }
  if (maxLuminance !== null) {
    parts.push(`L:${trimNumber(maxLuminance)} nits`);
  }
  if (parts.length === 0) {
    return null;
  }
  return parts.join(', ');
}

/** `1000.000000` -> `1000`; keeps other values readable without precision loss. */
function trimNumber(raw: string): string {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? String(parsed) : raw;
}

/**
 * BT.2020 mastering coordinates put red near (0.708, 0.292) and the white
 * point near (0.3127, 0.329); DCI-P3 sits near (0.680, 0.320). Anything else
 * is reported by its raw coordinates.
 */
function primariesFamily(record: Record<string, unknown>): string | null {
  const redX = Number(text(record.red_x) ?? NaN);
  const redY = Number(text(record.red_y) ?? NaN);
  const whiteX = Number(text(record.white_point_x) ?? NaN);
  const whiteY = Number(text(record.white_point_y) ?? NaN);
  if (Number.isFinite(redX) && Number.isFinite(redY)) {
    if (Math.abs(redX - 0.708) < 0.01 && Math.abs(redY - 0.292) < 0.01) {
      return 'bt2020';
    }
    if (Math.abs(redX - 0.68) < 0.01 && Math.abs(redY - 0.32) < 0.01) {
      return 'dci-p3';
    }
  }
  if (Number.isFinite(whiteX) && Number.isFinite(whiteY)) {
    return `wp:${trimNumber(String(whiteX))},${trimNumber(String(whiteY))}`;
  }
  return null;
}

function formatDurationMs(
  format: Record<string, unknown>,
  video: Record<string, unknown> | undefined,
): number | null {
  const fromFormat = secondsToMs(format.duration);
  if (fromFormat !== null) {
    return fromFormat;
  }
  return secondsToMs(video?.duration);
}

function secondsToMs(value: unknown): number | null {
  const raw = text(value);
  if (raw === null) {
    return null;
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return Math.round(seconds * 1000);
}

function tagsOf(stream: Record<string, unknown>): Record<string, unknown> {
  return asRecord(stream.tags) ?? {};
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Returns the trimmed string, or null for non-strings / empty / `N/A`. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'n/a') {
    return null;
  }
  return trimmed;
}

function number(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function positiveInt(value: unknown): number | null {
  const parsed = number(value);
  if (parsed === null || parsed <= 0) {
    return null;
  }
  return Math.round(parsed);
}

function nonNegativeInt(value: unknown): number | null {
  const parsed = number(value);
  if (parsed === null || parsed < 0) {
    return null;
  }
  return Math.round(parsed);
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fail(message: string, details: Record<string, unknown>): ProbeParseResult {
  return { ok: false, error: { code: 'input_unreadable', message, details } };
}
