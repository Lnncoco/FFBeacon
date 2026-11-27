import {
  type AudioCodec,
  type AudioMode,
  CONTAINER_AUDIO_CODECS,
  CONTAINER_VIDEO_CODECS,
  type ExpandedParams,
  expandedParamsSchema,
  expandParams,
  type ParamsContainer,
  type ParamsFieldIssue,
  type ParamsInput,
  paramsInputIssues,
  QUALITY_DEFAULT,
  QUALITY_MAX,
  type SubtitlesMode,
  VIDEO_PROFILE_BY_CODEC,
  type VideoCodec,
  type VideoPixelFormat,
  type VideoResolution,
  type VideoSpeed,
} from '@ffbeacon/contract';

/**
 * Editable form state for one parameter set. Text fields stay text so clearing
 * one does not silently become 0; `draftToInput` is the only conversion point.
 * Provenance keys use the contract paths (`video.quality`, `trim.end_ms`, …).
 */

export type ParamSource = 'default' | 'user' | 'ai';
export type Provenance = Record<string, ParamSource>;

export interface ParamsDraft {
  container: ParamsContainer;
  codec: VideoCodec;
  mode: 'quality' | 'bitrate';
  qualityText: string;
  bitrateText: string;
  resolution: VideoResolution;
  speed: VideoSpeed;
  fpsText: string;
  pixelFormat: VideoPixelFormat;
  advanced: {
    profile: string;
    level: string;
    tune: string;
    gopText: string;
    bframesText: string;
    refsText: string;
  };
  audioMode: AudioMode;
  audioCodec: AudioCodec;
  audioBitrateText: string;
  faststart: boolean;
  subtitles: SubtitlesMode;
  trimStartText: string;
  trimEndText: string;
}

export const CODEC_LABEL: Record<VideoCodec, string> = {
  h264: 'H.264',
  hevc: 'H.265',
  av1: 'AV1',
  vp9: 'VP9',
};
export const SPEED_LABEL: Record<VideoSpeed, string> = {
  fastest: '最快',
  fast: '较快',
  medium: '均衡',
  slow: '较慢',
  slowest: '最慢',
};
export const RESOLUTION_LABEL: Record<VideoResolution, string> = {
  source: '保持原尺寸',
  '720p': '720p',
  '1080p': '1080p',
  '1440p': '1440p',
  '2160p': '2160p',
};
export const AUDIO_MODE_LABEL: Record<AudioMode, string> = {
  encode: '重新编码',
  copy: '直通复制',
  none: '去音频',
};
export const AUDIO_CODEC_LABEL: Record<AudioCodec, string> = {
  aac: 'AAC',
  opus: 'Opus',
};
export const PIXEL_FORMAT_LABEL: Record<VideoPixelFormat, string> = {
  yuv420p: '8-bit 4:2:0',
  yuv420p10le: '10-bit 4:2:0',
};

export const INITIAL_DRAFT: ParamsDraft = {
  container: 'mp4',
  codec: 'h264',
  mode: 'quality',
  qualityText: String(QUALITY_DEFAULT.h264),
  bitrateText: '4000',
  resolution: 'source',
  speed: 'medium',
  fpsText: '',
  pixelFormat: 'yuv420p',
  advanced: { profile: '', level: '', tune: '', gopText: '', bframesText: '', refsText: '' },
  audioMode: 'encode',
  audioCodec: 'aac',
  audioBitrateText: '128',
  faststart: true,
  subtitles: 'none',
  trimStartText: '',
  trimEndText: '',
};

export interface DraftIssue {
  field: string;
  message: string;
}

export function draftToInput(draft: ParamsDraft): ParamsInput {
  const fps = parseDecimal(draft.fpsText);
  const advanced = compactAdvanced(draft);
  return {
    container: draft.container,
    video: {
      codec: draft.codec,
      quality: draft.mode === 'quality' ? parseWhole(draft.qualityText) : null,
      bitrate: draft.mode === 'bitrate' ? toBps(draft.bitrateText) : null,
      resolution: draft.resolution,
      speed: draft.speed,
      fps: draft.fpsText.trim() === '' ? undefined : fps,
      pixel_format: draft.pixelFormat,
      ...(Object.keys(advanced).length > 0 ? { advanced } : {}),
    },
    audio: {
      mode: draft.audioMode,
      codec: draft.audioMode === 'encode' ? draft.audioCodec : null,
      bitrate:
        draft.audioMode === 'encode'
          ? draft.audioBitrateText.trim() === ''
            ? null
            : toBps(draft.audioBitrateText)
          : null,
    },
    faststart: draft.faststart,
    subtitles: draft.subtitles,
    trim: {
      start_ms: toMs(draft.trimStartText) ?? 0,
      end_ms: draft.trimEndText.trim() === '' ? null : toMs(draft.trimEndText),
    },
  };
}

