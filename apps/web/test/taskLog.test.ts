import { describe, expect, test } from 'bun:test';
import { filterKeyLines, isKeyLogLine } from '../src/lib/taskLog';

describe('key log filter', () => {
  test('drops per-second progress noise but keeps the end marker', () => {
    const lines = [
      'frame=12',
      'fps=24',
      'bitrate=800.0kbits/s',
      'out_time_ms=500000',
      'speed=1.5x',
      'progress=continue',
      'progress=end',
    ];
    expect(filterKeyLines(lines)).toEqual(['progress=end']);
  });

  test('keeps structure, size summary and failures', () => {
    expect(isKeyLogLine('ffmpeg version 7.1 Copyright')).toBe(true);
    expect(isKeyLogLine("Input #0, mov,mp4, from 'a.mp4':")).toBe(true);
    expect(isKeyLogLine('Stream #0:0: Video: h264')).toBe(true);
    expect(isKeyLogLine('[out#0/mp4 @ 000] muxing overhead: 0.5%')).toBe(true);
    expect(isKeyLogLine('Conversion failed!')).toBe(true);
    expect(isKeyLogLine('[libx264 @ 000] ref=3 deblock=1:0:0')).toBe(false);
  });

  test('keeps the root cause of a real encoder failure', () => {
    const lines = [
      '[libx264 @ 000] width not divisible by 2 (321x241)',
      'Error while opening encoder for output stream #0:0 — maybe incorrect parameters',
      '[out#0/mp4 @ 000] Nothing was written into output file, because at least one of its streams received no packets.',
      'No space left on device',
      'frame=0',
      'speed=0x',
    ];
    expect(filterKeyLines(lines)).toEqual(lines.slice(0, 4));
  });
});
