/**
 * Static encoder capability catalog (knowledge/encoder-matrix.md).
 *
 * Pure data: no process, no file system. `doctor` probes this list against the
 * installed ffmpeg and the compiler uses the same rows to build argv, so the
 * verified snapshot and the emitted flags cannot drift apart.
 */

export type VideoCodec = 'h264' | 'hevc' | 'av1' | 'vp9';
export type VideoSpeed = 'fastest' | 'fast' | 'medium' | 'slow' | 'slowest';
export type Hwaccel = 'none' | 'nvenc' | 'qsv' | 'amf' | 'videotoolbox';
export type Container = 'mp4' | 'mkv' | 'webm';

export const CONTAINER_VIDEO_CODECS: Record<Container, readonly VideoCodec[]> = {
  mp4: ['h264', 'hevc', 'av1'],
  mkv: ['h264', 'hevc', 'av1', 'vp9'],
  webm: ['vp9', 'av1'],
};

/** Filters every trial may need; `doctor` reports each one explicitly.
 *  `zscale` / `tonemap` are the HDR chain (docs/ffmpeg.md §4.4). */
export const REQUIRED_FILTERS = ['scale', 'setsar', 'fps', 'zscale', 'tonemap'] as const;

export type QualityMode = 'standard' | 'nvenc' | 'amf';

export interface EncoderCandidate {
  name: string;
  codec: VideoCodec;
  hwaccel: Hwaccel;
  qualityOption: string;
  qualityRange: { min: number; max: number };
  qualityMode: QualityMode;
  /** Static flags appended after the quality value (e.g. VP9 `-b:v 0`). */
  qualityExtras: string[];
  speedOption: string;
  speed: Record<VideoSpeed, string>;
  /** Extra per-speed flags, e.g. VP9 `-deadline`. */
  speedExtras?: Partial<Record<VideoSpeed, string[]>>;
  containers: readonly Container[];
}

const X264_SPEED: Record<VideoSpeed, string> = {
  fastest: 'ultrafast',
  fast: 'veryfast',
  medium: 'medium',
  slow: 'slow',
  slowest: 'veryslow',
};

const X265_SPEED: Record<VideoSpeed, string> = {
  fastest: 'ultrafast',
  fast: 'fast',
  medium: 'medium',
  slow: 'slow',
  slowest: 'veryslow',
};

const SVT_SPEED: Record<VideoSpeed, string> = {
  fastest: '12',
  fast: '10',
  medium: '8',
  slow: '6',
  slowest: '4',
};

const VP9_SPEED: Record<VideoSpeed, string> = {
  fastest: '8',
  fast: '6',
  medium: '4',
  slow: '2',
  slowest: '0',
};

const VP9_DEADLINE: Record<VideoSpeed, string[]> = {
  fastest: ['-deadline', 'realtime'],
  fast: ['-deadline', 'good'],
  medium: ['-deadline', 'good'],
  slow: ['-deadline', 'good'],
  slowest: ['-deadline', 'best'],
};

const NVENC_SPEED: Record<VideoSpeed, string> = {
  fastest: 'p1',
  fast: 'p3',
  medium: 'p4',
  slow: 'p6',
  slowest: 'p7',
};

const QSV_SPEED: Record<VideoSpeed, string> = {
  fastest: 'veryfast',
  fast: 'fast',
  medium: 'medium',
  slow: 'slow',
  slowest: 'veryslow',
};

const AMF_SPEED: Record<VideoSpeed, string> = {
  fastest: 'speed',
  fast: 'speed',
  medium: 'balanced',
  slow: 'quality',
  slowest: 'quality',
};

/** Every container may mux the codecs listed in CONTAINER_VIDEO_CODECS. */
function containersFor(codec: VideoCodec): Container[] {
  return (Object.keys(CONTAINER_VIDEO_CODECS) as Container[]).filter((container) =>
    CONTAINER_VIDEO_CODECS[container].includes(codec),
  );
}

function software(
  name: string,
  codec: VideoCodec,
  qualityOption: string,
  qualityRange: { min: number; max: number },
  speed: Record<VideoSpeed, string>,
  qualityExtras: string[] = [],
  speedExtras?: Partial<Record<VideoSpeed, string[]>>,
): EncoderCandidate {
  return {
    name,
    codec,
    hwaccel: 'none',
    qualityOption,
    qualityRange,
    qualityMode: 'standard',
    qualityExtras,
    speedOption: codec === 'vp9' ? '-cpu-used' : '-preset',
    speed,
    ...(speedExtras === undefined ? {} : { speedExtras }),
    containers: containersFor(codec),
  };
}

