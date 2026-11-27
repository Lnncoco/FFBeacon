import { describe, expect, test } from 'bun:test';
import { parseFfmpegVersion, parseFfprobeVersion } from '../src/index';

describe('ffmpeg banner parsing', () => {
  test('parses a release banner', () => {
    const banner = [
      'ffmpeg version 7.1.1-full_build-www.gyan.dev Copyright (c) 2000-2025 the FFmpeg developers',
      'built with gcc 14.2.0',
    ].join('\n');
    expect(parseFfmpegVersion(banner)).toBe('7.1.1-full_build-www.gyan.dev');
  });

  test('parses a nightly banner with a git token', () => {
    expect(parseFfmpegVersion('ffmpeg version git-2024-01-01-abc123 Copyright\n')).toBe(
      'git-2024-01-01-abc123',
    );
  });

  test('returns null when the banner is absent or unrelated', () => {
    expect(parseFfmpegVersion('')).toBeNull();
    expect(parseFfmpegVersion('ffprobe version 7.1 Copyright')).toBeNull();
  });

  test('parses ffprobe separately', () => {
    expect(parseFfprobeVersion('ffprobe version 7.1 Copyright')).toBe('7.1');
  });
});
