import type { ParamsFieldIssue } from '@ffbeacon/contract';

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

export function issueText(field: string, reason: string): string {
  const fieldName = FIELD_LABEL[field] ?? field;
  const mapped = REASON_LABEL[reason];
  if (mapped !== undefined) {
    return `${fieldName}：${mapped}`;
  }
  if (reason.startsWith('above_') && reason.includes('_for_')) {
    return `${fieldName}：超出该编码上限`;
  }
  if (reason.startsWith('incompatible_with_')) {
    return `${fieldName}：与所选组合不兼容`;
  }
  if (reason.startsWith('not_supported_by_')) {
    return `${fieldName}：该编码不支持此值`;
  }
  return `${fieldName}：${reason}`;
}

export function issueTextOf(issue: ParamsFieldIssue): string {
  return issueText(issue.field, issue.reason);
}