/** Mirrors the server rules that the UI can check without a round trip. */
export function validateDraft(draft: ParamsDraft): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const qualityMax = QUALITY_MAX[draft.codec];
  if (draft.mode === 'quality') {
    const quality = parseWhole(draft.qualityText);
    if (quality === null || quality > qualityMax) {
      issues.push({
        field: 'video.quality',
        message: `CRF 需为 0–${qualityMax} 之间的整数（${CODEC_LABEL[draft.codec]}）`,
      });
    }
  } else {
    const bitrate = toBps(draft.bitrateText);
    if (bitrate === null || bitrate < 1000 || bitrate > 1_000_000_000) {
      issues.push({ field: 'video.bitrate', message: '视频码率需为 1–1000000 kbps' });
    }
  }

  if (draft.fpsText.trim() !== '') {
    const fps = parseDecimal(draft.fpsText);
    if (fps === null || fps < 0.1 || fps > 240) {
      issues.push({ field: 'video.fps', message: '帧率需在 0.1–240 之间' });
    }
  }

  const gop = optionalInt(
    draft.advanced.gopText,
    1,
    100_000,
    'video.advanced.gop',
    'GOP 需为 1–100000 的整数',
  );
  if (gop) {
    issues.push(gop);
  }
  const bframes = optionalInt(
    draft.advanced.bframesText,
    0,
    16,
    'video.advanced.bframes',
    'B 帧需为 0–16 的整数',
  );
  if (bframes) {
    issues.push(bframes);
  }
  const refs = optionalInt(
    draft.advanced.refsText,
    1,
    16,
    'video.advanced.refs',
    '参考帧需为 1–16 的整数',
  );
  if (refs) {
    issues.push(refs);
  }
  for (const [key, value] of Object.entries({
    profile: draft.advanced.profile,
    level: draft.advanced.level,
    tune: draft.advanced.tune,
  })) {
    if (value.length > 32) {
      issues.push({ field: `video.advanced.${key}`, message: '最长为 32 个字符' });
    }
  }
  const profile = draft.advanced.profile.trim();
  if (profile !== '' && !VIDEO_PROFILE_BY_CODEC[draft.codec].includes(profile)) {
    issues.push({
      field: 'video.advanced.profile',
      message: `${CODEC_LABEL[draft.codec]} 可用：${VIDEO_PROFILE_BY_CODEC[draft.codec].slice(0, 5).join(' / ')}${VIDEO_PROFILE_BY_CODEC[draft.codec].length > 5 ? ' 等' : ''}`,
    });
  }
  if (draft.advanced.tune.trim() !== '' && draft.codec !== 'h264' && draft.codec !== 'hevc') {
    issues.push({ field: 'video.advanced.tune', message: 'Tune 仅支持 H.264 / H.265' });
  }

  if (draft.audioMode === 'encode' && draft.audioBitrateText.trim() !== '') {
    const bitrate = toBps(draft.audioBitrateText);
    if (bitrate === null || bitrate < 1000 || bitrate > 1_000_000) {
      issues.push({ field: 'audio.bitrate', message: '音频码率需为 1–1000 kbps' });
    }
  }

  const start = draft.trimStartText.trim() === '' ? 0 : toMs(draft.trimStartText);
  const end = draft.trimEndText.trim() === '' ? null : toMs(draft.trimEndText);
  if (start === null || start < 0 || start > 86_400_000) {
    issues.push({ field: 'trim.start_ms', message: '开始时间需为非负秒数' });
  }
  if (draft.trimEndText.trim() !== '' && (end === null || end < 0 || end > 86_400_000)) {
    issues.push({ field: 'trim.end_ms', message: '结束时间需为非负秒数' });
  } else if (start !== null && end !== null && end <= start) {
    issues.push({ field: 'trim.end_ms', message: '结束时间需晚于开始时间' });
  }

  return issues;
}

export function canUseSubtitlesCopy(container: ParamsContainer): boolean {
  return container === 'mkv';
}

