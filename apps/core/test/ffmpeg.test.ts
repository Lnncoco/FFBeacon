import { describe, expect, test } from 'bun:test';
import { detectFfmpeg } from '../src/server/ffmpeg-path';

describe('ffmpeg discovery', () => {
  test('prefers the configured path and finds ffprobe beside it', () => {
    const info = detectFfmpeg({ path: 'C:\\tools\\ffmpeg.exe', ffprobe_path: null }, 'C:\\app', {
      platform: 'win32',
      exists: (path) => path === 'C:\\tools\\ffmpeg.exe' || path === 'C:\\tools\\ffprobe.exe',
      which: () => null,
      runVersion: () => '7.1',
    });
    expect(info).toEqual({
      path: 'C:\\tools\\ffmpeg.exe',
      version: '7.1',
      ffprobe: 'C:\\tools\\ffprobe.exe',
    });
  });

  test('falls back to ./bin next to the executable', () => {
    const info = detectFfmpeg({ path: null, ffprobe_path: null }, 'C:\\app', {
      platform: 'win32',
      exists: (path) => path === 'C:\\app\\bin\\ffmpeg.exe' || path === 'C:\\app\\bin\\ffprobe.exe',
      which: () => null,
      runVersion: () => '6.1',
    });
    expect(info.path).toBe('C:\\app\\bin\\ffmpeg.exe');
    expect(info.ffprobe).toBe('C:\\app\\bin\\ffprobe.exe');
  });

  test('falls back to PATH and reports missing pieces as null', () => {
    const found = detectFfmpeg({ path: null, ffprobe_path: null }, '/opt/app', {
      platform: 'linux',
      exists: () => false,
      which: (name) => (name === 'ffmpeg' ? '/usr/bin/ffmpeg' : '/usr/bin/ffprobe'),
      runVersion: () => 'n7.0.2',
    });
    expect(found).toEqual({
      path: '/usr/bin/ffmpeg',
      version: 'n7.0.2',
      ffprobe: '/usr/bin/ffprobe',
    });

    const missing = detectFfmpeg({ path: null, ffprobe_path: null }, '/opt/app', {
      platform: 'linux',
      exists: () => false,
      which: () => null,
      runVersion: () => {
        throw new Error('should not run');
      },
    });
    expect(missing).toEqual({ path: null, version: null, ffprobe: null });
  });
});