function hardware(
  name: string,
  codec: VideoCodec,
  hwaccel: Hwaccel,
  qualityOption: string,
  qualityRange: { min: number; max: number },
  qualityMode: QualityMode,
  speedOption: string,
  speed: Record<VideoSpeed, string>,
): EncoderCandidate {
  return {
    name,
    codec,
    hwaccel,
    qualityOption,
    qualityRange,
    qualityMode,
    qualityExtras: [],
    speedOption,
    speed,
    containers: containersFor(codec),
  };
}

export const ENCODER_CATALOG: readonly EncoderCandidate[] = [
  software('libx264', 'h264', '-crf', { min: 0, max: 51 }, X264_SPEED),
  software('libx265', 'hevc', '-crf', { min: 0, max: 51 }, X265_SPEED),
  software('libsvtav1', 'av1', '-crf', { min: 0, max: 63 }, SVT_SPEED),
  software(
    'libvpx-vp9',
    'vp9',
    '-crf',
    { min: 0, max: 63 },
    VP9_SPEED,
    ['-b:v', '0', '-row-mt', '1'],
    VP9_DEADLINE,
  ),

  hardware(
    'h264_nvenc',
    'h264',
    'nvenc',
    '-cq',
    { min: 0, max: 51 },
    'nvenc',
    '-preset',
    NVENC_SPEED,
  ),
  hardware(
    'hevc_nvenc',
    'hevc',
    'nvenc',
    '-cq',
    { min: 0, max: 51 },
    'nvenc',
    '-preset',
    NVENC_SPEED,
  ),
  hardware(
    'av1_nvenc',
    'av1',
    'nvenc',
    '-cq',
    { min: 0, max: 63 },
    'nvenc',
    '-preset',
    NVENC_SPEED,
  ),

  hardware(
    'h264_qsv',
    'h264',
    'qsv',
    '-global_quality',
    { min: 1, max: 51 },
    'standard',
    '-preset',
    QSV_SPEED,
  ),
  hardware(
    'hevc_qsv',
    'hevc',
    'qsv',
    '-global_quality',
    { min: 1, max: 51 },
    'standard',
    '-preset',
    QSV_SPEED,
  ),
  hardware(
    'av1_qsv',
    'av1',
    'qsv',
    '-global_quality',
    { min: 1, max: 63 },
    'standard',
    '-preset',
    QSV_SPEED,
  ),

  hardware('h264_amf', 'h264', 'amf', '-qp_i', { min: 0, max: 51 }, 'amf', '-quality', AMF_SPEED),
  hardware('hevc_amf', 'hevc', 'amf', '-qp_i', { min: 0, max: 51 }, 'amf', '-quality', AMF_SPEED),
  hardware('av1_amf', 'av1', 'amf', '-qp_i', { min: 0, max: 63 }, 'amf', '-quality', AMF_SPEED),
];

export function encoderCandidate(
  codec: VideoCodec,
  hwaccel: Hwaccel,
): EncoderCandidate | undefined {
  return ENCODER_CATALOG.find(
    (candidate) => candidate.codec === codec && candidate.hwaccel === hwaccel,
  );
}

/**
 * What the runtime passed to the compiler after `doctor`. A missing entry or
 * `false` means "not verified", so callers cannot accidentally grant hardware
 * by omitting the snapshot.
 */
export interface CapabilitySnapshot {
  digest: string;
  /** Verified encoder name -> true; unverified entries may be false. */
  encoders: Record<string, boolean>;
  /** Filter name -> present; absent keys are not checked. */
  filters: Record<string, boolean>;
}

/** Quality flags for a constant-quality value, split for the compiled view. */
export function qualityFlags(
  candidate: EncoderCandidate,
  quality: number,
): { flags: string[]; derived: string[] } {
  switch (candidate.qualityMode) {
    case 'nvenc':
      return {
        flags: ['-rc', 'vbr', candidate.qualityOption, String(quality), '-b:v', '0'],
        derived: ['-rc', 'vbr', '-b:v', '0'],
      };
    case 'amf':
      return {
        flags: ['-rc', 'cqp', candidate.qualityOption, String(quality), '-qp_p', String(quality)],
        derived: ['-rc', 'cqp', '-qp_p', String(quality)],
      };
    default:
      return {
        flags: [candidate.qualityOption, String(quality), ...candidate.qualityExtras],
        derived: [...candidate.qualityExtras],
      };
  }
}

/** Target-bitrate flags; replaces CRF/CQ when `bitrate` is set. */
export function bitrateFlags(candidate: EncoderCandidate, bitrate: number): string[] {
  switch (candidate.qualityMode) {
    case 'nvenc':
      return ['-rc', 'vbr', '-b:v', String(bitrate)];
    case 'amf':
      return ['-rc', 'vbr_peak', '-b:v', String(bitrate)];
    default:
      return ['-b:v', String(bitrate)];
  }
}