export function fitVideoCodec(container: ParamsContainer, codec: VideoCodec): VideoCodec {
  return CONTAINER_VIDEO_CODECS[container].includes(codec)
    ? codec
    : (CONTAINER_VIDEO_CODECS[container][0] as VideoCodec);
}

export function fitAudioCodec(container: ParamsContainer, codec: AudioCodec): AudioCodec {
  return CONTAINER_AUDIO_CODECS[container].includes(codec)
    ? codec
    : (CONTAINER_AUDIO_CODECS[container][0] as AudioCodec);
}

/** Composer-facing summary of one expanded parameter set. */
export function describeExpanded(params: ExpandedParams): { label: string; value: string }[] {
  const video = params.video;
  const quality =
    video.quality !== null ? `CRF ${video.quality}` : `${formatKbps(video.bitrate)} kbps 目标码率`;
  const rows: { label: string; value: string }[] = [
    { label: '视频', value: `${CODEC_LABEL[video.codec]} · ${quality}` },
    {
      label: '画面',
      value: `${RESOLUTION_LABEL[video.resolution]} · ${video.fps === null ? '保持源帧率' : `${video.fps} fps`} · ${PIXEL_FORMAT_LABEL[video.pixel_format]}`,
    },
    { label: '速度', value: SPEED_LABEL[video.speed] },
    {
      label: '音频',
      value:
        params.audio.mode === 'encode'
          ? `重新编码 ${params.audio.codec === null ? '—' : AUDIO_CODEC_LABEL[params.audio.codec]} · ${params.audio.bitrate === null ? '自动码率' : `${formatKbps(params.audio.bitrate)} kbps`}`
          : AUDIO_MODE_LABEL[params.audio.mode],
    },
    {
      label: '封装',
      value:
        params.container === 'mp4'
          ? `MP4 · ${params.faststart ? 'faststart' : '无 faststart'}`
          : params.container.toUpperCase(),
    },
    { label: '字幕', value: params.subtitles === 'copy' ? '复制字幕轨' : '不保留字幕' },
    {
      label: '裁剪',
      value:
        params.trim.start_ms === 0 && params.trim.end_ms === null
          ? '整段'
          : `${formatSeconds(params.trim.start_ms)} → ${params.trim.end_ms === null ? '结尾' : formatSeconds(params.trim.end_ms)}`,
    },
  ];
  const advanced = describeAdvanced(params);
  if (advanced !== '') {
    rows.push({ label: '高级', value: advanced });
  }
  return rows;
}

export interface ParamDiff {
  key: string;
  label: string;
  from: string;
  to: string;
}

/** Field-by-field diff between two expanded sets; empty when nothing changes. */
export function diffExpanded(current: ExpandedParams | null, next: ExpandedParams): ParamDiff[] {
  const diffs: ParamDiff[] = [];
  for (const field of DIFF_FIELDS) {
    const before = current === null ? '—' : field.read(current);
    const after = field.read(next);
    if (before !== after) {
      diffs.push({ key: field.key, label: field.label, from: before, to: after });
    }
  }
  return diffs;
}

export interface Suggestion {
  expanded: ExpandedParams;
  /** Overlay applied on the current draft; only keys present here change it. */
  draft: ParamsDraft;
  provenance: Provenance;
  source: 'input' | 'expanded';
}

export type SuggestionResult =
  | { ok: true; suggestion: Suggestion }
  | { ok: false; message: string; fields: ParamsFieldIssue[]; hint?: string };

/**
 * Accepts an input-shaped params object (what `--params` takes), an expanded
 * object (what a task detail stores), or a full request body with `params`.
 */
export function parseSuggestionText(text: string, base: ParamsDraft): SuggestionResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: '不是合法 JSON。', fields: [] };
  }
  if (isRecord(raw) && 'params' in raw) {
    raw = raw.params;
  }

  const shapeIssues = paramsInputIssues(raw);
  if (shapeIssues.length === 0) {
    const input = fitInputForContainer(raw as ParamsInput, base);
    const expanded = expandParams(input);
    if (!expanded.ok) {
      return {
        ok: false,
        message: '参数组合不成立。',
        fields: expanded.fields,
        hint: expanded.hint,
      };
    }
    return {
      ok: true,
      suggestion: {
        expanded: expanded.params,
        draft: draftFromInput(base, input),
        provenance: provenanceOfInput(raw as ParamsInput),
        source: 'input',
      },
    };
  }

  const asExpanded = expandedParamsSchema.safeParse(raw);
  if (asExpanded.success) {
    return {
      ok: true,
      suggestion: {
        expanded: asExpanded.data,
        draft: draftFromExpanded(base, asExpanded.data),
        provenance: Object.fromEntries(ALL_PARAM_KEYS.map((key) => [key, 'ai' as const])),
        source: 'expanded',
      },
    };
  }

  return { ok: false, message: 'JSON 不符合参数契约。', fields: shapeIssues };
}

