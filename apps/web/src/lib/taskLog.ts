const PROGRESS_NOISE =
  /^(frame|fps|stream_\d+_\d+_q|bitrate|total_size|out_time_us|out_time_ms|out_time|dup_frames|drop_frames|speed)=/;

const KEY_STRUCTURE =
  /^(ffmpeg version|Input #|Output #|Stream mapping:|Stream #|Duration:|Metadata:|encoder\s*:|Press \[q\]|libav)/i;

const KEY_RESULT = /^(video:|audio:|subtitle:|muxing overhead|progress=end)/i;

const KEY_FAILURE =
  /error|failed|failure|invalid|no such|not found|unable|could not|not divisible|nothing was written|received no packets|no space left|unsupported|not supported|too many|out of range|incorrect|conversion|warning|deprecated/i;

/**
 * The default log view keeps structure, final size lines, `progress=end` and
 * failures; per-second progress writes are dropped. "All" still shows the raw
 * order, so nothing is hidden from a user who needs it.
 */
export function isKeyLogLine(line: string): boolean {
  // ffmpeg prefixes some summary lines with their muxer context, e.g.
  // `[out#0/mp4 @ 0x...] muxing overhead: 0.5%`.
  const text = line.trim().replace(/^\[[^\]]*\]\s*/, '');
  if (text === '') {
    return false;
  }
  if (text === 'progress=end') {
    return true;
  }
  if (text.startsWith('progress=') || PROGRESS_NOISE.test(text)) {
    return false;
  }
  return KEY_STRUCTURE.test(text) || KEY_RESULT.test(text) || KEY_FAILURE.test(text);
}

export function filterKeyLines(lines: string[]): string[] {
  return lines.filter(isKeyLogLine);
}
