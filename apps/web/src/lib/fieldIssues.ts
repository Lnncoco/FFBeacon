import { type ParamsFieldIssue, VIDEO_PROFILE_BY_CODEC, type VideoCodec } from '@ffbeacon/contract';

/** Field paths the contract accepts, so a rejection names the field in Chinese. */
const FIELD_LABEL: Record<string, string> = {
  params: '参数',
  container: '封装',
  'video.mode': '压缩方式',
  'video.codec': '视频编码',
  'video.hwaccel': '硬件加速',
  'video.quality': 'CRF',
  'video.bitrate': '视频码率',
  'video.speed': '编码速度',
  'video.resolution': '分辨率',
  'video.fps': '帧率',
  'video.pixel_format': '像素格式',
  'video.tonemap': '色调映射',
  'video.advanced': '高级参数',
  'video.advanced.profile': 'Profile',
  'video.advanced.level': 'Level',
  'video.advanced.tune': 'Tune',
  'video.advanced.gop': 'GOP',
  'video.advanced.bframes': 'B 帧',
  'video.advanced.refs': '参考帧',
  'audio.mode': '音频模式',
  'audio.codec': '音频编码',
  'audio.bitrate': '音频码率',
  'audio.channels': '声道',
  'audio.sample_rate': '采样率',
  'audio.track': '音轨',
  faststart: 'faststart',
  subtitles: '字幕',
  'trim.start_ms': '开始时间',
  'trim.end_ms': '结束时间',
  target_size_mb: '目标体积',
};

/** Controlled reason codes plus the prefixes the expander can produce. */
const REASON_LABEL: Record<string, string> = {
  unknown_key: '未知字段',
  wrong_type: '类型不对',
  not_allowed: '取值不在允许范围',
  below_minimum: '低于最小值',
  above_maximum: '高于最大值',
  bad_format: '格式不对',
  exclusive_with_target_size: '与目标体积互斥，需清空其一',
  quality_and_bitrate_exclusive: 'CRF 与码率互斥，需清空其一',
  required_when_mode_encode: '音频重编码时必须填写',
  must_be_null_for_copy_or_none: '音频直通/去除时须留空',
  copy_requires_mkv: '复制字幕仅支持 MKV',
  tune_requires_h264_or_hevc: 'Tune 仅支持 H.264 / H.265',
  codec_does_not_support_10bit: '该编码不支持 10-bit',
  not_applicable_when_copy: '直通时不适用',
  target_too_small: '对此时长与音频码率来说太小',
  target_too_large: '换算出的视频码率超出上限',
  end_not_after_start: '结束时间需晚于开始时间',
  end_exceeds_source_duration: '结束时间超出源时长',
};

const CODEC_SUFFIX: Record<string, string> = {
  h264: 'H.264',
  hevc: 'H.265',
  av1: 'AV1',
  vp9: 'VP9',
};

const TEXT_LIMIT_FIELDS = new Set([
  'video.advanced.profile',
  'video.advanced.level',
  'video.advanced.tune',
]);

function formatLimit(field: string, limit: number): string {
  const value = String(Number(limit.toFixed(3)));
  if (field.endsWith('.bitrate')) {
    return `${String(Number((limit / 1000).toFixed(3)))} kbps`;
  }
  if (field === 'audio.sample_rate') {
    return `${value} Hz`;
  }
  if (TEXT_LIMIT_FIELDS.has(field)) {
    return `${value} 个字符`;
  }
  return value;
}

export function issueText(field: string, reason: string, limit?: number): string {
  const fieldName = FIELD_LABEL[field] ?? field;
  if (limit !== undefined && (reason === 'below_minimum' || reason === 'above_maximum')) {
    const bound = formatLimit(field, limit);
    return `${fieldName}：需 ${reason === 'below_minimum' ? '≥' : '≤'} ${bound}`;
  }
  const mapped = REASON_LABEL[reason];
  if (mapped !== undefined) {
    return `${fieldName}：${mapped}`;
  }
  const codecBound = /^above_(\d+)_for_([a-z0-9]+)$/.exec(reason);
  if (codecBound) {
    const codec = CODEC_SUFFIX[codecBound[2] ?? ''] ?? codecBound[2];
    return `${fieldName}：需 ≤ ${codecBound[1]}（${codec}）`;
  }
  if (reason.startsWith('incompatible_with_')) {
    return `${fieldName}：与所选组合不兼容`;
  }
  if (reason.startsWith('not_supported_by_')) {
    const codecKey = reason.slice('not_supported_by_'.length);
    const codec = CODEC_SUFFIX[codecKey] ?? '该编码';
    const profiles = VIDEO_PROFILE_BY_CODEC[codecKey as VideoCodec];
    if (field === 'video.advanced.profile' && profiles !== undefined) {
      const list = profiles.slice(0, 5).join(' / ');
      return `${fieldName}：${codec} 可用 ${list}${profiles.length > 5 ? ' 等' : ''}`;
    }
    return `${fieldName}：${codec} 不支持此值`;
  }
  return `${fieldName}：${reason}`;
}

export function issueTextOf(issue: ParamsFieldIssue): string {
  return issueText(issue.field, issue.reason, issue.limit);
}