export function provenanceCounts(provenance: Provenance): { ai: number; user: number } {
  let ai = 0;
  let user = 0;
  for (const source of Object.values(provenance)) {
    if (source === 'ai') {
      ai += 1;
    } else if (source === 'user') {
      user += 1;
    }
  }
  return { ai, user };
}

/** How many advanced values differ from their defaults. */
export function advancedFieldCount(draft: ParamsDraft): number {
  const advanced = compactAdvanced(draft);
  let count = Object.keys(advanced).length;
  if (draft.fpsText.trim() !== '') {
    count += 1;
  }
  if (draft.pixelFormat !== 'yuv420p') {
    count += 1;
  }
  if (!draft.faststart) {
    count += 1;
  }
  if (draft.subtitles !== 'none') {
    count += 1;
  }
  if (draft.trimStartText.trim() !== '' || draft.trimEndText.trim() !== '') {
    count += 1;
  }
  return count;
}

function draftFromInput(base: ParamsDraft, input: ParamsInput): ParamsDraft {
  const next: ParamsDraft = { ...base, advanced: { ...base.advanced } };
  if (input.container !== undefined) {
    next.container = input.container;
  }
  const video = input.video;
  if (video) {
    if (video.codec !== undefined) {
      next.codec = video.codec;
    }
    if (video.quality !== undefined && video.quality !== null) {
      next.mode = 'quality';
      next.qualityText = String(video.quality);
    }
    if (video.bitrate !== undefined && video.bitrate !== null) {
      next.mode = 'bitrate';
      next.bitrateText = formatKbps(video.bitrate);
    }
    if (video.resolution !== undefined) {
      next.resolution = video.resolution;
    }
    if (video.speed !== undefined) {
      next.speed = video.speed;
    }
    if (video.fps !== undefined) {
      next.fpsText = video.fps === null ? '' : String(video.fps);
    }
    if (video.pixel_format !== undefined) {
      next.pixelFormat = video.pixel_format;
    }
    const advanced = video.advanced;
    if (advanced) {
      if (advanced.profile !== undefined) next.advanced.profile = advanced.profile;
      if (advanced.level !== undefined) next.advanced.level = advanced.level;
      if (advanced.tune !== undefined) next.advanced.tune = advanced.tune;
      if (advanced.gop !== undefined) next.advanced.gopText = String(advanced.gop);
      if (advanced.bframes !== undefined) next.advanced.bframesText = String(advanced.bframes);
      if (advanced.refs !== undefined) next.advanced.refsText = String(advanced.refs);
    }
  }
  const audio = input.audio;
  if (audio) {
    if (audio.mode !== undefined) {
      next.audioMode = audio.mode;
    }
    if (audio.codec !== undefined && audio.codec !== null) {
      next.audioCodec = audio.codec;
    }
    if (audio.bitrate !== undefined) {
      next.audioBitrateText = audio.bitrate === null ? '' : formatKbps(audio.bitrate);
    }
  }
  if (input.faststart !== undefined) {
    next.faststart = input.faststart;
  }
  if (input.subtitles !== undefined) {
    next.subtitles = input.subtitles;
  }
  const trim = input.trim;
  if (trim) {
    if (trim.start_ms !== undefined) {
      next.trimStartText = trim.start_ms === 0 ? '' : formatSeconds(trim.start_ms);
    }
    if (trim.end_ms !== undefined) {
      next.trimEndText = trim.end_ms === null ? '' : formatSeconds(trim.end_ms);
    }
  }
  // A suggestion that only moves the container must not inherit an
  // incompatible codec from the previous draft.
  next.codec = fitVideoCodec(next.container, next.codec);
  next.audioCodec = fitAudioCodec(next.container, next.audioCodec);
  if (next.subtitles === 'copy' && next.container !== 'mkv') {
    next.subtitles = 'none';
  }
  return next;
}

