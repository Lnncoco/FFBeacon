import type { ExpandedParams } from '@ffbeacon/contract';
import { formatKbps, formatSeconds } from './format';
import {
  AUDIO_CHANNELS_LABEL,
  AUDIO_CODEC_LABEL,
  AUDIO_MODE_LABEL,
  CODEC_LABEL,
  PIXEL_FORMAT_LABEL,
  RESOLUTION_LABEL,
  SPEED_LABEL,
} from './paramsDraft';

/** Human-facing summaries and diffs of an expanded parameter set. */

export function describeExpanded(params: ExpandedParams): { label: string; value: string }[] {
  const video = params.video;
  const copy = video.mode === 'copy';
  const quality =
    params.target_size_mb !== null
      ? `目标 ${params.target_size_mb} MB（两遍编码）`
      : video.quality !== null
        ? `CRF ${video.quality}`
        : `${formatKbps(video.bitrate)} kbps 目标码率`;
  const rows: { label: string; value: string }[] = [
    {
      label: '视频',
      value: copy ? '直通复制（不重编码）' : `${CODEC_LABEL[video.codec]} · ${quality}`,
    },
    {
      label: '画面',
      value: copy
        ? '保持源画面与帧率'
        : `${RESOLUTION_LABEL[video.resolution]} · ${video.fps === null ? '保持源帧率' : `${video.fps} fps`} · ${PIXEL_FORMAT_LABEL[video.pixel_format]}`,
    },
    { label: '速度', value: copy ? '不适用' : SPEED_LABEL[video.speed] },
    { label: '音频', value: audioSummary(params) },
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

function audioSummary(params: ExpandedParams): string {
  const audio = params.audio;
  if (audio.mode !== 'encode') {
    return AUDIO_MODE_LABEL[audio.mode];
  }
  const parts = [
    `重新编码 ${audio.codec === null ? '—' : AUDIO_CODEC_LABEL[audio.codec]}`,
    audio.bitrate === null ? '自动码率' : `${formatKbps(audio.bitrate)} kbps`,
  ];
  if (audio.channels !== 'source') {
    parts.push(AUDIO_CHANNELS_LABEL[audio.channels]);
  }
  if (audio.sample_rate !== null) {
    parts.push(`${audio.sample_rate} Hz`);
  }
  if (audio.track !== null) {
    parts.push(`第 ${audio.track + 1} 条音轨`);
  }
  return parts.join(' · ');
}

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

const DIFF_FIELDS: { key: string; label: string; read: (params: ExpandedParams) => string }[] = [
  { key: 'container', label: '容器', read: (p) => p.container.toUpperCase() },
  {
    key: 'video.mode',
    label: '压缩方式',
    read: (p) => (p.video.mode === 'copy' ? '直通复制' : '重新编码'),
  },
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
  {
    key: 'target_size_mb',
    label: '目标体积',
    read: (p) => (p.target_size_mb === null ? '—' : `${p.target_size_mb} MB`),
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
  {
    key: 'audio.channels',
    label: '音频声道',
    read: (p) => AUDIO_CHANNELS_LABEL[p.audio.channels],
  },
  {
    key: 'audio.sample_rate',
    label: '采样率',
    read: (p) => (p.audio.sample_rate === null ? '跟随源' : `${p.audio.sample_rate} Hz`),
  },
  {
    key: 'audio.track',
    label: '音轨',
    read: (p) => (p.audio.track === null ? '第 1 条' : `第 ${p.audio.track + 1} 条`),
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