/** Fills omitted codecs from the current draft before the cross-field check. */
function fitInputForContainer(input: ParamsInput, base: ParamsDraft): ParamsInput {
  const container = input.container;
  if (container === undefined) {
    return input;
  }
  const codec = input.video?.codec ?? fitVideoCodec(container, base.codec);
  const audioMode = input.audio?.mode ?? base.audioMode;
  const audioCodec =
    audioMode === 'encode'
      ? (input.audio?.codec ?? fitAudioCodec(container, base.audioCodec))
      : null;
  return {
    ...input,
    video: { ...input.video, codec },
    audio: { ...input.audio, mode: audioMode, codec: audioCodec },
  };
}

function draftFromExpanded(base: ParamsDraft, params: ExpandedParams): ParamsDraft {
  return draftFromInput(base, {
    container: params.container,
    video: {
      codec: params.video.codec,
      quality: params.video.quality,
      bitrate: params.video.bitrate,
      resolution: params.video.resolution,
      speed: params.video.speed,
      fps: params.video.fps,
      pixel_format: params.video.pixel_format,
      advanced: params.video.advanced,
    },
    audio: params.audio,
    faststart: params.faststart,
    subtitles: params.subtitles,
    trim: params.trim,
  });
}

function provenanceOfInput(input: ParamsInput): Provenance {
  const keys: string[] = [];
  if (input.container !== undefined) keys.push('container');
  const video = input.video;
  if (video) {
    if (video.codec !== undefined) keys.push('video.codec');
    if (video.quality !== undefined) keys.push('video.quality');
    if (video.bitrate !== undefined) keys.push('video.bitrate');
    if (video.speed !== undefined) keys.push('video.speed');
    if (video.resolution !== undefined) keys.push('video.resolution');
    if (video.fps !== undefined) keys.push('video.fps');
    if (video.pixel_format !== undefined) keys.push('video.pixel_format');
    const advanced = video.advanced;
    if (advanced) {
      for (const key of ['profile', 'level', 'tune', 'gop', 'bframes', 'refs'] as const) {
        if (advanced[key] !== undefined) keys.push(`video.advanced.${key}`);
      }
    }
  }
  const audio = input.audio;
  if (audio) {
    if (audio.mode !== undefined) keys.push('audio.mode');
    if (audio.codec !== undefined) keys.push('audio.codec');
    if (audio.bitrate !== undefined) keys.push('audio.bitrate');
  }
  if (input.faststart !== undefined) keys.push('faststart');
  if (input.subtitles !== undefined) keys.push('subtitles');
  const trim = input.trim;
  if (trim?.start_ms !== undefined) keys.push('trim.start_ms');
  if (trim?.end_ms !== undefined) keys.push('trim.end_ms');
  return Object.fromEntries(keys.map((key) => [key, 'ai' as const]));
}

const ALL_PARAM_KEYS = [
  'container',
  'video.codec',
  'video.quality',
  'video.bitrate',
  'video.speed',
  'video.resolution',
  'video.fps',
  'video.pixel_format',
  'video.advanced.profile',
  'video.advanced.level',
  'video.advanced.tune',
  'video.advanced.gop',
  'video.advanced.bframes',
  'video.advanced.refs',
  'audio.mode',
  'audio.codec',
  'audio.bitrate',
  'faststart',
  'subtitles',
  'trim.start_ms',
  'trim.end_ms',
];

const DIFF_FIELDS: { key: string; label: string; read: (params: ExpandedParams) => string }[] = [
  { key: 'container', label: '容器', read: (p) => p.container.toUpperCase() },
  { key: 'video.codec', label: '视频编码', read: (p) => CODEC_LABEL[p.video.codec] },
  {
    key: 'video.quality',
    label: 'CRF',
    read: (p) => (p.video.quality === null ? '—' : String(p.video.quality)),
  },
  {
    key: 'video.bitrate',
    label: '视频码率',
    read: (p) => (p.video.bitrate === null ? '—' : `${formatKbps(p.video.bitrate)} kbps`),
  },
  { key: 'video.speed', label: '速度', read: (p) => SPEED_LABEL[p.video.speed] },
  { key: 'video.resolution', label: '尺寸', read: (p) => RESOLUTION_LABEL[p.video.resolution] },
  {
    key: 'video.fps',
    label: '帧率',
    read: (p) => (p.video.fps === null ? '保持源' : `${p.video.fps} fps`),
  },
  {
    key: 'video.pixel_format',
    label: '像素格式',
    read: (p) => PIXEL_FORMAT_LABEL[p.video.pixel_format],
  },
  {
    key: 'video.advanced.profile',
    label: 'Profile',
    read: (p) => p.video.advanced.profile ?? '—',
  },
  { key: 'video.advanced.level', label: 'Level', read: (p) => p.video.advanced.level ?? '—' },
  { key: 'video.advanced.tune', label: 'Tune', read: (p) => p.video.advanced.tune ?? '—' },
  {
    key: 'video.advanced.gop',
    label: 'GOP',
    read: (p) => (p.video.advanced.gop === undefined ? '—' : String(p.video.advanced.gop)),
  },
  {
    key: 'video.advanced.bframes',
    label: 'B 帧',
    read: (p) => (p.video.advanced.bframes === undefined ? '—' : String(p.video.advanced.bframes)),
  },
  {
    key: 'video.advanced.refs',
    label: '参考帧',
    read: (p) => (p.video.advanced.refs === undefined ? '—' : String(p.video.advanced.refs)),
  },
  { key: 'audio.mode', label: '音频模式', read: (p) => AUDIO_MODE_LABEL[p.audio.mode] },
  {
    key: 'audio.codec',
    label: '音频编码',
    read: (p) => (p.audio.codec === null ? '—' : AUDIO_CODEC_LABEL[p.audio.codec]),
  },
  {
    key: 'audio.bitrate',
    label: '音频码率',
    read: (p) => (p.audio.bitrate === null ? '自动' : `${formatKbps(p.audio.bitrate)} kbps`),
  },
  { key: 'faststart', label: 'faststart', read: (p) => (p.faststart ? '开启' : '关闭') },
  { key: 'subtitles', label: '字幕', read: (p) => (p.subtitles === 'copy' ? '复制' : '不保留') },
  {
    key: 'trim.start_ms',
    label: '开始时间',
    read: (p) => (p.trim.start_ms === 0 ? '0s' : formatSeconds(p.trim.start_ms)),
  },
  {
    key: 'trim.end_ms',
    label: '结束时间',
    read: (p) => (p.trim.end_ms === null ? '结尾' : formatSeconds(p.trim.end_ms)),
  },
];

function describeAdvanced(params: ExpandedParams): string {
  const advanced = params.video.advanced;
  const parts: string[] = [];
  if (advanced.profile !== undefined) parts.push(`profile ${advanced.profile}`);
  if (advanced.level !== undefined) parts.push(`level ${advanced.level}`);
  if (advanced.tune !== undefined) parts.push(`tune ${advanced.tune}`);
  if (advanced.gop !== undefined) parts.push(`GOP ${advanced.gop}`);
  if (advanced.bframes !== undefined) parts.push(`B帧 ${advanced.bframes}`);
  if (advanced.refs !== undefined) parts.push(`refs ${advanced.refs}`);
  return parts.join(' · ');
}

function compactAdvanced(draft: ParamsDraft): Record<string, string | number> {
  const advanced: Record<string, string | number> = {};
  const profile = draft.advanced.profile.trim();
  const level = draft.advanced.level.trim();
  const tune = draft.advanced.tune.trim();
  if (profile !== '') advanced.profile = profile;
  if (level !== '') advanced.level = level;
  if (tune !== '') advanced.tune = tune;
  const gop = parseWhole(draft.advanced.gopText);
  if (gop !== null) advanced.gop = gop;
  const bframes = parseWhole(draft.advanced.bframesText);
  if (bframes !== null) advanced.bframes = bframes;
  const refs = parseWhole(draft.advanced.refsText);
  if (refs !== null) advanced.refs = refs;
  return advanced;
}

function optionalInt(
  text: string,
  min: number,
  max: number,
  field: string,
  message: string,
): DraftIssue | null {
  if (text.trim() === '') {
    return null;
  }
  const value = parseWhole(text);
  if (value === null || value < min || value > max) {
    return { field, message };
  }
  return null;
}

function parseWhole(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/** Decimal text allowed so a bps value such as 1234567 survives as 1234.567. */
function parseDecimal(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function toBps(text: string): number | null {
  const kbps = parseDecimal(text);
  return kbps === null ? null : Math.round(kbps * 1000);
}

function toMs(text: string): number | null {
  const seconds = parseDecimal(text);
  return seconds === null ? null : Math.round(seconds * 1000);
}

function formatKbps(bps: number | null): string {
  if (bps === null) {
    return '—';
  }
  return String(Number((bps / 1000).toFixed(3)));
}

function formatSeconds(ms: number): string {
  return `${Number((ms / 1000).toFixed(3))}s`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
